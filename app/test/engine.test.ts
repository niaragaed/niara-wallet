// E4b task C: the passkey re-check after a device removal (lib/engine.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { RECHECK_RETRY_DELAYS_MS, engineBaseUrl, engineConnectOrigins, recheckPasskeys } from "../src/lib/engine.ts";
import { buildCsp } from "../src/lib/security/csp.ts";

const wallet = Keypair.generate().publicKey;
const BASE = "https://api.niaraglobal.com";

/** A fetch that answers from `answers` in order (a thrown Error is a network failure) and records the calls. */
function fakeFetch(answers: (Response | Error)[]) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const next = answers.shift();
    if (!next) throw new Error("no more answers");
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { fn, calls };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

test("engineBaseUrl: https:// with no trailing slash; localhost http outside production only", () => {
  assert.equal(engineBaseUrl("https://api.niaraglobal.com", true), "https://api.niaraglobal.com");
  assert.equal(engineBaseUrl(" https://api.niaraglobal.com ", true), "https://api.niaraglobal.com");
  assert.equal(engineBaseUrl("https://example.org/engine", true), "https://example.org/engine");
  for (const bad of ["", "   ", "https://api.niaraglobal.com/", "http://api.niaraglobal.com", "api.niaraglobal.com", "https://u:p@api.niaraglobal.com", "https://api.niaraglobal.com?x=1", "ftp://x"]) {
    assert.equal(engineBaseUrl(bad, true), null, bad);
  }
  assert.equal(engineBaseUrl(undefined, false), null);
  assert.equal(engineBaseUrl("http://localhost:8787", false), "http://localhost:8787");
  assert.equal(engineBaseUrl("http://127.0.0.1:8787", false), "http://127.0.0.1:8787");
  assert.equal(engineBaseUrl("http://localhost:8787", true), null, "never plain http in production");
});

test("recheck: one POST, no body, no credentials, to /v1/wallets/<wallet>/passkeys/recheck", async () => {
  const f = fakeFetch([json(200, { cancelled: ["o1", "o2"] })]);
  const out = await recheckPasskeys(wallet, { base: BASE, fetch: f.fn, sleep: async () => {} });
  assert.deepEqual(out, { kind: "done", cancelled: ["o1", "o2"] });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0]!.url, `${BASE}/v1/wallets/${wallet.toBase58()}/passkeys/recheck`);
  assert.equal(f.calls[0]!.init?.method, "POST");
  assert.equal(f.calls[0]!.init?.body, undefined);
  assert.equal(f.calls[0]!.init?.credentials, "omit");
});

test("recheck: no engine configured means no call at all", async () => {
  const f = fakeFetch([]);
  assert.deepEqual(await recheckPasskeys(wallet, { base: null, fetch: f.fn }), { kind: "skipped" });
  assert.equal(f.calls.length, 0);
});

test("recheck: at most two retries (three attempts), 2 s then 5 s apart, on 503, 429 and network errors", async () => {
  const waits: number[] = [];
  const f = fakeFetch([json(503, { error: "chain_unavailable" }), new Error("offline"), json(429, {}), json(200, { cancelled: [] })]);
  const out = await recheckPasskeys(wallet, { base: BASE, fetch: f.fn, sleep: async (ms) => void waits.push(ms) });
  assert.deepEqual(out, { kind: "failed", attempts: 3 });
  assert.equal(f.calls.length, 3, "never a fourth attempt");
  assert.deepEqual(waits, [...RECHECK_RETRY_DELAYS_MS]);
  assert.deepEqual(RECHECK_RETRY_DELAYS_MS, [2_000, 5_000]);
});

test("recheck: a retry that succeeds stops there; a 4xx other than 429 is final; nothing ever throws", async () => {
  const ok = fakeFetch([json(503, {}), json(200, { cancelled: ["a"] })]);
  assert.deepEqual(await recheckPasskeys(wallet, { base: BASE, fetch: ok.fn, sleep: async () => {} }), { kind: "done", cancelled: ["a"] });
  assert.equal(ok.calls.length, 2);

  const bad = fakeFetch([json(400, { error: "invalid_wallet" })]);
  assert.deepEqual(await recheckPasskeys(wallet, { base: BASE, fetch: bad.fn, sleep: async () => {} }), { kind: "failed", attempts: 1 });
  assert.equal(bad.calls.length, 1);

  // A 200 with an unexpected body still counts as done (the engine did the work).
  const odd = fakeFetch([new Response("not json", { status: 200 })]);
  assert.deepEqual(await recheckPasskeys(wallet, { base: BASE, fetch: odd.fn, sleep: async () => {} }), { kind: "done", cancelled: [] });
});

test("CSP: connect-src lists the engine's origin only when one is configured", () => {
  assert.deepEqual(engineConnectOrigins(null), []);
  assert.deepEqual(engineConnectOrigins("https://example.org/engine"), ["https://example.org"]);
  const csp = buildCsp({ nonce: "n", dev: false, connect: engineConnectOrigins(BASE) });
  assert.match(csp, /connect-src 'self' https:\/\/api\.niaraglobal\.com;/);
  assert.match(csp, /frame-ancestors 'none'/);
});
