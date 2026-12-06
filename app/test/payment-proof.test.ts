import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import { REFERENCE_LOOKUP_LIMIT, expectedForTransfer, validPayment, verifyPayment, type ExpectedPayment } from "../src/lib/payment-proof.ts";
import { associatedTokenAddress } from "../src/lib/spl.ts";
import { fakeSource, fakeTx } from "./fake-tx.ts";
import { agentStatusOf, approveBlock, chargeBlock, paidSignatureOf, referenceMisused, type RefState } from "../src/lib/approval-gate.ts";
import { PAID_MARKER_TTL_SEC, getPaid, markPaid } from "../src/lib/server/short-store.ts";

// No Upstash variables in the unit tests: the in-memory store is used.
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.KV_REST_API_URL;

const T22 = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const MINT = Keypair.generate().publicKey;
const ref = Keypair.generate().publicKey;
const wallet = Keypair.generate().publicKey;
const payer = Keypair.generate().publicKey;
const ata = associatedTokenAddress(wallet, MINT, T22);
const token: ExpectedPayment = { reference: ref, recipient: wallet, asset: { kind: "token", mint: MINT, tokenProgram: T22 }, amount: 5_000_000n };
const SPL = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const pays = (amount: bigint, o: { to?: PublicKey; mint?: PublicKey; withRef?: boolean; err?: unknown; programId?: PublicKey } = {}) => {
  const to = o.to ?? ata;
  return fakeTx({
    keys: [payer, to, ...(o.withRef === false ? [] : [ref])],
    err: o.err,
    tokens: [
      { index: 0, mint: o.mint ?? MINT, owner: payer, pre: 9_000_000n, post: 9_000_000n - amount, programId: o.programId },
      { index: 1, mint: o.mint ?? MINT, owner: wallet, pre: 1n, post: 1n + amount, programId: o.programId },
    ],
  });
};

test("a transaction that only lists the reference is NOT paid: reference used, payment not valid", async () => {
  const spam = fakeTx({ keys: [payer, ref], lamports: { pre: [10_000, 0], post: [5_000, 0] } });
  const src = fakeSource([{ signature: "spam", tx: spam }]);
  assert.deepEqual(await verifyPayment(src, token), { state: "invalid", invalid: ["spam"] });
  assert.deepEqual(src.calls, [{ address: ref.toBase58(), options: { limit: REFERENCE_LOOKUP_LIMIT }, commitment: "confirmed" }]);
  assert.equal(REFERENCE_LOOKUP_LIMIT, 20);
});

test("exactly the amount of the mint to the recipient's token account, with the reference: paid", async () => {
  const v = await verifyPayment(fakeSource([{ signature: "ok", tx: pays(5_000_000n) }]), token);
  assert.equal(v.state, "paid");
  assert.ok(v.state === "paid" && v.signature === "ok" && v.payments.length === 1 && v.payments[0]!.amount === 5_000_000n && v.payments[0]!.from!.equals(payer));
});

test("anything else is not a payment", () => {
  assert.equal(validPayment(pays(4_999_999n), token), null, "less");
  assert.equal(validPayment(pays(5_000_001n), token), null, "more");
  assert.equal(validPayment(pays(5_000_000n, { mint: Keypair.generate().publicKey }), token), null, "another mint");
  assert.equal(validPayment(pays(5_000_000n, { to: Keypair.generate().publicKey }), token), null, "another account");
  assert.equal(validPayment(pays(5_000_000n, { withRef: false }), token), null, "without the reference");
  assert.equal(validPayment(pays(5_000_000n, { err: { InstructionError: [0, "x"] } }), token), null, "failed");
  // A link that fixes no amount: any positive credit to the right account counts.
  assert.ok(validPayment(pays(1n), { ...token, amount: null }));
});

test("the wrong mint is refused, whatever else is right", () => {
  // Another allowlisted-looking mint, the same amount, to the account derived for that other mint.
  const other = Keypair.generate().publicKey;
  assert.equal(validPayment(pays(5_000_000n, { mint: other, to: associatedTokenAddress(wallet, other, T22) }), token), null);
  // The right mint's account credited, but the balance is of another mint.
  assert.equal(validPayment(pays(5_000_000n, { mint: other }), token), null);
});

