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
