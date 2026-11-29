import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { REFERENCE_LOOKUP_LIMIT, checkReference, type SignatureSource } from "../src/lib/reference.ts";
import { agentStatusOf, approveBlock, chargeBlock, type RefState } from "../src/lib/approval-gate.ts";
import { PAID_MARKER_TTL_SEC, getPaid, markPaid } from "../src/lib/server/short-store.ts";

// No Upstash variables in the unit tests: the in-memory store is used.
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.KV_REST_API_URL;

const ref = Keypair.generate().publicKey;
const source = (sigs: { signature: string; err: unknown }[]): SignatureSource & { calls: unknown[] } => {
  const calls: unknown[] = [];
  return {
    calls,
    async getSignaturesForAddress(address, options, commitment) {
      calls.push({ address: address.toBase58(), options, commitment });
      return sigs;
    },
  };
};

test("no transaction carries the reference: unpaid", async () => {
  const s = source([]);
  assert.deepEqual(await checkReference(s, ref), { state: "unpaid" });
  assert.deepEqual(s.calls, [{ address: ref.toBase58(), options: { limit: REFERENCE_LOOKUP_LIMIT }, commitment: "confirmed" }]);
  assert.equal(REFERENCE_LOOKUP_LIMIT, 20);
});

test("any successful transaction means paid, and the first payment is reported", async () => {
  // Newest first, as the RPC returns them.
  const paid = await checkReference(source([{ signature: "new", err: null }, { signature: "old", err: null }]), ref);
  assert.deepEqual(paid, { state: "paid", signature: "old" });
});

test("a failed attempt does not count, and does not hide an earlier payment", async () => {
  assert.deepEqual(await checkReference(source([{ signature: "f1", err: { InstructionError: [0, "x"] } }]), ref), { state: "unpaid" });
  assert.deepEqual(
    await checkReference(source([{ signature: "fail", err: { InstructionError: [0, "x"] } }, { signature: "ok", err: null }]), ref),
    { state: "paid", signature: "ok" },
  );
});

test("an RPC failure throws (callers fail closed)", async () => {
  const broken: SignatureSource = {
    async getSignaturesForAddress() {
      throw new Error("RPC busy");
    },
  };
  await assert.rejects(() => checkReference(broken, ref), /RPC busy/);
});

const unpaid: RefState = { kind: "result", state: "unpaid" };
const paid: RefState = { kind: "result", state: "paid", signature: "sig" };

test("Approve is offered only for an unpaid request of a live agent", () => {
  assert.equal(approveBlock({ ref: unpaid, agent: "registered", decimalsReady: true }), null);
  assert.equal(approveBlock({ ref: { kind: "none" }, agent: "registered", decimalsReady: true }), null, "old links without a reference keep working");
  assert.equal(approveBlock({ ref: { kind: "na" }, agent: "registered", decimalsReady: true }), null);
  // An unregistered agent is warned about, not blocked (the warning stays on the page).
  assert.equal(approveBlock({ ref: unpaid, agent: "unknown", decimalsReady: true }), null);
});

test("Approve is off when already paid, whatever else is true", () => {
  assert.equal(approveBlock({ ref: paid, agent: "registered", decimalsReady: true }), "paid");
  assert.equal(approveBlock({ ref: paid, agent: "revoked", decimalsReady: true }), "paid");
});

test("Approve is off for a revoked or expired agent", () => {
  assert.equal(approveBlock({ ref: unpaid, agent: "revoked", decimalsReady: true }), "agent-revoked");
  assert.equal(approveBlock({ ref: unpaid, agent: "expired", decimalsReady: true }), "agent-expired");
  assert.equal(approveBlock({ ref: { kind: "none" }, agent: "revoked", decimalsReady: true }), "agent-revoked");
});

test("Approve fails closed while the lookup is pending or has failed", () => {
  assert.equal(approveBlock({ ref: { kind: "error" }, agent: "registered", decimalsReady: true }), "check-failed");
  assert.equal(approveBlock({ ref: { kind: "checking" }, agent: "registered", decimalsReady: true }), "loading");
  assert.equal(approveBlock({ ref: unpaid, agent: null, decimalsReady: true }), "loading");
  assert.equal(approveBlock({ ref: unpaid, agent: "registered", decimalsReady: false }), "loading");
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
});

test("agent standing from the on-chain policy", () => {
  assert.equal(agentStatusOf(null, 100), "unknown");
  assert.equal(agentStatusOf({ revoked: false, expiresAt: 200n }, 100), "registered");
  assert.equal(agentStatusOf({ revoked: false, expiresAt: 100n }, 100), "registered", "the program allows the second it expires");
  assert.equal(agentStatusOf({ revoked: false, expiresAt: 99n }, 100), "expired");
  assert.equal(agentStatusOf({ revoked: true, expiresAt: 200n }, 100), "revoked");
});
