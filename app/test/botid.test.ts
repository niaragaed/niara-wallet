// W7f task C: a BotID Basic pass lifts the per-IP ceilings of the routes with no owner signature;
// a request without a pass keeps exactly the limit it had before, and nothing waits for BotID.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { BOTID_PASS_COOKIE, BOTID_PASS_TTL_SEC, botIdPass, passCookie, passKey, sameOrigin, signPass, verifiedRequest, verifyPass } from "../src/lib/server/botid-pass.ts";
import { sessionKey } from "../src/lib/server/charge-session.ts";
import { IP_TIERS, ipLimit } from "../src/lib/server/limits.ts";
import { hit } from "../src/lib/server/rate-limit.ts";
import { RPC_LIMIT_PER_MINUTE } from "../src/lib/rpc/allowlist.ts";
import { SEND_PER_IP, limitSendIp } from "../src/lib/server/rpc-send.ts";
import { BOTID_EVERY_MS, BOTID_PATH, refreshBotIdPass, resetBotIdForTests, type BotIdDeps } from "../src/lib/botid-client.ts";

delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.KV_REST_API_URL;
const SECRET = "s".repeat(40);
const env = { CHARGES_SESSION_SECRET: SECRET } as unknown as NodeJS.ProcessEnv;
const key = passKey(env)!;
const now = 1_800_000_000;

test("the pass key is derived for this purpose only, and absent without a session secret", () => {
  assert.ok(key && key.length === 32);
  assert.notDeepEqual(key, sessionKey(env), "never the charges session key itself");
  assert.equal(passKey({} as NodeJS.ProcessEnv), null);
});

test("a pass is valid only for its own IP, unexpired, untampered", () => {
  const c = signPass(key, "203.0.113.7", now);
  assert.equal(verifyPass(key, c, "203.0.113.7", now), true);
  assert.equal(verifyPass(key, c, "203.0.113.7", now + BOTID_PASS_TTL_SEC - 1), true);
  assert.equal(verifyPass(key, c, "203.0.113.7", now + BOTID_PASS_TTL_SEC), false, "expired");
  assert.equal(verifyPass(key, c, "203.0.113.8", now), false, "copied to another address");
  assert.equal(verifyPass(passKey({ CHARGES_SESSION_SECRET: "t".repeat(40) } as unknown as NodeJS.ProcessEnv)!, c, "203.0.113.7", now), false, "another key");
  const [v, exp, sig] = c.split(".");
  assert.equal(verifyPass(key, `${v}.${Number(exp) + 60}.${sig}`, "203.0.113.7", now), false, "a longer life is not signed");
  assert.equal(verifyPass(key, `${v}.${exp}.${sig!.slice(0, -2)}AA`, "203.0.113.7", now), false);
  for (const bad of [undefined, "", "v1", "v1..", "v2." + exp + "." + sig, `v1.${now + 10 * BOTID_PASS_TTL_SEC}.${sig}`, "v1.abc.def"]) {
    assert.equal(verifyPass(key, bad, "203.0.113.7", now), false, String(bad));
  }
});

test("the cookie is HttpOnly, SameSite=Strict, for /api, 30 minutes, Secure on HTTPS", () => {
  const c = passCookie("v1.1.x", "https://wallet.niaraglobal.com/api/botid");
  assert.match(c, new RegExp(`^${BOTID_PASS_COOKIE}=v1\\.1\\.x; Path=/api; HttpOnly; SameSite=Strict; Max-Age=1800; Secure$`));
});

test("a request is verified only by a pass for the address it comes from", () => {
  const saved = process.env.CHARGES_SESSION_SECRET;
  process.env.CHARGES_SESSION_SECRET = SECRET;
  try {
    const nowSec = Math.floor(Date.now() / 1000);
    const pass = signPass(passKey()!, "198.51.100.20", nowSec);
    const req = (ip: string, cookie?: string) => new Request("http://localhost/api/rpc", { method: "POST", headers: { "x-real-ip": ip, ...(cookie ? { cookie } : {}) } });
    assert.equal(verifiedRequest(req("198.51.100.20", `a=b; ${BOTID_PASS_COOKIE}=${pass}`)), true);
    assert.equal(verifiedRequest(req("198.51.100.21", `${BOTID_PASS_COOKIE}=${pass}`)), false);
    assert.equal(verifiedRequest(req("198.51.100.20")), false);
    assert.equal(verifiedRequest(req("198.51.100.20", `${BOTID_PASS_COOKIE}=garbage`)), false);
  } finally {
    if (saved === undefined) delete process.env.CHARGES_SESSION_SECRET;
    else process.env.CHARGES_SESSION_SECRET = saved;
  }
});