test("the wrong token program is refused: the credited balance must be of the mint's program", () => {
  // The RPC names the token program of each balance: SPL Token where the mint is Token-2022.
  assert.equal(validPayment(pays(5_000_000n, { programId: SPL }), token), null, "SPL balance, Token-2022 expected");
  assert.ok(validPayment(pays(5_000_000n, { programId: T22 }), token), "the mint's program");
  // A classic SPL mint: the account is derived with SPL Token, and a Token-2022 balance there is refused.
  const classic: ExpectedPayment = { ...token, asset: { kind: "token", mint: MINT, tokenProgram: SPL } };
  const splAta = associatedTokenAddress(wallet, MINT, SPL);
  assert.ok(validPayment(pays(5_000_000n, { to: splAta, programId: SPL }), classic), "classic SPL payment");
  assert.equal(validPayment(pays(5_000_000n, { to: splAta, programId: T22 }), classic), null, "Token-2022 balance, SPL expected");
  // The Token-2022 account of the recipient does not count for a classic SPL payment.
  assert.equal(validPayment(pays(5_000_000n, { to: ata, programId: SPL }), classic), null, "the other program's account");
});

test("SOL: the recipient's lamports must rise by exactly the amount", () => {
  const sol: ExpectedPayment = { reference: ref, recipient: wallet, asset: { kind: "sol" }, amount: 1_000n };
  const tx = (credit: number) => fakeTx({ keys: [payer, wallet, ref], lamports: { pre: [100_000, 50, 0], post: [100_000 - credit - 5_000, 50 + credit, 0] } });
  assert.equal(validPayment(tx(1_000), sol)?.amount, 1_000n);
  assert.ok(validPayment(tx(1_000), sol)?.from?.equals(payer));
  assert.equal(validPayment(tx(999), sol), null);
});

test("two valid payments: paid, both reported oldest first; spam alongside stays listed as invalid", async () => {
  const v = await verifyPayment(fakeSource([{ signature: "second", tx: pays(5_000_000n) }, { signature: "spam", tx: pays(1n) }, { signature: "first", tx: pays(5_000_000n) }]), token);
  assert.ok(v.state === "paid");
  assert.deepEqual(v.payments.map((p) => p.signature), ["first", "second"]);
  assert.deepEqual(v.invalid, ["spam"]);
  assert.equal(v.signature, "first");
});

test("a failed attempt does not count, and does not hide an earlier payment", async () => {
  assert.deepEqual(await verifyPayment(fakeSource([{ signature: "f1", err: { InstructionError: [0, "x"] } }]), token), { state: "unpaid" });
  const v = await verifyPayment(fakeSource([{ signature: "fail", err: { InstructionError: [0, "x"] } }, { signature: "ok", tx: pays(5_000_000n) }]), token);
  assert.equal(v.state, "paid");
});

test("an RPC failure, or a listed transaction that cannot be read yet, throws (callers fail closed)", async () => {
  const broken = {
    async getSignaturesForAddress(): Promise<never> {
      throw new Error("RPC busy");
    },
    async getTransaction() {
      return null;
    },
  };
  await assert.rejects(() => verifyPayment(broken, token), /RPC busy/);
  await assert.rejects(() => verifyPayment(fakeSource([{ signature: "x", tx: null }]), token), /not available yet/);
});

test("expectedForTransfer: a transfer action with a reference", () => {
  const recipient = Keypair.generate().publicKey;
  assert.equal(expectedForTransfer({ kind: "transferSol", recipient, lamports: 5n, reference: null }, null), null);
  assert.deepEqual(expectedForTransfer({ kind: "transferSol", recipient, lamports: 5n, reference: ref }, null), { reference: ref, recipient, asset: { kind: "sol" }, amount: 5n });
  const e = expectedForTransfer({ kind: "transferToken", mint: MINT, recipient, amount: 7n, reference: ref }, T22)!;
  assert.ok(e.asset.kind === "token" && e.asset.mint.equals(MINT) && e.asset.tokenProgram.equals(T22) && e.amount === 7n);
  assert.throws(() => expectedForTransfer({ kind: "transferToken", mint: MINT, recipient, amount: 7n, reference: ref }, null));
});

