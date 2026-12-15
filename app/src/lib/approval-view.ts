// What the /approve page shows is built from the exact bytes the passkey will sign, not from the
// agent's JSON. Pure (no RPC), so it is tested without a browser.
//
// The owner's passkey signs the execute payload hash (client/src/program.ts, executePayloadHash):
//   sha256("niara-wallet:execute:v2" | chain tag | program id | wallet | borsh(action) | nonce | expiresAt)
// or, when the proposing agent is recorded as the origin (`execute_proposal`, W7j):
//   sha256("niara-wallet:execute-origin:v1" | chain tag | program id | wallet | agent | borsh(action) | nonce | expiresAt)
// buildApprovalView encodes the proposal's action to borsh, decodes those bytes back (the decoder
// refuses trailing bytes), and recomputes that hash with the nonce, expiry and chain tag the page
// will sign with. Every line the page shows comes from the decoded action and that plan; Approve
// stays off when the decoded action is not the proposal (or not an action an agent may ask for).
import type { PublicKey } from "@solana/web3.js";
import type { Proposal } from "./approval.ts";
import { hex } from "./bytes.ts";
import { decodeAction } from "./cosign.ts";
import { PROGRAM_ID, encodeAction, executePayloadHash, type WalletAction } from "./niara.ts";

/** What the passkey signs besides the action: read from the wallet and the program's config just before. */
export interface SigningPlan {
  wallet: PublicKey;
  /** The config's chain tag (the program recomputes the challenge with it). */
  chainTag: string;
  nonce: bigint;
  expiresAt: bigint;
  /** The proposing agent when it is recorded on-chain (an active agent of the wallet), else null. */
  origin?: PublicKey | null;
}

export interface ApprovalView {
  /** The exact borsh bytes inside the challenge. */
  bytes: Uint8Array;
  /** Decoded from `bytes`; null when they do not decode. */
  action: WalletAction | null;
  /** The 32 bytes the passkey will sign (WebAuthn challenge). */
  challenge: Uint8Array;
  /** The decoded action is the proposal's, for the proposal's wallet, and of a kind an agent may ask for. */
  matches: boolean;
}

const AGENT_KINDS: readonly WalletAction["kind"][] = ["transferToken", "transferSol", "updateAgentLimits"];

function canonical(v: unknown): unknown {
  if (typeof v === "bigint") return `${v}n`;
  if (v === undefined || v === null) return null;
  if (v instanceof Uint8Array) return `0x${hex(v)}`;
  if (Array.isArray(v)) return v.map(canonical);
  if (typeof v === "object" && typeof (v as { toBase58?: unknown }).toBase58 === "function") return (v as PublicKey).toBase58();
  if (typeof v === "object") {
    // An absent optional field and a null one are the same (borsh writes both as None).
    const entries = Object.keys(v as object).sort().map((k) => [k, canonical((v as Record<string, unknown>)[k])] as const);
    return Object.fromEntries(entries.filter(([, x]) => x !== null));
  }
  return v;
}

/** A canonical text of an action (sorted keys, keys base58, integers decimal, bytes hex, absent = null), for comparing two actions. */
export function canonicalAction(a: WalletAction): string {
  return JSON.stringify(canonical(a));
}

export async function buildApprovalView(p: Proposal, plan: SigningPlan): Promise<ApprovalView> {
  const bytes = encodeAction(p.action);
  let action: WalletAction | null = null;
  try {
    action = decodeAction(bytes);
  } catch {
    action = null;
  }
  const challenge = await executePayloadHash(plan.chainTag, plan.wallet, p.action, plan.nonce, plan.expiresAt, PROGRAM_ID, plan.origin ?? null);
  const matches =
    action !== null &&
    AGENT_KINDS.includes(action.kind) &&
    plan.wallet.equals(p.wallet) &&
    (!plan.origin || plan.origin.equals(p.agent)) &&
    canonicalAction(action) === canonicalAction(p.action);
  return { bytes, action, challenge, matches };
}

/** The decimals a token amount is signed with must be the mint's on-chain decimals. */
export type DecimalsCheck = { state: "ok" } | { state: "loading" } | { state: "mismatch"; mint: string; signed: number; onChain: number };

/**
 * `onChain`: decimals by mint (base58) as read from each mint account. A transfer's signed decimals
 * must equal its mint's; an agent-limits change has no signed decimals but needs every mint read
 * (each is shown with its own decimals).
 */
export function checkDecimals(a: WalletAction, onChain: ReadonlyMap<string, number>): DecimalsCheck {
  if (a.kind === "transferToken") {
    const d = onChain.get(a.mint.toBase58());
    if (d === undefined) return { state: "loading" };
    return d === a.decimals ? { state: "ok" } : { state: "mismatch", mint: a.mint.toBase58(), signed: a.decimals, onChain: d };
  }
  if (a.kind === "updateAgentLimits" || a.kind === "addAgent") {
    return a.limits.mints.every((m) => onChain.has(m.mint.toBase58())) ? { state: "ok" } : { state: "loading" };
  }
  return { state: "ok" };
}

/** Mints whose decimals the page must read for `a`. */
export function mintsOf(a: WalletAction): PublicKey[] {
  if (a.kind === "transferToken") return [a.mint];
  if (a.kind === "updateAgentLimits" || a.kind === "addAgent") return a.limits.mints.map((m) => m.mint);
  return [];
}
