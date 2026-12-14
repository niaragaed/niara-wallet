// W7i task B: plan B for a Helius devnet that refuses the X-Api-Key header. SOLANA_RPC_KEY_MODE=query
// (default header) makes the server append ?api-key=<key> itself, for the allowlisted hosts only; the
// request URL lives only inside rpcFetch, and the key never appears in a log line, an error, a body
// passed back, the client-error route or pq-tls-check's output. SOLANA_RPC_URL still never holds a query.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { inspect } from "node:util";
import { fileURLToPath } from "node:url";
import {
  REDACTED,
  RPC_API_KEY_HEADER,
  RpcConfigError,
  errorText,
  parseRpcConfig,
  redactRpcKey,
  redactSecret,
  redactedError,
  rpcFetch,
  rpcPostInit,
} from "../src/lib/server/rpc-config.ts";
import { createServerConnection } from "../src/lib/server/env.ts";
import { retryingFetch } from "../src/lib/rpc/backoff.ts";
import { handleClientError } from "../src/lib/server/client-error-route.ts";
import { register } from "../src/instrumentation.ts";

const KEY = "0f3c2a91-7b4e-4d2a-9c11-5e6f7a8b9c0d"; // the shape of a Helius key (a UUID)
const HELIUS = "https://devnet.helius-rpc.com";
const QUERY_ENV = { SOLANA_RPC_URL: HELIUS, SOLANA_RPC_API_KEY: KEY, SOLANA_RPC_KEY_MODE: "query" };
const KEYED_URL = `${HELIUS}/?api-key=${KEY}`;
const GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const APP = fileURLToPath(new URL("..", import.meta.url));

/** No piece of the key of 8 characters or more: not the key, not a cut of it. */
function assertNoKey(text: string, what = "output", key = KEY) {
  for (let i = 0; i + 8 <= key.length; i++) assert.ok(!text.includes(key.slice(i, i + 8)), `${what} holds a piece of the key: ${text}`);
}

/** Every console line written while `fn` runs. */
async function captureConsole<T>(fn: () => Promise<T> | T): Promise<{ result: T | undefined; error: unknown; lines: string }> {
  const methods = ["log", "error", "warn", "info", "debug"] as const;
  const spies = methods.map((m) => mock.method(console, m, () => {}));
  let result: T | undefined;
  let error: unknown;
  try {
    result = await fn();
  } catch (e) {
    error = e;
  } finally {
    for (const s of spies) s.mock.restore();
  }
  const lines = spies.flatMap((s) => s.mock.calls.map((c) => c.arguments.map((a) => (typeof a === "string" ? a : inspect(a, { depth: 6, showHidden: true }))).join(" "))).join("\n");
  return { result, error, lines };
}

async function withEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T> | T): Promise<T> {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k];
  else process.env[k] = v;
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

type Seen = { url: string; headers: Record<string, string> };
/** A fake upstream that records each request and answers `answer(url, JSON-RPC id)`. */
function fakeUpstream(answer: (url: string, id: unknown) => Response | Promise<Response>) {
  const seen: Seen[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    seen.push({ url, headers: Object.fromEntries(new Headers(init?.headers).entries()) });
    let id: unknown = null;
    try {
      id = (JSON.parse(String(init?.body)) as { id?: unknown }).id ?? null;
    } catch {
      // not JSON
    }
    return answer(url, id);
  }) as typeof fetch;
  return { f, seen };
}
const genesisAnswer = async (_url: string, id: unknown) => Response.json({ jsonrpc: "2.0", id, result: GENESIS });

// ------------------------------------------------------------------ the setting

test("mode: header by default, query on request; SOLANA_RPC_URL still never holds a query", () => {
  const header = parseRpcConfig({ SOLANA_RPC_URL: HELIUS, SOLANA_RPC_API_KEY: KEY });
  assert.equal(header.keyMode, "header");
  assert.deepEqual(header.headers, { [RPC_API_KEY_HEADER]: KEY });
  assert.equal(parseRpcConfig({ ...QUERY_ENV, SOLANA_RPC_KEY_MODE: "header" }).keyMode, "header");
  assert.equal(parseRpcConfig({ ...QUERY_ENV, SOLANA_RPC_KEY_MODE: " Query " }).keyMode, "query");

  const query = parseRpcConfig(QUERY_ENV);
  assert.equal(query.keyMode, "query");
  assert.equal(query.url, HELIUS, "the configured URL stays bare");
  assert.deepEqual(query.headers, {}, "no header in query mode");
  // The keyed URL is nowhere on the config object: not printed, not serialized, not enumerable or hidden.
  assertNoKey(JSON.stringify(query), "JSON of the config");
  assertNoKey(inspect(query, { showHidden: true, depth: 10 }), "inspect of the config");
  assertNoKey(Object.getOwnPropertyNames(query).map((k) => String((query as unknown as Record<string, unknown>)[k])).join(" "), "its properties");

  // Query mode does not relax the URL rules: a query in SOLANA_RPC_URL is still refused.
  const e = (() => {
    try {
      parseRpcConfig({ ...QUERY_ENV, SOLANA_RPC_URL: KEYED_URL });
    } catch (x) {
      return x;
    }
  })();
  assert.ok(e instanceof RpcConfigError && /query string/.test(e.message));
  assertNoKey(String((e as Error).stack), "the refusal");
});

