// When the /approve page may offer "Approve with passkey". Pure, so it is tested without a browser.
//
// The program does not look at the proposing agent when the owner approves (the passkey
// authorizes the transfer itself), and it does not remember that a proposal was approved. So the
// page is the gate: on-chain facts, read through the RPC proxy, decide.
import type { PublicKey } from "@solana/web3.js";
import type { PaymentVerdict } from "./payment-proof.ts";

export type AgentStatus = "registered" | "revoked" | "expired" | "unknown";

/** The agent's standing on-chain: `null` is no policy account for this agent on this wallet. */
export function agentStatusOf(policy: { revoked: boolean; expiresAt: bigint } | null, nowSec: number): AgentStatus {
  if (!policy) return "unknown";
  return policy.revoked ? "revoked" : policy.expiresAt < BigInt(nowSec) ? "expired" : "registered";
}

/** State of the reference lookup. `none`: an older link without a reference; `na`: nothing to look up. */
export type RefState =
  | { kind: "na" }
  | { kind: "none" }
  | { kind: "checking" }
  | { kind: "error" }
  /** A charge its owner revoked (closed on-chain by a revoke). */
  | { kind: "cancelled" }
  /** An open on-chain charge whose amount or token is not what the link shows. */
  | { kind: "record-invalid" }
  /** A charge from before charges moved on-chain (store only): never payable, it must be created again. */
  | { kind: "old-charge" }
  /** An open on-chain charge matching the link: paid with pay_charge (PayCharge for a Niara wallet). */
  | { kind: "charge"; rentPayer: PublicKey }
  | ({ kind: "result" } & PaymentVerdict);

/** The first valid payment's signature, if the lookup found one. */
export function paidSignatureOf(ref: RefState): string | null {
  return ref.kind === "result" && ref.state === "paid" ? ref.signature : null;
}

/** True when successful transactions used the reference without paying it (shown, never counted as paid). */
export function referenceMisused(ref: RefState): boolean {
  return ref.kind === "result" && ref.state === "invalid";
}

export type ApproveBlock = "action-mismatch" | "decimals-mismatch" | "paid" | "agent-revoked" | "agent-expired" | "check-failed" | "loading" | null;

/**
 * `signed`: what the page decoded from the exact bytes the passkey will sign (approval-view.ts):
 * "ok", "action-mismatch" (the decoded action is not the proposal), "decimals-mismatch" (the signed
 * decimals are not the mint's on-chain decimals), or null while it is being read.
 */
export function approveBlock(p: { ref: RefState; agent: AgentStatus | null; decimalsReady: boolean; signed: "ok" | "action-mismatch" | "decimals-mismatch" | null }): ApproveBlock {
  if (p.signed === "action-mismatch") return "action-mismatch";
  if (p.signed === "decimals-mismatch") return "decimals-mismatch";
  if (p.ref.kind === "result" && p.ref.state === "paid") return "paid";
  if (p.agent === "revoked") return "agent-revoked";
  if (p.agent === "expired") return "agent-expired";
  if (p.ref.kind === "error") return "check-failed";
  if (p.ref.kind === "checking" || p.agent === null || !p.decimalsReady || p.signed === null) return "loading";
  return null;
}

export type ChargeBlock = "record-invalid" | "old-charge" | "paid" | "cancelled" | "check-failed" | "loading" | null;

/** Same rule for a charge (a Solana Pay link) opened to be paid: unverifiable or unsigned record off, paid off, failed lookup off, pending off. */
export function chargeBlock(ref: RefState): ChargeBlock {
  if (ref.kind === "record-invalid") return "record-invalid";
  if (ref.kind === "old-charge") return "old-charge";
  if (ref.kind === "result" && ref.state === "paid") return "paid";
  if (ref.kind === "cancelled") return "cancelled";
  if (ref.kind === "error") return "check-failed";
  if (ref.kind === "checking") return "loading";
  return null;
}
