// Pre-check of an agent payment against the agent's on-chain policy, in the same order and with the same
// rules as programs/niara_wallet/src/instructions/agent_transfer.rs. The program stays the authority:
// this only decides, before spending a fee, whether to send or to ask the owner.
import type { PublicKey } from "@solana/web3.js";
import type { AgentPolicyAccount } from "../../app/src/lib/accounts.ts";

const SECONDS_PER_DAY = 86_400n;

/** Cannot be fixed by approving one payment: the agent has no usable policy. */
export type RefusalReason = "no-policy" | "revoked" | "expired" | "zero-amount";
/** The owner can approve this one payment with their passkey. */
export type ApprovalReason = "recipient-not-allowed" | "mint-not-allowed" | "over-per-payment" | "over-daily-cap";

export type PolicyDecision =
  | { verdict: "allowed"; remainingTodayAfter: bigint }
  | { verdict: "refused"; reason: RefusalReason; message: string }
  | { verdict: "needs-approval"; reasons: ApprovalReason[]; message: string };

export function checkAgentPayment(p: {
  policy: AgentPolicyAccount | null;
  nowSec: number;
  mint: PublicKey;
  recipient: PublicKey;
  /** Base units of `mint`. */
  amount: bigint;
  /** For messages only: formats base units of `mint`. */
  format?: (amount: bigint) => string;
}): PolicyDecision {
  const fmt = p.format ?? ((a: bigint) => a.toString());
  const { policy } = p;
  if (!policy) {
    return { verdict: "refused", reason: "no-policy", message: "This agent key is not registered on the wallet. The owner must add it in the app (Agents)." };
  }
  if (p.amount <= 0n) return { verdict: "refused", reason: "zero-amount", message: "The amount must be greater than zero." };
  if (policy.revoked) {
    return { verdict: "refused", reason: "revoked", message: "The owner revoked this agent. It cannot pay; do not retry." };
  }
  const now = BigInt(p.nowSec);
  if (now > policy.expiresAt) {
    return { verdict: "refused", reason: "expired", message: "This agent's authorization has expired. The owner must renew it in the app (Agents)." };
  }

  const reasons: ApprovalReason[] = [];
  const notes: string[] = [];
  if (policy.recipients.length > 0 && !policy.recipients.some((r) => r.equals(p.recipient))) {
    reasons.push("recipient-not-allowed");
    notes.push("the recipient is not on this agent's allowed list");
  }
  const index = policy.mints.findIndex((m) => m.mint.equals(p.mint));
  const allowance = index >= 0 ? policy.mints[index]! : null;
  let remainingTodayAfter = 0n;
  if (!allowance) {
    reasons.push("mint-not-allowed");
    notes.push("this agent may not spend this token");
  } else {
    if (p.amount > allowance.maxPerPayment) {
      reasons.push("over-per-payment");
      notes.push(`${fmt(p.amount)} is over the per-payment maximum of ${fmt(allowance.maxPerPayment)}`);
    }
    // The counter belongs to a UTC day; a new day starts from zero (the program resets it on the first payment).
    const spent = policy.dayIndex === BigInt(p.nowSec) / SECONDS_PER_DAY ? allowance.spentToday : 0n;
    if (spent + p.amount > allowance.dailyCap) {
      reasons.push("over-daily-cap");
      notes.push(`${fmt(spent)} already spent today plus ${fmt(p.amount)} is over the daily cap of ${fmt(allowance.dailyCap)}`);
    }
    remainingTodayAfter = allowance.dailyCap > spent + p.amount ? allowance.dailyCap - spent - p.amount : 0n;
  }
  if (reasons.length > 0) return { verdict: "needs-approval", reasons, message: `Not allowed by this agent's limits: ${notes.join("; ")}.` };
  return { verdict: "allowed", remainingTodayAfter };
}