test("mode: an unknown value, a short key and a key for another host are refused, without echoing values", () => {
  for (const [env, rule] of [
    [{ ...QUERY_ENV, SOLANA_RPC_KEY_MODE: "querry" }, /SOLANA_RPC_KEY_MODE must be header \(the default\) or query/],
    [{ ...QUERY_ENV, SOLANA_RPC_KEY_MODE: "url" }, /SOLANA_RPC_KEY_MODE must be/],
    [{ ...QUERY_ENV, SOLANA_RPC_API_KEY: "short-key" }, /shorter than 16 characters/],
    // Task A applies to query mode too: the key is appended only for the allowlisted hosts.
    [{ ...QUERY_ENV, SOLANA_RPC_URL: "https://solana-devnet.g.alchemy.com/v2/x" }, /SOLANA_RPC_API_KEY may only be sent to/],
    [{ ...QUERY_ENV, SOLANA_RPC_URL: "https://devnet.helius-rpc.com.evil.tld" }, /SOLANA_RPC_API_KEY may only be sent to/],
  ] as const) {
    assert.throws(() => parseRpcConfig(env), (x: unknown) => x instanceof RpcConfigError && rule.test(x.message) && !x.message.includes(KEY) && !/querry|evil|alchemy|short-key/.test(x.message));
  }
  // Without a key the mode is ignored (a rollback that forgets to delete it still works).
  const noKey = parseRpcConfig({ SOLANA_RPC_URL: "https://solana-devnet.g.alchemy.com/v2/x", SOLANA_RPC_KEY_MODE: "query" });
  assert.equal(noKey.keyMode, "none");
  assert.deepEqual(noKey.headers, {});
});

// ------------------------------------------------------------------ the request

test("query mode: the shared Connection sends to ?api-key=<key> with no X-Api-Key header; its endpoint stays bare", async () => {
  const up = fakeUpstream(genesisAnswer);
  const conn = createServerConnection(parseRpcConfig(QUERY_ENV), up.f);
  assert.equal(await conn.getGenesisHash(), GENESIS);
  assert.equal(up.seen.length, 1);
  assert.equal(up.seen[0]!.url, KEYED_URL);
  assert.equal(new URL(up.seen[0]!.url).searchParams.get("api-key"), KEY);
  assert.equal(up.seen[0]!.headers["x-api-key"], undefined);
  assert.equal(conn.rpcEndpoint, HELIUS);

  // Header mode is unchanged: bare URL, X-Api-Key header.
  const h = fakeUpstream(genesisAnswer);
  await createServerConnection(parseRpcConfig({ ...QUERY_ENV, SOLANA_RPC_KEY_MODE: undefined }), h.f).getGenesisHash();
  assert.equal(h.seen[0]!.url, HELIUS);
  assert.equal(h.seen[0]!.headers["x-api-key"], KEY);
});

test("query mode: the /api/rpc upstream request (rpcFetch under the proxy's retry) goes to ?api-key= without the header", async () => {
  const rpc = parseRpcConfig(QUERY_ENV);
  const up = fakeUpstream(genesisAnswer);
  const res = await retryingFetch(rpcFetch(rpc, up.f), { retries: 0, baseMs: 1, capMs: 1 })(rpc.url, rpcPostInit(rpc, '{"x":1}'));
  assert.equal(res.status, 200);
  assert.equal(up.seen[0]!.url, KEYED_URL);
  assert.equal(up.seen[0]!.headers["x-api-key"], undefined);
  assert.equal(up.seen[0]!.headers["content-type"], "application/json");
  assert.equal(res.url, "", "the Response handed back does not carry the request URL");
  assert.equal(((await res.json()) as { result: string }).result, GENESIS);
});

test("rpcFetch is bound to SOLANA_RPC_URL: a request to any other URL is refused before anything is sent", async () => {
  const rpc = parseRpcConfig(QUERY_ENV);
  const up = fakeUpstream(genesisAnswer);
  for (const other of ["https://evil.tld", `${HELIUS}/other`, "https://mainnet.helius-rpc.com", "not a url"]) {
    await assert.rejects(rpcFetch(rpc, up.f)(other, { method: "POST" }), (e: unknown) => e instanceof RpcConfigError);
  }
  assert.equal(up.seen.length, 0);
  // The trailing slash is the same endpoint.
  await rpcFetch(rpc, up.f)(`${HELIUS}/`, { method: "POST" });
  assert.equal(up.seen.length, 1);
});

