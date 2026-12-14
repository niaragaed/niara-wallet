// W7h task A: the server's RPC endpoint (SOLANA_RPC_URL) carries no credential; the provider's key
// (SOLANA_RPC_API_KEY) travels in the X-Api-Key header of every server-side RPC request, and a URL
// with a query string or userinfo is refused at build, at cold start and on every call. Nothing
// secret is ever printed.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  PUBLIC_DEVNET_RPC,
  RPC_API_KEY_HEADER,
  RPC_KEY_HOSTS,
  RpcConfigError,
  parseRpcConfig,
  rpcPostInit,
} from "../src/lib/server/rpc-config.ts";
import { createServerConnection, serverConnection, serverRpcConfig } from "../src/lib/server/env.ts";
import { register } from "../src/instrumentation.ts";

const SECRET = "SeCrEt-0123456789abcdef";
const HELIUS = "https://devnet.helius-rpc.com";
const ALCHEMY_PATH_KEY = `https://solana-devnet.g.alchemy.com/v2/${SECRET}`;

const APP = fileURLToPath(new URL("..", import.meta.url));
const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");

function refusal(env: { SOLANA_RPC_URL?: string; SOLANA_RPC_API_KEY?: string }): RpcConfigError {
  try {
    parseRpcConfig(env);
  } catch (e) {
    assert.ok(e instanceof RpcConfigError, `an RpcConfigError, got ${String(e)}`);
    return e;
  }
  assert.fail(`accepted: ${JSON.stringify(env)}`);
}

test("a bare endpoint plus SOLANA_RPC_API_KEY: the key goes in the X-Api-Key header, never in the URL", () => {
  const c = parseRpcConfig({ SOLANA_RPC_URL: HELIUS, SOLANA_RPC_API_KEY: ` ${SECRET} ` });
  assert.equal(c.url, HELIUS);
  assert.equal(c.host, "devnet.helius-rpc.com");
  assert.deepEqual(c.headers, { [RPC_API_KEY_HEADER]: SECRET });
  assert.equal(RPC_API_KEY_HEADER, "X-Api-Key");
  assert.doesNotMatch(c.url, new RegExp(SECRET));
});

test("no key: no header; no URL: the public devnet endpoint", () => {
  assert.deepEqual(parseRpcConfig({ SOLANA_RPC_URL: HELIUS }).headers, {});
  const pub = parseRpcConfig({});
  assert.deepEqual([pub.url, pub.host, pub.headers, pub.keyMode], [PUBLIC_DEVNET_RPC, "api.devnet.solana.com", {}, "none"]);
  assert.deepEqual(parseRpcConfig({ SOLANA_RPC_URL: "  " }).url, PUBLIC_DEVNET_RPC);
});

test("transition: the current Alchemy URL (key in the path) keeps working until the switch", () => {
  const c = parseRpcConfig({ SOLANA_RPC_URL: ALCHEMY_PATH_KEY });
  assert.equal(c.url, ALCHEMY_PATH_KEY);
  assert.equal(c.host, "solana-devnet.g.alchemy.com");
  assert.deepEqual(c.headers, {});
});

test("a URL with a query string (?api-key=), userinfo or a fragment is refused, and the error never echoes it", () => {
  for (const url of [
    `${HELIUS}/?api-key=${SECRET}`,
    `${HELIUS}?api-key=${SECRET}`,
    `${HELIUS}/?`,
    `https://user:${SECRET}@devnet.helius-rpc.com`,
    `https://${SECRET}@devnet.helius-rpc.com`,
    `https://:@devnet.helius-rpc.com`,
    `https://@devnet.helius-rpc.com`,
    `${HELIUS}/#${SECRET}`,
    `not a url ${SECRET}?x`,
  ]) {
    const e = refusal({ SOLANA_RPC_URL: url, SOLANA_RPC_API_KEY: SECRET });
    assert.doesNotMatch(e.message, new RegExp(SECRET), url);
    assert.doesNotMatch(e.message, /helius-rpc\.com/, "not even the host is echoed");
    assert.doesNotMatch(String(e.stack), new RegExp(SECRET));
  }
  assert.match(refusal({ SOLANA_RPC_URL: `${HELIUS}/?api-key=${SECRET}` }).message, /query string.*SOLANA_RPC_API_KEY/);
  assert.match(refusal({ SOLANA_RPC_URL: `https://u:${SECRET}@h.example` }).message, /credentials/);
});

