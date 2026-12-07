import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import { CONFIG_ADMIN, DEVNET_GENESIS_HASH, parseKeypair, sendFailures, type SendObservation } from "../../scripts/t1-send-guards.ts";

const admin = new PublicKey(CONFIG_ADMIN);
const ok = (over: Partial<SendObservation> = {}): SendObservation => ({
  genesis: DEVNET_GENESIS_HASH,
  binaryLive: true,
  signer: admin,
  configAdmin: admin,
  simulated: true,
  simulationErr: null,
  ...over,
});

test("send guards: all four conditions true means no failures", () => {
  assert.deepEqual(sendFailures(ok()), []);
});

test("send guards: each condition alone blocks signing", () => {
  const other = Keypair.generate().publicKey;
  assert.equal(sendFailures(ok({ genesis: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d" })).length, 1);
  assert.equal(sendFailures(ok({ binaryLive: false })).length, 1);
  assert.ok(sendFailures(ok({ signer: other })).some((f) => f.includes("not the config admin")));
  assert.ok(sendFailures(ok({ configAdmin: other, signer: other })).some((f) => f.includes("not the expected")));
  assert.equal(sendFailures(ok({ simulationErr: { InstructionError: [0, "Custom"] } })).length, 1);
  assert.equal(sendFailures(ok({ simulated: false, simulationErr: undefined })).length, 1);
  // err undefined (no result) is not "null": it must block too.
  assert.equal(sendFailures(ok({ simulationErr: undefined })).length, 1);
});

test("parseKeypair: accepts a real keypair, errors never quote the file", () => {
  const kp = Keypair.generate();
  assert.ok(parseKeypair(JSON.stringify(Array.from(kp.secretKey))).publicKey.equals(kp.publicKey));
  const secretish = JSON.stringify(Array.from(kp.secretKey)).slice(0, 40);
  for (const bad of [secretish, "[1,2,3]", JSON.stringify(Array.from(kp.secretKey).map(() => 7)), "{}"]) {
    try {
      parseKeypair(bad);
      assert.fail("should have thrown");
    } catch (e) {
      const msg = (e as Error).message;
      assert.ok(!msg.includes(String(kp.secretKey[0]) + ","), msg);
      assert.ok(msg.startsWith("the --admin file"), msg);
    }
  }
});
