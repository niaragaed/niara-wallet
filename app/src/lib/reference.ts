// "Was this already paid?", decided on-chain by a payment reference.
//
// A Solana Pay charge, and every agent approval, carries a reference: a public key that is a
// read-only account of the transaction that settles it. getSignaturesForAddress(reference)
// therefore lists the payments. Any successful transaction means paid: the same rule as
// /api/pay (server/pay-transaction.ts, assertChargeUnpaid). A failed attempt does not count.
//
// Fails closed: if the RPC cannot answer, checkReference throws and callers must not allow
// the payment.
import type { PublicKey } from "@solana/web3.js";

/** Newest signatures looked at (a later failed attempt must not hide an earlier payment). */
export const REFERENCE_LOOKUP_LIMIT = 20;

export type ReferenceStatus = { state: "unpaid" } | { state: "paid"; signature: string };

/** The part of web3.js `Connection` this check needs (so tests can pass a fake). */
export interface SignatureSource {
  getSignaturesForAddress(
    address: PublicKey,
    options: { limit: number },
    commitment: "confirmed",
  ): Promise<readonly { signature: string; err: unknown }[]>;
}

/** Throws when the RPC fails. The returned signature is the oldest successful one among the newest 20. */
export async function checkReference(source: SignatureSource, reference: PublicKey): Promise<ReferenceStatus> {
  const sigs = await source.getSignaturesForAddress(reference, { limit: REFERENCE_LOOKUP_LIMIT }, "confirmed");
  // Newest first: the last successful entry is the first payment.
  const ok = sigs.filter((s) => s.err === null || s.err === undefined);
  const first = ok[ok.length - 1];
  return first ? { state: "paid", signature: first.signature } : { state: "unpaid" };
}