// ------------------------------------------------------------------ the key never comes back out

test("an upstream that echoes the keyed URL in a 401 body: the web3.js error, the body and every log line hold no key", async () => {
  const echo = (url: string) => new Response(JSON.stringify({ error: { code: -32401, message: `invalid api key for ${url} (key ${KEY})` } }), { status: 401, statusText: `Unauthorized ${KEY}` });
  const up = fakeUpstream(echo);
  const conn = createServerConnection(parseRpcConfig(QUERY_ENV), up.f);
  const { error, lines } = await captureConsole(async () => {
    try {
      await conn.getGenesisHash();
    } catch (e) {
      console.error("relay error", e); // what a route's catch logs
      throw e;
    }
  });
  assert.ok(error instanceof Error, "the call fails");
  assert.match(error.message, /401/);
  assert.match(error.message, /\[redacted\]/);
  assertNoKey(errorText(error), "the error");
  assertNoKey(lines, "the logs");
  assert.equal(up.seen[0]!.url, KEYED_URL, "the key did go to the provider");

  // Through the proxy path: the body passed back to the browser is redacted.
  const rpc = parseRpcConfig(QUERY_ENV);
  const res = await rpcFetch(rpc, fakeUpstream(echo).f)(rpc.url, rpcPostInit(rpc, "{}"));
  assert.equal(res.status, 401);
  const body = await res.text();
  assertNoKey(body + res.statusText, "the proxied body");
  assert.match(body, /invalid api key for https:\/\/devnet\.helius-rpc\.com\/\?api-key=\[redacted\]/);
});

test("a network error whose message and cause carry the keyed URL is rethrown without the key; a clean error keeps its identity", async () => {
  const thrower = (async (input: string | URL | Request) => {
    const url = String(input);
    throw new TypeError("fetch failed", { cause: Object.assign(new Error(`connect ECONNREFUSED for ${url}`), { code: "ECONNREFUSED" }) });
  }) as typeof fetch;
  const rpc = parseRpcConfig(QUERY_ENV);
  const { error, lines } = await captureConsole(async () => {
    try {
      await rpcFetch(rpc, thrower)(rpc.url, rpcPostInit(rpc, "{}"));
    } catch (e) {
      console.error("rpc proxy error", e);
      console.error("rpc proxy error", redactRpcKey(errorText(e), process.env));
      throw e;
    }
  });
  assert.ok(error instanceof Error);
  assert.equal(error.name, "TypeError");
  assert.match(errorText(error), /fetch failed[\s\S]*caused by[\s\S]*ECONNREFUSED for https:\/\/devnet\.helius-rpc\.com\/\?api-key=\[redacted\]/);
  assertNoKey(errorText(error), "the error");
  assertNoKey(lines, "the logs");

  // Through the Connection and its retry: what finally comes out holds no key either.
  const conn = createServerConnection(rpc, thrower);
  const out = await captureConsole(() => conn.getGenesisHash());
  assert.ok(out.error);
  assertNoKey(errorText(out.error) + out.lines, "the Connection's error");

  // An error without the key is passed on as is (an abort stays an abort).
  const abort = new DOMException("The operation was aborted", "AbortError");
  assert.equal(redactedError(abort, rpc.redact), abort);
});

test("redaction covers the key raw, percent-encoded, form-encoded and JSON-escaped", () => {
  const odd = "a/b+c=d!e'f(g)h*i~j\"k\\l-0123456789";
  for (const form of [odd, encodeURIComponent(odd), new URLSearchParams({ k: odd }).toString().slice(2), JSON.stringify(odd).slice(1, -1)]) {
    assert.equal(redactSecret(`x ${form} y`, odd), `x ${REDACTED} y`, form);
  }
  assert.equal(redactSecret("nothing here", ""), "nothing here");
  assert.equal(redactRpcKey(`k=${KEY}`, { SOLANA_RPC_API_KEY: ` ${KEY} ` }), `k=${REDACTED}`);
  // A config without a key redacts nothing (and has nothing to redact).
  assert.equal(parseRpcConfig({ SOLANA_RPC_URL: HELIUS }).redact(KEY), KEY);
});

test("cold start in query mode: register() accepts it and prints no key", async () => {
  await withEnv({ NEXT_RUNTIME: "nodejs", ...QUERY_ENV }, async () => {
    const { error, lines } = await captureConsole(() => register());
    assert.equal(error, undefined);
    assertNoKey(lines, "register's output");
  });
});

