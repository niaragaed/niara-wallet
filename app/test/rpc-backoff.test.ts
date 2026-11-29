import { test } from "node:test";
import assert from "node:assert/strict";
import { RpcBusyError, backoffDelay, isRetryableStatus, retryAfterMs, retryingFetch } from "../src/lib/rpc/backoff.ts";
import { createMemo } from "../src/lib/rpc/memo.ts";
import { dedupingFetch } from "../src/lib/rpc/dedupe-fetch.ts";
import { HIDDEN_MIN_MS, pollDelay } from "../src/lib/rpc/poll.ts";
import { errorText, isRpcBusy } from "../src/lib/error-text.ts";
import { en } from "../src/lib/i18n/en.ts";
import { pt } from "../src/lib/i18n/pt.ts";

const opts = { baseMs: 100, capMs: 1000 };

test("backoffDelay grows exponentially, is capped, and is jittered below the ceiling", () => {
  const top = () => 0.999999;
  assert.equal(backoffDelay(0, opts, top), 99);
  assert.equal(backoffDelay(1, opts, top), 199);
  assert.equal(backoffDelay(2, opts, top), 399);
  assert.equal(backoffDelay(10, opts, top), 999);
  assert.equal(backoffDelay(3, opts, () => 0), 0);
  for (let a = 0; a < 12; a++) {
    const d = backoffDelay(a, opts);
    assert.ok(d >= 0 && d < 1000);
  }
});

test("retryable statuses: 429, 408 and 5xx only", () => {
  for (const s of [429, 408, 500, 502, 503, 504]) assert.equal(isRetryableStatus(s), true, String(s));
  for (const s of [200, 400, 401, 403, 404, 413]) assert.equal(isRetryableStatus(s), false, String(s));
});

test("retryAfterMs reads seconds and dates", () => {
  assert.equal(retryAfterMs("2"), 2000);
  assert.equal(retryAfterMs(null), null);
  assert.equal(retryAfterMs("soon"), null);
  assert.equal(retryAfterMs(new Date(10_000).toUTCString(), 4_000), 6000);
});

function fakeFetch(statuses: (number | Error)[], headers: Record<string, string> = {}) {
  const calls: number[] = [];
  const f = (async () => {
    const next = statuses[Math.min(calls.length, statuses.length - 1)]!;
    calls.push(calls.length);
    if (next instanceof Error) throw next;
    return new Response("{}", { status: next, headers });
  }) as typeof fetch;
  return { f, calls };
}

test("retryingFetch retries 429/5xx and returns the first good answer", async () => {
  const { f, calls } = fakeFetch([429, 503, 200]);
  const waits: number[] = [];
  const res = await retryingFetch(f, { retries: 4, ...opts }, { sleep: async (ms) => void waits.push(ms), random: () => 0.5 })("http://x");
  assert.equal(res.status, 200);
  assert.equal(calls.length, 3);
  assert.deepEqual(waits, [50, 100]);
});

test("retryingFetch retries network failures", async () => {
  const { f, calls } = fakeFetch([new TypeError("fetch failed"), 200]);
  const res = await retryingFetch(f, { retries: 2, ...opts }, { sleep: async () => {}, random: () => 0 })("http://x");
  assert.equal(res.status, 200);
  assert.equal(calls.length, 2);
});

test("retryingFetch honors Retry-After, capped", async () => {
  const waits: number[] = [];
  const deps = { sleep: async (ms: number) => void waits.push(ms), random: () => 0 };
  await retryingFetch(fakeFetch([429, 200], { "retry-after": "1" }).f, { retries: 1, ...opts }, deps)("http://x");
  await retryingFetch(fakeFetch([429, 200], { "retry-after": "60" }).f, { retries: 1, ...opts }, deps)("http://x");
  assert.deepEqual(waits, [1000, 1000]);
});

test("retryingFetch gives up with RpcBusyError (never the raw 429) after the last retry", async () => {
  const { f, calls } = fakeFetch([429]);
  await assert.rejects(
    retryingFetch(f, { retries: 2, ...opts }, { sleep: async () => {}, random: () => 0 })("http://x"),
    (e: unknown) => e instanceof RpcBusyError && e.status === 429,
  );
  assert.equal(calls.length, 3);
});

test("retryingFetch does not retry client errors", async () => {
  const { f, calls } = fakeFetch([403]);
  const res = await retryingFetch(f, { retries: 3, ...opts }, { sleep: async () => {} })("http://x");
  assert.equal(res.status, 403);
  assert.equal(calls.length, 1);
});

test("memo shares in-flight calls, caches for the ttl, never caches failures", async () => {
  let t = 0;
  const memo = createMemo(() => t);
  let n = 0;
  const call = () => memo.run("k", 1000, async () => ++n);
  assert.deepEqual(await Promise.all([call(), call()]), [1, 1]);
  assert.equal(await call(), 1);
  t = 1000;
  assert.equal(await call(), 2);
  memo.clear();
  assert.equal(await call(), 3);

  let fails = 0;
  const bad = () => memo.run("bad", 1000, async () => { throw new Error(`boom ${++fails}`); });
  await assert.rejects(bad(), /boom 1/);
  await assert.rejects(bad(), /boom 2/);
});

test("dedupingFetch shares identical in-flight requests, restores each id, and keeps getTransaction", async () => {
  let net = 0;
  const base = (async (_u: unknown, init?: RequestInit) => {
    net++;
    const req = JSON.parse(String(init?.body)) as { id: number };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { v: net } }), { status: 200 });
  }) as typeof fetch;
  const f = dedupingFetch(base);
  const post = (id: number, method: string, params: unknown[]) =>
    f("http://x/api/rpc", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) }).then((r) => r.json() as Promise<{ id: number; result: { v: number } }>);

  const [a, b] = await Promise.all([post(1, "getAccountInfo", ["k"]), post(2, "getAccountInfo", ["k"])]);
  assert.equal(net, 1);
  assert.deepEqual([a.id, b.id], [1, 2]);
  assert.equal(a.result.v, b.result.v);

  await post(3, "getAccountInfo", ["k"]); // not kept: fetched again
  assert.equal(net, 2);

  await post(4, "getTransaction", ["sig"]);
  const again = await post(5, "getTransaction", ["sig"]);
  assert.equal(net, 3);
  assert.equal(again.id, 5);
});

test("polling slows down in a hidden tab", () => {
  assert.equal(pollDelay(3000, false), 3000);
  assert.equal(pollDelay(3000, true), HIDDEN_MIN_MS);
  assert.equal(pollDelay(4000, true), 20_000);
});

test("RPC failures become a short PT/EN message, never the raw error", () => {
  const raws = [
    new RpcBusyError(429),
    new Error("429 Too Many Requests: Too many requests for a specific RPC call"),
    new Error('503 Service Unavailable: {"jsonrpc":"2.0"}'),
    new TypeError("Failed to fetch"),
  ];
  for (const e of raws) {
    assert.equal(isRpcBusy(e), true);
    assert.equal(errorText(e, en), "Devnet is busy, retrying...");
    assert.equal(errorText(e, pt), "Rede devnet congestionada, tentando de novo...");
  }
  assert.equal(isRpcBusy(new Error("token mint not found on devnet")), false);
});