test("the key never crosses a network in clear or reaches the shared public endpoint", () => {
  assert.match(refusal({ SOLANA_RPC_URL: "http://devnet.helius-rpc.com", SOLANA_RPC_API_KEY: SECRET }).message, /https/);
  assert.match(refusal({ SOLANA_RPC_URL: "ftp://h.example" }).message, /https/);
  assert.match(refusal({ SOLANA_RPC_API_KEY: SECRET }).message, /SOLANA_RPC_URL is not/);
  // The local-validator end-to-end tests stay on plain http to this machine.
  assert.equal(parseRpcConfig({ SOLANA_RPC_URL: "http://127.0.0.1:8899" }).host, "127.0.0.1");
  assert.equal(parseRpcConfig({ SOLANA_RPC_URL: "http://localhost:8899" }).host, "localhost");
});

test("a key that could break the header (spaces, line breaks, non-ASCII) is refused without echoing it", () => {
  for (const key of [`${SECRET}\r\nX-Evil: 1`, `${SECRET} x`, `${SECRET}é`, "x".repeat(257)]) {
    const e = refusal({ SOLANA_RPC_URL: HELIUS, SOLANA_RPC_API_KEY: key });
    assert.doesNotMatch(e.message, new RegExp(SECRET));
    assert.match(e.message, /SOLANA_RPC_API_KEY/);
  }
});

test("relayer, faucet, /api/pay, charge verification, owner-order: the shared Connection sends X-Api-Key on every request", async () => {
  const seen: { url: string; headers: Record<string, string> }[] = [];
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(input), headers: Object.fromEntries(new Headers(init?.headers).entries()) });
    const id = JSON.parse(String(init?.body)).id;
    return Response.json({ jsonrpc: "2.0", id, result: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG" });
  }) as typeof fetch;
  const conn = createServerConnection(parseRpcConfig({ SOLANA_RPC_URL: HELIUS, SOLANA_RPC_API_KEY: SECRET }), fakeFetch);
  assert.equal(await conn.getGenesisHash(), "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG");
  assert.equal(seen.length, 1);
  assert.equal(seen[0].headers["x-api-key"], SECRET);
  assert.equal(seen[0].headers["content-type"], "application/json");
  assert.equal(seen[0].url, HELIUS, "the URL carries no key");

  // Without a key, no X-Api-Key header at all.
  seen.length = 0;
  await createServerConnection(parseRpcConfig({ SOLANA_RPC_URL: HELIUS }), fakeFetch).getGenesisHash();
  assert.equal(seen[0].headers["x-api-key"], undefined);
});