// The client sanitizer already removes a UUID as a blob; this key's short dotted pieces would survive
// it, so only the route's own redaction can remove it.
const DOTTED_KEY = "nia.ra.hel.ius.dev.net.k01";

test("the client-error route: a report that carries the key (whole, URL-encoded or in a URL) is logged without any piece of it", async () => {
  for (const key of [KEY, DOTTED_KEY]) {
    const keyedUrl = `${HELIUS}/?api-key=${encodeURIComponent(key)}`;
    await withEnv({ ...QUERY_ENV, SOLANA_RPC_API_KEY: key, NODE_ENV: "test" }, async () => {
      const lines: string[] = [];
      let ip = 0;
      for (const message of [`rpc failed ${keyedUrl}`, `key ${key}`, `key ${encodeURIComponent(key)}`, `${key}${key}`]) {
        const body = JSON.stringify({ v: 1, build: "eea5671abcde", route: "/contacts", source: "boundary", name: "TypeError", message, stack: [`at f (${keyedUrl})`], engine: "gecko", version: "159" });
        const req = new Request("https://wallet.example/api/client-error", {
          method: "POST",
          headers: { origin: "https://wallet.example", "content-type": "application/json", "x-real-ip": `10.77.0.${++ip}` },
          body,
        });
        const res = await handleClientError(req, (l) => lines.push(l));
        assert.equal(res.status, 204, message);
      }
      assert.equal(lines.length, 4);
      for (const l of lines) assertNoKey(l, "the client-error line", key);
    });
  }
});

// ------------------------------------------------------------------ build check and pq-tls-check

function runScript(file: string, args: string[], env: Record<string, string>) {
  const base: Record<string, string | undefined> = { ...process.env };
  for (const k of ["SOLANA_RPC_URL", "SOLANA_RPC_API_KEY", "SOLANA_RPC_KEY_MODE", "KV_REST_API_URL", "UPSTASH_REDIS_REST_URL"]) delete base[k];
  return spawnSync(process.execPath, [file, ...args], { cwd: APP, env: { ...base, ...env } as NodeJS.ProcessEnv, encoding: "utf8", timeout: 20_000 });
}

test("build: check-rpc-config prints the query mode without the key, and fails on an unknown mode", () => {
  const ok = runScript("scripts/check-rpc-config.ts", [], QUERY_ENV);
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /^\[rpc-config\] ok host=devnet\.helius-rpc\.com api-key query parameter \(added by the server\)$/m);
  assertNoKey(ok.stdout + ok.stderr, "check-rpc-config");

  const bad = runScript("scripts/check-rpc-config.ts", [], { ...QUERY_ENV, SOLANA_RPC_KEY_MODE: "querystring" });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /\[rpc-config\] refused: SOLANA_RPC_KEY_MODE must be header \(the default\) or query/);
  assertNoKey(bad.stdout + bad.stderr, "check-rpc-config");

  const leftover = runScript("scripts/check-rpc-config.ts", [], { SOLANA_RPC_URL: "https://solana-devnet.g.alchemy.com/v2/x", SOLANA_RPC_KEY_MODE: "query" });
  assert.equal(leftover.status, 0, "a leftover mode without a key does not fail a rollback");
  assert.match(leftover.stdout, /note: SOLANA_RPC_KEY_MODE is set but SOLANA_RPC_API_KEY is not: ignored/);
});

test("pq-tls-check: query mode reads the host only and prints no key (checked without opening a connection)", async () => {
  const script = new URL("../../scripts/pq-tls-check.mjs", import.meta.url);
  const { rpcHost } = (await import(script.href)) as { rpcHost: (env: Record<string, string | undefined>) => unknown };
  const { result, lines } = await captureConsole(() => rpcHost(QUERY_ENV));
  assert.equal(result, "devnet.helius-rpc.com");
  assertNoKey(lines, "pq-tls-check");

  // Refused configurations are reported, never contacted, and print no key.
  for (const env of [
    { ...QUERY_ENV, SOLANA_RPC_URL: KEYED_URL },
    { ...QUERY_ENV, SOLANA_RPC_URL: "https://solana-devnet.g.alchemy.com/v2/x" },
    { ...QUERY_ENV, SOLANA_RPC_KEY_MODE: "bogus" },
  ]) {
    const out = execFileSync(process.execPath, [fileURLToPath(script)], { env: { ...runScriptEnv(), ...env }, encoding: "utf8", timeout: 20_000 });
    assertNoKey(out, "pq-tls-check");
    assert.match(out, /RESULT node=\S+ openssl=\S+ kv=unset rpc=refused-url$/m);
  }
});

/** This process's environment, without the store variables (so the check contacts nothing). */
function runScriptEnv(): NodeJS.ProcessEnv {
  return { ...process.env, KV_REST_API_URL: "", UPSTASH_REDIS_REST_URL: "" };
}