test("only a real Basic 'human' on Vercel is a pass: not a bot, not a verified bot, not a bypass, not off Vercel, not an error", async () => {
  const verdict = { isHuman: true, isBot: false, isVerifiedBot: false, bypassed: false };
  const human = async () => verdict;
  assert.equal(await botIdPass(human, true), true);
  assert.equal(await botIdPass(async () => ({ ...verdict, isHuman: false, isBot: true }), true), false);
  // A verified bot (a crawler) is no human; Vercel's own page-load pattern refuses it too.
  assert.equal(await botIdPass(async () => ({ ...verdict, isVerifiedBot: true }), true), false, "a verified bot is not a pass, whatever isHuman says");
  assert.equal(await botIdPass(async () => ({ ...verdict, bypassed: true }), true), false, "development answers HUMAN with bypassed: true");
  let called = false;
  assert.equal(await botIdPass(async () => ((called = true), verdict), false), false);
  assert.equal(called, false, "off Vercel BotID is not even asked");
  const log = console.error;
  console.error = () => {};
  try {
    assert.equal(await botIdPass(async () => { throw new Error("VERCEL_OIDC_TOKEN is not set"); }, true), false);
  } finally {
    console.error = log;
  }
});

test("without a pass every route keeps exactly the per-IP limit it had before W7f", () => {
  const before = { createWallet: [5, 86_400], faucet: [5, 3_600], pay: [30, 600], short: [30, 600], rpcRead: [RPC_LIMIT_PER_MINUTE, 60], rpcSend: [10, 600] } as const;
  for (const [name, [max, windowSec]] of Object.entries(before)) {
    const tier = IP_TIERS[name as keyof typeof IP_TIERS];
    assert.deepEqual(ipLimit("x", "1.2.3.4", tier, false), { name: "x", key: "1.2.3.4", max, windowSec }, name);
    assert.ok(tier.verified >= 4 * tier.standard, `${name}: a pass lifts the ceiling`);
  }
  assert.equal(SEND_PER_IP, 10);
});

test("one counter per route and IP: a pass lifts the ceiling, it does not add a second budget", async () => {
  const t = IP_TIERS.createWallet;
  const ip = "192.0.2.55";
  for (let i = 0; i < t.standard; i++) assert.equal(await hit([ipLimit("create:ip", ip, t, false)]), null, `standard ${i + 1}`);
  assert.notEqual(await hit([ipLimit("create:ip", ip, t, false)]), null, "without a pass: refused at the standard limit, as before");
  for (let i = t.standard + 2; i <= t.verified; i++) assert.equal(await hit([ipLimit("create:ip", ip, t, true)]), null, `verified ${i}`);
  assert.notEqual(await hit([ipLimit("create:ip", ip, t, true)]), null, "the verified ceiling is still a limit");
});

test("external-wallet sends: 10 per IP without a pass, 40 with one", async () => {
  for (let i = 0; i < 10; i++) assert.equal(await limitSendIp("192.0.2.77"), null);
  assert.equal((await limitSendIp("192.0.2.77"))?.status, 429);
  // The refused 11th counted too (every request counts in its window), so 29 more fit under 40.
  for (let i = 12; i <= 40; i++) assert.equal(await limitSendIp("192.0.2.77", true), null, `verified ${i}`);
  assert.equal((await limitSendIp("192.0.2.77", true))?.status, 429);
});

// ---- the browser side: never in the way

function deps(over: Partial<BotIdDeps> = {}): BotIdDeps & { calls: string[]; store: Map<string, string>; t: { now: number } } {
  const store = new Map<string, string>();
  const calls: string[] = [];
  const t = { now: 1_000_000 };
  return {
    init: async () => void calls.push("init"),
    fetch: (async (input: RequestInfo | URL) => (calls.push(`fetch ${String(input)}`), new Response(null, { status: 204 }))) as typeof fetch,
    now: () => t.now,
    storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) },
    timeoutMs: 50,
    calls,
    store,
    t,
    ...over,
  };
}

