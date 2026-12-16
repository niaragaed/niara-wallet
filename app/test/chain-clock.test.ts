// W7j: an expiry the program bounds from above (a charges session: at most 12 hours; a delegation:
// at most 30 days) is checked against the CHAIN's clock. On a cluster whose slots run slow the
// Clock sysvar trails real time (the local validator of the e2e loop trailed by up to 1,417 s), and
// a device's clock may be set fast: an expiry counted from the device then exceeds the bound and the
// program refuses it (InvalidSessionExpiry). The expiry counts from the earlier of the two clocks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { clockUnixTimestamp, expiryBaseSec } from "../src/lib/chain.ts";
import { CHARGE_SESSION_TTL_SEC } from "../src/lib/charges.ts";
import { SESSION_EXPIRY_MARGIN_SEC } from "../src/lib/charges-client.ts";
import { withinDelegation } from "../src/lib/charge-verify.ts";
import { allowanceExpiresAt } from "../src/lib/trading-allowance.ts";
import { MAX_DELEGATION_SEC } from "../src/lib/niara.ts";

/** A Clock sysvar account's data: slot, epoch_start_timestamp, epoch, leader_schedule_epoch, unix_timestamp. */
function clockData(slot: bigint, unixTimestamp: bigint): Uint8Array {
  const b = new Uint8Array(40);
  const v = new DataView(b.buffer);
  v.setBigUint64(0, slot, true);
  v.setBigInt64(8, unixTimestamp - 3_600n, true);
  v.setBigUint64(16, 0n, true);
  v.setBigUint64(24, 1n, true);
  v.setBigInt64(32, unixTimestamp, true);
  return b;
}

/** The program's check (actions.rs open_charge_session, delegation.rs): in the future and at most `max` away, by the chain's clock. */
const programAccepts = (expiresAt: number, chainNow: number, max: number) => expiresAt > chainNow && expiresAt <= chainNow + max;

test("the Clock sysvar's unix_timestamp is read at offset 32", () => {
  assert.equal(clockUnixTimestamp(clockData(4_420n, 1_797_375_017n)), 1_797_375_017);
  // A view into a larger buffer (web3.js hands back a Buffer slice).
  const big = new Uint8Array(48);
  big.set(clockData(7n, 1_700_000_000n), 8);
  assert.equal(clockUnixTimestamp(big.subarray(8)), 1_700_000_000);
  assert.throws(() => clockUnixTimestamp(new Uint8Array(39)), /not a Clock sysvar/);
});

test("a charges session counted from the earlier clock is accepted by the program and covers the device's own writes", () => {
  const device = 1_797_376_437;
  // The chain trailing (the e2e loop: 1,417 s), even with the program's check later, and the device trailing the chain.
  for (const skew of [-1_417, -601, -1, 0, 1, 601, 1_417, -6 * 3600, 6 * 3600]) {
    const chain = device + skew;
    const expiresAt = expiryBaseSec(chain, device) + CHARGE_SESSION_TTL_SEC - SESSION_EXPIRY_MARGIN_SEC;
    for (const landsAfter of [0, 5, 60]) assert.ok(programAccepts(expiresAt, chain + landsAfter, CHARGE_SESSION_TTL_SEC), `skew ${skew}, lands +${landsAfter}s`);
    // A write signed now by this device's session key is inside the session (charge-verify.ts).
    assert.ok(withinDelegation({ expiresAt }, device), `skew ${skew}: a write now is inside the session`);
  }
});

test("counting from this device alone is refused when the chain trails by more than the margin (the e2e loop failure)", () => {
  const device = 1_797_376_437;
  const chain = device - 1_417;
  const fromDevice = device + CHARGE_SESSION_TTL_SEC - SESSION_EXPIRY_MARGIN_SEC;
  assert.equal(programAccepts(fromDevice, chain, CHARGE_SESSION_TTL_SEC), false);
});

test("a trading allowance counted from the earlier clock stays inside the program's 30-day bound", () => {
  const device = 1_797_376_437;
  for (const skew of [-1_417, 0, 1_417, 86_400]) {
    const chain = device - skew;
    const expiresAt = Number(allowanceExpiresAt(expiryBaseSec(chain, device), 30));
    assert.ok(programAccepts(expiresAt, chain, MAX_DELEGATION_SEC), `chain ${-skew}s from the device`);
  }
});
