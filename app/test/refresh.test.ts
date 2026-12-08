// W7 task D: after a confirmation, balances are re-read with a short backoff until they change (at
// most 10 s), then the latest value is shown anyway.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_WAIT_MS, REFRESH_DELAYS_MS, balanceFingerprint, balancesBeforeLastChange, lastSeenBalances, lastWalletChangeAt, notifyWalletChanged, refreshUntilChanged } from "../src/lib/rpc/refresh.ts";

function clock() {
  let t = 0;
  const slept: number[] = [];
  return { slept, deps: { now: () => t, sleep: async (ms: number) => void (slept.push(ms), (t += ms)) } };
}

test("the delays are short and add up to less than 10 s", () => {
  assert.ok(REFRESH_DELAYS_MS.reduce((a, b) => a + b, 0) < MAX_WAIT_MS);
  assert.ok(REFRESH_DELAYS_MS[0]! <= 500);
});

test("re-reads until the value differs, showing every value read", async () => {
  const c = clock();
  const values = [5n, 5n, 5n, 7n];
  const seen: bigint[] = [];
  const r = await refreshUntilChanged(async () => values.shift()!, (v) => v !== 5n, { deps: c.deps, onValue: (v) => seen.push(v) });
  assert.deepEqual(r, { value: 7n, changed: true });
  assert.deepEqual(seen, [5n, 5n, 5n, 7n]);
  assert.deepEqual(c.slept, [300, 600, 900]);
});

test("the first read is immediate: no wait when the node already has the new balance", async () => {
  const c = clock();
  const r = await refreshUntilChanged(async () => 9n, (v) => v !== 5n, { deps: c.deps });
  assert.equal(r.changed, true);
  assert.deepEqual(c.slept, []);
});

test("stops within 10 s with the latest value when the RPC keeps the old one", async () => {
  const c = clock();
  let reads = 0;
  const r = await refreshUntilChanged(async () => (reads++, 5n), (v) => v !== 5n, { deps: c.deps });
  assert.deepEqual(r, { value: 5n, changed: false });
  assert.ok(c.deps.now() <= MAX_WAIT_MS, `waited ${c.deps.now()} ms`);
  assert.ok(reads >= 5);
});

test("a failed read is retried; when every read fails the error is thrown", async () => {
  const c = clock();
  let n = 0;
  const r = await refreshUntilChanged(async () => {
    if (n++ < 2) throw new Error("busy");
    return 8n;
  }, (v) => v !== 5n, { deps: c.deps });
  assert.deepEqual(r, { value: 8n, changed: true });
  await assert.rejects(() => refreshUntilChanged(async () => Promise.reject(new Error("down")), () => true, { deps: clock().deps }), /down/);
});

test("fingerprint covers SOL and every token; a confirmation keeps what was on screen before it", () => {
  const b = { lamports: 10n, tokens: [{ amount: 1n }, { amount: null }] };
  assert.equal(balanceFingerprint(b), "10:1:-1");
  assert.notEqual(balanceFingerprint({ ...b, tokens: [{ amount: 2n }, { amount: null }] }), balanceFingerprint(b));
  lastSeenBalances.set("W", "10:1:-1");
  notifyWalletChanged("sig", 1234);
  assert.equal(lastWalletChangeAt(), 1234);
  lastSeenBalances.set("W", "10:2:-1");
  assert.equal(balancesBeforeLastChange("W"), "10:1:-1");
  assert.equal(balancesBeforeLastChange("other"), null);
});