test("the page asks /api/botid at most every 25 minutes", async () => {
  resetBotIdForTests();
  const d = deps();
  assert.equal(await refreshBotIdPass(d), "asked");
  assert.deepEqual(d.calls, ["init", `fetch ${BOTID_PATH}`]);
  assert.equal(await refreshBotIdPass(d), "skipped");
  d.t.now += BOTID_EVERY_MS + 1;
  assert.equal(await refreshBotIdPass(d), "asked");
  assert.deepEqual(d.calls, ["init", `fetch ${BOTID_PATH}`, `fetch ${BOTID_PATH}`], "BotID is initialized once");
});

test("BotID failing in every way ends quietly: no throw, no retry storm, a later interval tries again", async () => {
  resetBotIdForTests();
  const noModule = deps({ init: async () => { throw new Error("chunk failed to load"); } });
  assert.equal(await refreshBotIdPass(noModule), "failed");
  assert.equal(await refreshBotIdPass(noModule), "skipped", "no retry before the interval");
  resetBotIdForTests();
  const noChallenge = deps({ fetch: (async () => { throw new TypeError("Error loading script"); }) as typeof fetch });
  assert.equal(await refreshBotIdPass(noChallenge), "failed");
  resetBotIdForTests();
  const hangs = deps({ fetch: (() => new Promise<Response>(() => {})) as typeof fetch });
  assert.equal(await refreshBotIdPass(hangs), "failed", "a challenge that never answers times out");
  resetBotIdForTests();
  const noStorage = deps({ storage: null });
  assert.equal(await refreshBotIdPass(noStorage), "asked");
  // A failed module load is forgotten: the next interval loads it again.
  resetBotIdForTests();
  let loads = 0;
  const flaky = deps({ init: async () => { if (++loads === 1) throw new Error("offline"); } });
  assert.equal(await refreshBotIdPass(flaky), "failed");
  flaky.t.now += BOTID_EVERY_MS + 1;
  assert.equal(await refreshBotIdPass(flaky), "asked");
  assert.equal(loads, 2);
});

// ---- the wiring

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
}

test("each limited route uses its tier and the pass; only /api/botid and the background client touch BotID", () => {
  const wiring: [string, RegExp][] = [
    ["app/api/relay/route.ts", /ipLimit\("create:ip", ip, IP_TIERS\.createWallet, verifiedRequest\(request\)\)/],
    ["app/api/faucet/route.ts", /ipLimit\("faucet:ip", ip, IP_TIERS\.faucet, verifiedRequest\(request\)\)/],
    ["app/api/pay/route.ts", /ipLimit\("pay:ip", ip, IP_TIERS\.pay, verifiedRequest\(request\)\)/],
    ["app/api/short/route.ts", /ipLimit\("short:ip", ip, IP_TIERS\.short, verifiedRequest\(request\)\)/],
    ["app/api/rpc/route.ts", /ipLimit\("rpc:ip", clientIp\(request\.headers\), IP_TIERS\.rpcRead, verified\)/],
    ["app/api/rpc/route.ts", /admitSend\(serverConnection, checked\.send, clientIp\(request\.headers\), ensureDevnet, verified\)/],
  ];
  for (const [file, re] of wiring) assert.match(src(file), re, file);
  const root = new URL("../src/", import.meta.url).pathname;
  const users = files(root).filter((f) => /from "botid|import\("botid/.test(readFileSync(f, "utf8"))).map((f) => f.slice(root.length));
  assert.deepEqual(users.sort(), ["app/api/botid/route.ts", "lib/botid-client.ts"]);
  assert.match(src("lib/botid-client.ts"), /protect: \[\{ path: BOTID_PATH, method: "POST", advancedOptions: \{ checkLevel: "basic" \} \}\]/);
  assert.match(src("app/api/botid/route.ts"), /checkBotId\(\{ advancedOptions: \{ checkLevel: "basic" \} \}\)/);
});

test("only the page's own same-origin request can earn a pass", () => {
  const req = (origin?: string) => new Request("https://wallet.example/api/botid", { method: "POST", headers: origin ? { origin } : {} });
  assert.equal(sameOrigin(req("https://wallet.example")), true);
  assert.equal(sameOrigin(req("https://evil.example")), false);
  assert.equal(sameOrigin(req("http://wallet.example")), false, "scheme counts");
  assert.equal(sameOrigin(req()), false, "no Origin header: no pass");
  const route = readFileSync(new URL("../src/app/api/botid/route.ts", import.meta.url), "utf8");
  assert.match(route, /!sameOrigin\(request\)\) return done\(\)/, "the route checks the origin before asking BotID");
});
