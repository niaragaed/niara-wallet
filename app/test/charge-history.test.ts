// W6f task B: Charges follows each charge: created, paid (settled) or cancelled, from the chain's own
// events; an agent's creation or cancellation is said so (the screen wears the Nia-Orb on it). None of
// these are Statement rows: the Statement is money only, and a paid charge is the money coming in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import { DISC } from "../src/lib/accounts.ts";
import { describeTransaction } from "../src/lib/activity.ts";
import { isActivityRow } from "../src/lib/activity-view.ts";
import { CHARGE_BY_AGENT, chargeHistory, stepsOfState, type ChargeSource, type ChargeState } from "../src/lib/charge-chain.ts";
import { PROGRAM_ID, chargePda } from "../src/lib/niara.ts";
import { en } from "../src/lib/i18n/en.ts";
import { pt } from "../src/lib/i18n/pt.ts";
import { fakeTx } from "./fake-tx.ts";

const k = () => Keypair.generate().publicKey;
const u64 = (n: bigint) => new Uint8Array(new BigUint64Array([n]).buffer);
const cat = (...p: Uint8Array[]) => Uint8Array.from(p.flatMap((x) => [...x]));
const wallet = k();
const reference = k();
const mint = k();
const charge = chargePda(wallet, reference);
const head = (amount = 2_500_000n) => cat(charge.toBytes(), wallet.toBytes(), reference.toBytes(), mint.toBytes(), u64(amount), new Uint8Array(32));

const created = (kind: number, by: PublicKey, at: bigint) => cat(DISC.chargeCreated, head(), Uint8Array.of(kind), by.toBytes(), u64(at));
const revoked = (kind: number, by: PublicKey, at: bigint) => cat(DISC.chargeRevoked, head(), Uint8Array.of(kind), by.toBytes(), u64(at));
const paid = (path: number, payer: PublicKey, at: bigint) => cat(DISC.chargePaid, head(), payer.toBytes(), k().toBytes(), k().toBytes(), Uint8Array.of(path), u64(1_800_000_000n), u64(at));

function tx(ev: Uint8Array) {
  const t = fakeTx({ keys: [k(), wallet] });
  const id = PROGRAM_ID.toBase58();
  t.meta!.logMessages = [`Program ${id} invoke [1]`, `Program data: ${Buffer.from(ev).toString("base64")}`, `Program ${id} success`];
  return t;
}

/** A chain whose reference lists these transactions, newest first. */
function chain(txs: { signature: string; ev: Uint8Array }[]): ChargeSource {
  return {
    getAccountInfo: async () => null,
    getSignaturesForAddress: async () => txs.map((t) => ({ signature: t.signature, err: null })),
    getTransaction: async (sig: string) => tx(txs.find((t) => t.signature === sig)!.ev),
  };
}

test("an agent created it and the owner cancelled it: two steps, oldest first, the agent one marked", async () => {
  const agent = k();
  const steps = await chargeHistory(chain([{ signature: "r", ev: revoked(0, k(), 1_800_000_200n) }, { signature: "c", ev: created(CHARGE_BY_AGENT, agent, 1_800_000_100n) }]), wallet, reference);
  assert.deepEqual(steps.map((s) => [s.step, s.byAgent, s.at]), [["created", true, 1_800_000_100], ["cancelled", false, 1_800_000_200]]);
  assert.ok(steps[0]!.step === "created" && steps[0]!.by.equals(agent));
});

test("created by the owner, paid: created and paid, no agent", async () => {
  const steps = await chargeHistory(chain([{ signature: "p", ev: paid(0, k(), 1_800_000_300n) }, { signature: "c", ev: created(0, k(), 1_800_000_100n) }]), wallet, reference);
  assert.deepEqual(steps.map((s) => [s.step, s.byAgent]), [["created", false], ["paid", false]]);
});

test("an agent cancelled it; a charges session's creation is not an agent's", async () => {
  const steps = await chargeHistory(chain([{ signature: "r", ev: revoked(CHARGE_BY_AGENT, k(), 1_800_000_200n) }, { signature: "c", ev: created(2, k(), 1_800_000_100n) }]), wallet, reference);
  assert.deepEqual(steps.map((s) => [s.step, s.byAgent]), [["created", false], ["cancelled", true]]);
});

test("events of another charge in the same transaction list are ignored; a failed transaction is skipped", async () => {
  const other = cat(DISC.chargePaid, cat(k().toBytes(), wallet.toBytes(), k().toBytes(), mint.toBytes(), u64(1n), new Uint8Array(32)), k().toBytes(), k().toBytes(), k().toBytes(), Uint8Array.of(0), u64(1n), u64(2n));
  const failing = { ...chain([{ signature: "f", ev: paid(0, k(), 1_800_000_300n) }]), getSignaturesForAddress: async () => [{ signature: "f", err: { InstructionError: [0, "Custom"] } }, { signature: "o", err: null }] };
  const steps = await chargeHistory({ ...failing, getTransaction: async () => tx(other) }, wallet, reference);
  assert.deepEqual(steps, []);
});

test("an open charge's step comes from its account; a closed one's from its closing event", () => {
  const base = { wallet, reference, mint, amount: 1n, labelHash: new Uint8Array(32) };
  const open: ChargeState = { state: "open", ...base, createdAt: 5, creatorKind: CHARGE_BY_AGENT, creator: k(), rentPayer: k() };
  assert.deepEqual(stepsOfState(open).map((s) => [s.step, s.byAgent, s.at]), [["created", true, 5]]);
  const closed: ChargeState = { state: "revoked", ...base, signature: "x", at: 9, byKind: 0, by: k() };
  assert.deepEqual(stepsOfState(closed).map((s) => [s.step, s.byAgent]), [["cancelled", false]]);
  assert.deepEqual(stepsOfState({ state: "none", wallet, reference }), []);
});

test("charge creation and cancellation are not Statement rows; a charge paid is money in", () => {
  const rows = (ev: Uint8Array, as: PublicKey) => describeTransaction(tx(ev), "s", as, []);
  for (const ev of [created(CHARGE_BY_AGENT, k(), 1n), revoked(CHARGE_BY_AGENT, k(), 1n), created(0, k(), 1n)]) assert.deepEqual(rows(ev, wallet), []);
  const payee = rows(paid(2, k(), 1n), wallet);
  assert.equal(payee.length, 1);
  assert.ok(payee[0]!.type === "received" && isActivityRow(payee[0]!) && payee[0]!.viaAgent === true);
});

test("the steps have their words in both languages", () => {
  for (const d of [en, pt]) for (const key of ["created", "createdByAgent", "paid", "cancelled", "cancelledByAgent"] as const) assert.ok(d.charges.steps[key].length > 3, key);
  assert.equal(pt.charges.status.revoked, "Cancelada");
  assert.equal(en.charges.status.revoked, "Cancelled");
  assert.notEqual(en.charges.steps.createdByAgent, pt.charges.steps.createdByAgent);
});
