import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { hit } from "../src/lib/server/rate-limit.ts";
import { RPC_LIMIT_PER_MINUTE } from "../src/lib/rpc/allowlist.ts";

// No Upstash variables in the unit tests: the in-memory counter is used.
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.KV_REST_API_URL;

test("allows `max` hits per window and refuses the next one", async () => {
  const limit = { name: "t:basic", key: "1.1.1.1", max: 3, windowSec: 60 };
  for (let i = 0; i < 3; i++) assert.equal(await hit([limit]), null);
  assert.equal((await hit([limit]))?.name, "t:basic");
});

test("counts each key separately", async () => {
  const a = { name: "t:keys", key: "a", max: 1, windowSec: 60 };
  const b = { ...a, key: "b" };
  assert.equal(await hit([a]), null);
  assert.notEqual(await hit([a]), null);
  assert.equal(await hit([b]), null);
});

test("a new window starts a new count", async () => {
  const limit = { name: "t:window", key: "x", max: 1, windowSec: 60 };
  const now = mock.method(Date, "now", () => 1_000_000_000_000);
  try {
    assert.equal(await hit([limit]), null);
    assert.notEqual(await hit([limit]), null);
    now.mock.mockImplementation(() => 1_000_000_000_000 + 61_000);
    assert.equal(await hit([limit]), null);
  } finally {
    now.mock.restore();
  }
});

test("the /api/rpc limit is a per-minute, per-IP budget above one home load", () => {
  assert.ok(RPC_LIMIT_PER_MINUTE >= 60 && RPC_LIMIT_PER_MINUTE <= 1000);
});

// ---- phase 1, item 6: fail closed without the shared store

import { SharedStoreMissing, sharedStoreMissing, sharedStoreRequired } from "../src/lib/server/rate-limit.ts";
import { kv } from "../src/lib/server/kv.ts";
import { acquireLock, releaseLock } from "../src/lib/server/lock.ts";

const env = process.env as Record<string, string | undefined>;
async function withEnv(vars: Record<string, string | undefined>, fn: () => Promise<void> | void) {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, env[k]]));
  Object.assign(env, vars);
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete env[k];
  try {
    await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete env[k];
    else env[k] = v;
  }
}

test("production without Upstash refuses instead of falling back to memory", async () => {
  await withEnv({ NODE_ENV: "production", NIARA_ALLOW_LOCAL_VALIDATOR: undefined, SOLANA_RPC_URL: undefined }, async () => {
    assert.equal(sharedStoreRequired(), true);
    assert.equal(sharedStoreMissing(), true, "every rate-limited route answers 503");
    await assert.rejects(() => hit([{ name: "t:prod", key: "x", max: 5, windowSec: 60 }]), SharedStoreMissing);
    await assert.rejects(() => kv(["GET", "k"]), SharedStoreMissing, "the charge and short-link stores refuse too");
    await assert.rejects(() => acquireLock("relay", "w", 60), SharedStoreMissing, "the relayer's lock is never per instance");
  });
});

test("only development and the local-validator test setup may use memory", async () => {
  await withEnv({ NODE_ENV: "development", NIARA_ALLOW_LOCAL_VALIDATOR: undefined }, () => assert.equal(sharedStoreRequired(), false));
  await withEnv({ NODE_ENV: "production", NIARA_ALLOW_LOCAL_VALIDATOR: "1", SOLANA_RPC_URL: "http://127.0.0.1:8899" }, () => assert.equal(sharedStoreRequired(), false));
  // The flag alone is not enough: it must point at a local RPC.
  await withEnv({ NODE_ENV: "production", NIARA_ALLOW_LOCAL_VALIDATOR: "1", SOLANA_RPC_URL: "https://api.devnet.solana.com" }, () => assert.equal(sharedStoreRequired(), true));
  // With Upstash configured, production is fine.
  await withEnv({ NODE_ENV: "production", NIARA_ALLOW_LOCAL_VALIDATOR: undefined, UPSTASH_REDIS_REST_URL: "https://example.upstash.io", UPSTASH_REDIS_REST_TOKEN: "t" }, () => assert.equal(sharedStoreMissing(), false));
});

test("the relayer's per-wallet lock: one holder at a time, released only by its holder", async () => {
  const a = await acquireLock("relay", "wallet-1", 60);
  assert.ok(a);
  assert.equal(await acquireLock("relay", "wallet-1", 60), null, "a second request for the same wallet waits");
  assert.ok(await acquireLock("relay", "wallet-2", 60), "another wallet is not blocked");
  await releaseLock("relay", "wallet-1", "not-the-holder");
  assert.equal(await acquireLock("relay", "wallet-1", 60), null, "a stranger cannot release it");
  await releaseLock("relay", "wallet-1", a!);
  assert.ok(await acquireLock("relay", "wallet-1", 60), "free again after its holder released it");
});

test("with Upstash, the lock is SET NX EX with a short TTL and a compare-and-delete release", async () => {
  const sent: unknown[][] = [];
  const store = new Map<string, string>();
  const fake = mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const cmd = JSON.parse(String(init.body)) as string[];
    sent.push(cmd);
    let result: unknown = null;
    if (cmd[0] === "SET") result = store.has(cmd[1]!) ? null : (store.set(cmd[1]!, cmd[2]!), "OK");
    if (cmd[0] === "EVAL") result = store.get(cmd[3]!) === cmd[4] ? (store.delete(cmd[3]!), 1) : 0;
    return new Response(JSON.stringify({ result }), { status: 200 });
  });
  try {
    await withEnv({ UPSTASH_REDIS_REST_URL: "https://example.upstash.io", UPSTASH_REDIS_REST_TOKEN: "t" }, async () => {
      const token = await acquireLock("relay", "w", 60);
      assert.ok(token);
      assert.deepEqual(sent[0], ["SET", "niara-wallet:lock:relay:w", token, "NX", "EX", "60"]);
      assert.equal(await acquireLock("relay", "w", 60), null, "held across instances");
      await releaseLock("relay", "w", token!);
      assert.equal(sent[2]![0], "EVAL");
      assert.equal(store.size, 0);
    });
  } finally {
    fake.mock.restore();
  }
});