test("every server-side RPC path goes through serverConnection / serverRpcConfig (no other client, no WebSocket)", () => {
  const env = src("lib/server/env.ts");
  assert.match(env, /connection \?\?= createServerConnection\(serverRpcConfig\(\), fetch\)/);
  assert.match(env, /httpHeaders: \{ \.\.\.config\.headers \}/);
  assert.match(env, /fetch: retryingFetch\(rpcFetch\(config, fetchImpl\)\)/);
  // The /api/rpc proxy builds its upstream request with the key header.
  const proxy = src("app/api/rpc/route.ts");
  assert.match(proxy, /upstream\(rpc\)\(rpc\.url, rpcPostInit\(rpc, JSON\.stringify\(checked\.request\)\)\)/);
  assert.match(proxy, /retryingFetch\(rpcFetch\(rpc, fetch\)/);
  assert.doesNotMatch(proxy, /serverRpcUrl/);
  // Nowhere in the server code is another RPC client built, a subscription opened or the env read directly.
  const server = ["lib/server/send.ts", "lib/server/charges-http.ts", "lib/server/charge-link.ts", "lib/server/rpc-send.ts", "app/api/relay/route.ts", "app/api/faucet/route.ts", "app/api/pay/route.ts", "app/api/short/used/route.ts"];
  for (const f of server) {
    const s = src(f);
    assert.doesNotMatch(s, /new Connection\(|SOLANA_RPC_URL|onSignature|onAccountChange|confirmTransaction/, f);
  }
});

test("the /api/rpc upstream request carries X-Api-Key and JSON content type", () => {
  const init = rpcPostInit(parseRpcConfig({ SOLANA_RPC_URL: HELIUS, SOLANA_RPC_API_KEY: SECRET }), '{"x":1}');
  const h = new Headers(init.headers);
  assert.equal(h.get("x-api-key"), SECRET);
  assert.equal(h.get("content-type"), "application/json");
  assert.equal(init.method, "POST");
  assert.equal(init.body, '{"x":1}');
  assert.equal(new Headers(rpcPostInit(parseRpcConfig({ SOLANA_RPC_URL: HELIUS }), "{}").headers).get("x-api-key"), null);
});

test("cold start: register() refuses a URL with ?api-key= (the instance serves nothing) and accepts the header form", async () => {
  const saved = { ...process.env };
  const logs = [mock.method(console, "log", () => {}), mock.method(console, "error", () => {}), mock.method(console, "warn", () => {})];
  try {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.SOLANA_RPC_URL = `${HELIUS}/?api-key=${SECRET}`;
    process.env.SOLANA_RPC_API_KEY = "";
    await assert.rejects(register(), (e: unknown) => e instanceof RpcConfigError && !e.message.includes(SECRET));
    process.env.SOLANA_RPC_URL = HELIUS;
    process.env.SOLANA_RPC_API_KEY = SECRET;
    await register();
    for (const m of logs) for (const c of m.mock.calls) assert.doesNotMatch(JSON.stringify(c.arguments), new RegExp(SECRET));
  } finally {
    for (const m of logs) m.mock.restore();
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

function runScript(file: string, env: Record<string, string>) {
  const base = { ...process.env };
  for (const k of ["SOLANA_RPC_URL", "SOLANA_RPC_API_KEY", "KV_REST_API_URL", "UPSTASH_REDIS_REST_URL"]) delete base[k];
  return spawnSync(process.execPath, [file], { cwd: APP, env: { ...base, ...env }, encoding: "utf8", timeout: 20_000 });
}

test("build: check-rpc-config fails the build on ?api-key= and prints neither the key nor the path", () => {
  const bad = runScript("scripts/check-rpc-config.ts", { SOLANA_RPC_URL: `${HELIUS}/?api-key=${SECRET}` });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /\[rpc-config\] refused: SOLANA_RPC_URL must not contain a query string/);
  assert.doesNotMatch(bad.stdout + bad.stderr, new RegExp(SECRET));

  const ok = runScript("scripts/check-rpc-config.ts", { SOLANA_RPC_URL: HELIUS, SOLANA_RPC_API_KEY: SECRET });
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /^\[rpc-config\] ok host=devnet\.helius-rpc\.com X-Api-Key header$/m);
  assert.doesNotMatch(ok.stdout + ok.stderr, new RegExp(SECRET));

  const alchemy = runScript("scripts/check-rpc-config.ts", { SOLANA_RPC_URL: ALCHEMY_PATH_KEY });
  assert.equal(alchemy.status, 0, "the transition URL still builds");
  assert.doesNotMatch(alchemy.stdout + alchemy.stderr, new RegExp(SECRET));

  assert.match(readFileSync(new URL("../package.json", import.meta.url), "utf8"), /"build": "node \.\.\/scripts\/pq-tls-check\.mjs; node scripts\/check-rpc-config\.ts && next build"/);
});

test("pq-tls-check: a SOLANA_RPC_URL with credentials is reported refused-url, never contacted, never printed", () => {
  const script = fileURLToPath(new URL("../../scripts/pq-tls-check.mjs", import.meta.url));
  for (const url of [`${HELIUS}/?api-key=${SECRET}`, `https://u:${SECRET}@devnet.helius-rpc.com`]) {
    const out = execFileSync(process.execPath, [script], {
      env: Object.fromEntries(Object.entries({ ...process.env, SOLANA_RPC_URL: url, KV_REST_API_URL: "", UPSTASH_REDIS_REST_URL: "" }).filter(([, v]) => v !== undefined)) as NodeJS.ProcessEnv,
      encoding: "utf8",
      timeout: 20_000,
    });
    assert.doesNotMatch(out, new RegExp(SECRET));
    assert.doesNotMatch(out, /devnet\.helius-rpc\.com/, "not even its host: it was not contacted");
    assert.match(out, /RESULT node=\S+ openssl=\S+ kv=unset rpc=refused-url$/m);
  }
});

// ------------------------------------------------------------ W7i task A: the key goes only to its provider

const ALCHEMY = "https://solana-devnet.g.alchemy.com/v2/alchemy-path-key-0000";
const KEY_RULE = /^SOLANA_RPC_API_KEY may only be sent to https:\/\/devnet\.helius-rpc\.com or https:\/\/mainnet\.helius-rpc\.com/;

test("W7i: the key's allowlist is Helius devnet and mainnet, in code", () => {
  assert.deepEqual([...RPC_KEY_HOSTS], ["devnet.helius-rpc.com", "mainnet.helius-rpc.com"]);
  assert.equal(parseRpcConfig({ SOLANA_RPC_URL: "https://mainnet.helius-rpc.com", SOLANA_RPC_API_KEY: SECRET }).headers[RPC_API_KEY_HEADER], SECRET);
  // Case and the explicit default port normalize to the same host.
  assert.equal(parseRpcConfig({ SOLANA_RPC_URL: "https://DEVNET.Helius-RPC.com:443/", SOLANA_RPC_API_KEY: SECRET }).host, "devnet.helius-rpc.com");
});

test("W7i: Alchemy rollback that forgot the Helius key: refused, and the error names neither the key nor the URL", () => {
  for (const url of [ALCHEMY, "https://solana-devnet.g.alchemy.com", PUBLIC_DEVNET_RPC]) {
    const e = refusal({ SOLANA_RPC_URL: url, SOLANA_RPC_API_KEY: SECRET });
    assert.match(e.message, KEY_RULE);
    assert.match(e.message, /delete SOLANA_RPC_API_KEY/);
    assert.doesNotMatch(`${e.message}\n${e.stack}`, new RegExp(SECRET));
    assert.doesNotMatch(`${e.message}\n${e.stack}`, /alchemy|alchemy-path-key|api\.devnet\.solana/i);
  }
  // Without the key, the same Alchemy URL is still accepted (the rollback itself works).
  assert.deepEqual(parseRpcConfig({ SOLANA_RPC_URL: ALCHEMY }).headers, {});
});

test("W7i: lookalike and neighbouring hosts never get the key", () => {
  for (const url of [
    "https://devnet.helius-rpc.com.evil.tld",
    "https://devnet.helius-rpc.com.",
    "https://evil-devnet.helius-rpc.com",
    "https://x.devnet.helius-rpc.com",
    "https://devnet-helius-rpc.com",
    "https://helius-rpc.com",
    "https://devnet.helius-rpc.co",
    "https://evil.tld/devnet.helius-rpc.com",
    "https://devnet.helius-rpc.com:8443",
    "https://devnet.hеlius-rpc.com", // Cyrillic "е": punycode after parsing
    "https://127.0.0.1",
  ]) {
    const e = refusal({ SOLANA_RPC_URL: url, SOLANA_RPC_API_KEY: SECRET });
    assert.match(e.message, KEY_RULE, url);
    assert.doesNotMatch(`${e.message}\n${e.stack}`, new RegExp(SECRET));
    assert.doesNotMatch(e.message, /evil|8443|127\.0\.0\.1|xn--/, `${url}: the configured host is not echoed`);
  }
  // A local validator over http takes no key either (plain http is refused first, for the same reason).
  assert.match(refusal({ SOLANA_RPC_URL: "http://127.0.0.1:8899", SOLANA_RPC_API_KEY: SECRET }).message, /SOLANA_RPC_API_KEY may only|https/);
});

test("W7i: fails closed on every call: serverRpcConfig and serverConnection throw before any request", async () => {
  const saved = { SOLANA_RPC_URL: process.env.SOLANA_RPC_URL, SOLANA_RPC_API_KEY: process.env.SOLANA_RPC_API_KEY };
  const fetchSpy = mock.method(globalThis, "fetch", async () => Response.json({}));
  try {
    process.env.SOLANA_RPC_URL = ALCHEMY;
    process.env.SOLANA_RPC_API_KEY = SECRET;
    assert.throws(() => serverRpcConfig(), (e: unknown) => e instanceof RpcConfigError && KEY_RULE.test(e.message));
    assert.throws(() => serverConnection(), (e: unknown) => e instanceof RpcConfigError && !e.message.includes(SECRET));
    assert.equal(fetchSpy.mock.callCount(), 0, "nothing was sent to the other host");
  } finally {
    fetchSpy.mock.restore();
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

test("W7i: cold start refuses the Alchemy URL with the Helius key", async () => {
  const saved = { ...process.env };
  const logs = [mock.method(console, "log", () => {}), mock.method(console, "error", () => {})];
  try {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.SOLANA_RPC_URL = ALCHEMY;
    process.env.SOLANA_RPC_API_KEY = SECRET;
    await assert.rejects(register(), (e: unknown) => e instanceof RpcConfigError && KEY_RULE.test(e.message) && !e.message.includes(SECRET));
    process.env.SOLANA_RPC_URL = "https://devnet.helius-rpc.com.evil.tld";
    await assert.rejects(register(), (e: unknown) => e instanceof RpcConfigError && KEY_RULE.test(e.message));
    for (const m of logs) for (const c of m.mock.calls) assert.doesNotMatch(JSON.stringify(c.arguments), new RegExp(SECRET));
  } finally {
    for (const m of logs) m.mock.restore();
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

test("W7i: the build fails on the Alchemy rollback and on a lookalike host while the key is set, printing neither", () => {
  for (const url of [ALCHEMY, "https://devnet.helius-rpc.com.evil.tld"]) {
    const r = runScript("scripts/check-rpc-config.ts", { SOLANA_RPC_URL: url, SOLANA_RPC_API_KEY: SECRET });
    assert.equal(r.status, 1, url);
    assert.match(r.stderr, /\[rpc-config\] refused: SOLANA_RPC_API_KEY may only be sent to/);
    assert.doesNotMatch(r.stdout + r.stderr, new RegExp(SECRET));
    assert.doesNotMatch(r.stdout + r.stderr, /alchemy-path-key|evil/);
  }
});

test("W7i: pq-tls-check reports refused-url for a key on another host and never contacts or prints it", () => {
  const script = fileURLToPath(new URL("../../scripts/pq-tls-check.mjs", import.meta.url));
  for (const url of [ALCHEMY, "https://devnet.helius-rpc.com.evil.tld"]) {
    const out = execFileSync(process.execPath, [script], {
      env: Object.fromEntries(Object.entries({ ...process.env, SOLANA_RPC_URL: url, SOLANA_RPC_API_KEY: SECRET, KV_REST_API_URL: "", UPSTASH_REDIS_REST_URL: "" }).filter(([, v]) => v !== undefined)) as NodeJS.ProcessEnv,
      encoding: "utf8",
      timeout: 20_000,
    });
    assert.doesNotMatch(out, new RegExp(SECRET));
    assert.doesNotMatch(out, /alchemy|evil/i, "the host was not contacted, nor printed");
    assert.match(out, /rpc: refused, not contacted: SOLANA_RPC_API_KEY may only be sent to/);
    assert.match(out, /RESULT node=\S+ openssl=\S+ kv=unset rpc=refused-url$/m);
  }
});
