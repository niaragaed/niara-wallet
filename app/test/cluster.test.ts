import { test } from "node:test";
import assert from "node:assert/strict";
import { NOT_DEVNET_MESSAGE, NotDevnetError, createDevnetCheck } from "../src/lib/server/cluster.ts";
import { DEVNET_GENESIS_HASH } from "../src/lib/config.ts";

const MAINNET = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";

function setup(hash: () => Promise<string>, localAllowed = false) {
  const logs: string[] = [];
  let calls = 0;
  const check = createDevnetCheck({
    getGenesisHash: () => {
      calls++;
      return hash();
    },
    expected: DEVNET_GENESIS_HASH,
    localAllowed: () => localAllowed,
    log: (m) => logs.push(m),
  });
  return { check, logs, calls: () => calls };
}

test("devnet genesis hash is the real one", () => {
  assert.equal(DEVNET_GENESIS_HASH, "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG");
});

test("devnet: passes, and the hash is asked for only once", async () => {
  const { check, logs, calls } = setup(async () => DEVNET_GENESIS_HASH);
  await check.ensure();
  await check.ensure();
  assert.equal(calls(), 1);
  assert.deepEqual(logs, []);
});

test("another cluster: refused with 503 text, logged without any URL, and remembered", async () => {
  const { check, logs, calls } = setup(async () => MAINNET);
  for (let i = 0; i < 3; i++) {
    await assert.rejects(check.ensure(), (e: unknown) => e instanceof NotDevnetError && e.message === NOT_DEVNET_MESSAGE);
  }
  assert.equal(NOT_DEVNET_MESSAGE, "RPC is not Solana devnet");
  assert.equal(calls(), 1);
  assert.equal(logs.length, 3);
  assert.match(logs[0]!, new RegExp(MAINNET));
  assert.doesNotMatch(logs.join(" "), /https?:|:\/\//);
});

test("a failed genesis call is not remembered: the next call asks again", async () => {
  let n = 0;
  const { check, calls } = setup(async () => {
    if (++n === 1) throw new Error("network");
    return DEVNET_GENESIS_HASH;
  });
  await assert.rejects(check.ensure(), /network/);
  await check.ensure();
  assert.equal(calls(), 2);
});

test("the local validator exception passes another genesis hash", async () => {
  const { check } = setup(async () => "LocalGenesis1111111111111111111111111111111", true);
  await check.ensure();
});