const unpaid: RefState = { kind: "result", state: "unpaid" };
const paid: RefState = { kind: "result", state: "paid", signature: "sig", payments: [], invalid: [] };
const misused: RefState = { kind: "result", state: "invalid", invalid: ["spam"] };

test("a misused reference is shown but never blocks as paid", () => {
  assert.equal(approveBlock({ ref: misused, agent: "registered", decimalsReady: true, signed: "ok" }), null);
  assert.equal(chargeBlock(misused), null);
  assert.equal(referenceMisused(misused), true);
  assert.equal(paidSignatureOf(misused), null);
  assert.equal(paidSignatureOf(paid), "sig");
});

test("Approve is offered only for an unpaid request of a live agent", () => {
  assert.equal(approveBlock({ ref: unpaid, agent: "registered", decimalsReady: true, signed: "ok" }), null);
  assert.equal(approveBlock({ ref: { kind: "none" }, agent: "registered", decimalsReady: true, signed: "ok" }), null, "old links without a reference keep working");
  assert.equal(approveBlock({ ref: { kind: "na" }, agent: "registered", decimalsReady: true, signed: "ok" }), null);
  // An unregistered agent is warned about, not blocked (the warning stays on the page).
  assert.equal(approveBlock({ ref: unpaid, agent: "unknown", decimalsReady: true, signed: "ok" }), null);
});

test("Approve is off when already paid, whatever else is true", () => {
  assert.equal(approveBlock({ ref: paid, agent: "registered", decimalsReady: true, signed: "ok" }), "paid");
  assert.equal(approveBlock({ ref: paid, agent: "revoked", decimalsReady: true, signed: "ok" }), "paid");
});

test("Approve is off for a revoked or expired agent", () => {
  assert.equal(approveBlock({ ref: unpaid, agent: "revoked", decimalsReady: true, signed: "ok" }), "agent-revoked");
  assert.equal(approveBlock({ ref: unpaid, agent: "expired", decimalsReady: true, signed: "ok" }), "agent-expired");
  assert.equal(approveBlock({ ref: { kind: "none" }, agent: "revoked", decimalsReady: true, signed: "ok" }), "agent-revoked");
});

test("Approve fails closed while the lookup is pending or has failed", () => {
  assert.equal(approveBlock({ ref: { kind: "error" }, agent: "registered", decimalsReady: true, signed: "ok" }), "check-failed");
  assert.equal(approveBlock({ ref: { kind: "checking" }, agent: "registered", decimalsReady: true, signed: "ok" }), "loading");
  assert.equal(approveBlock({ ref: unpaid, agent: null, decimalsReady: true, signed: "ok" }), "loading");
  assert.equal(approveBlock({ ref: unpaid, agent: "registered", decimalsReady: false, signed: "ok" }), "loading");
});

test("paid markers: remembered after markPaid, unknown references read as null", async () => {
  const r = Keypair.generate().publicKey.toBase58();
  const sig = "5".repeat(88);
  assert.equal(await getPaid(r), null);
  await markPaid(r, sig);
  assert.equal(await getPaid(r), sig);
  assert.equal(await getPaid(Keypair.generate().publicKey.toBase58()), null);
  assert.equal(PAID_MARKER_TTL_SEC, 86_400);
});

test("a charge opened to be paid follows the same rule", () => {
  assert.equal(chargeBlock({ kind: "na" }), null, "a link without a reference cannot be checked and stays payable");
  assert.equal(chargeBlock(unpaid), null);
  assert.equal(chargeBlock(paid), "paid");
  assert.equal(chargeBlock({ kind: "error" }), "check-failed");
  assert.equal(chargeBlock({ kind: "checking" }), "loading");
  assert.equal(chargeBlock({ kind: "cancelled" }), "cancelled", "a charge its owner revoked");
});

test("agent standing from the on-chain policy", () => {
  assert.equal(agentStatusOf(null, 100), "unknown");
  assert.equal(agentStatusOf({ revoked: false, expiresAt: 200n }, 100), "registered");
  assert.equal(agentStatusOf({ revoked: false, expiresAt: 100n }, 100), "registered", "the program allows the second it expires");
  assert.equal(agentStatusOf({ revoked: false, expiresAt: 99n }, 100), "expired");
  assert.equal(agentStatusOf({ revoked: true, expiresAt: 200n }, 100), "revoked");
});
