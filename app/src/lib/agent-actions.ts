// What an owner's `execute` instruction said about an agent: the agent key and, for add / update, the
// limits the owner signed. The program has no event for a renewal (an UpdateAgentLimits that only moves
// the expiry later) and no instruction of its own for it: the instruction is `execute` (discriminator
// DISC.ixExecute, from the IDL; or `execute_proposal`, DISC.ixExecuteProposal, when the agent asked for it) carrying the WalletAction variant UpdateAgentLimits (variant index 7 in
// the IDL's WalletAction enum, ACTION_KINDS here). Whether an update is a renewal is decided by comparing
// it with the agent's previous limits (`isRenewal`).
import { PublicKey, type Connection, type VersionedTransactionResponse } from "@solana/web3.js";
import { ACTION_KINDS, DISC } from "./accounts.ts";
import { Reader, base58Decode, equalBytes } from "./bytes.ts";
import { PROGRAM_ID, agentPda } from "./niara.ts";

export interface AgentLimitsData {
  mints: { mint: string; maxPerPayment: bigint; dailyCap: bigint }[];
  recipients: string[];
  /** Unix seconds. */
  expiresAt: number;
}

export type AgentActionKind = "addAgent" | "updateAgentLimits" | "revokeAgent";
export interface AgentActionData {
  kind: AgentActionKind;
  agent: PublicKey;
  /** null for a revocation. */
  limits: AgentLimitsData | null;
}

const VARIANTS: Record<number, AgentActionKind> = {
  [ACTION_KINDS.indexOf("addAgent")]: "addAgent",
  [ACTION_KINDS.indexOf("updateAgentLimits")]: "updateAgentLimits",
  [ACTION_KINDS.indexOf("revokeAgent")]: "revokeAgent",
};

/** Instruction data as bytes: web3.js gives a Uint8Array, a recorded JSON transaction a base58 string. */
export function ixBytes(data: Uint8Array | string | number[]): Uint8Array {
  return typeof data === "string" ? base58Decode(data) : Uint8Array.from(data);
}

/** The agent actions in the `execute` instructions of `tx` (top level only: that is where an owner's action lives). */
export function agentActionsOf(tx: VersionedTransactionResponse): AgentActionData[] {
  const msg = tx.transaction.message;
  const loaded = tx.meta?.loadedAddresses;
  const keys = [...msg.staticAccountKeys, ...(loaded?.writable ?? []), ...(loaded?.readonly ?? [])];
  const out: AgentActionData[] = [];
  for (const ix of msg.compiledInstructions ?? []) {
    if (!keys[ix.programIdIndex]?.equals(PROGRAM_ID)) continue;
    const data = ixBytes(ix.data);
    // `execute`, or `execute_proposal` (W7j: the proposing agent comes first, then the action).
    const at = equalBytes(data.subarray(0, 8), DISC.ixExecute) ? 8 : equalBytes(data.subarray(0, 8), DISC.ixExecuteProposal) ? 40 : -1;
    if (at < 0 || data.length < at + 1) continue;
    const kind = VARIANTS[data[at]!];
    if (!kind) continue;
    try {
      const r = new Reader(data);
      r.bytes(at + 1);
      const agent = new PublicKey(r.bytes(32));
      if (kind === "revokeAgent") {
        out.push({ kind, agent, limits: null });
        continue;
      }
      const mints = r.vec((x) => ({ mint: new PublicKey(x.bytes(32)).toBase58(), maxPerPayment: x.u64(), dailyCap: x.u64() }));
      const recipients = r.vec((x) => new PublicKey(x.bytes(32)).toBase58());
      out.push({ kind, agent, limits: { mints, recipients, expiresAt: Number(r.i64()) } });
    } catch {
      // Not decodable: the event still says an agent action ran; the agent key is just unknown.
    }
  }
  return out;
}

function sameLimits(a: AgentLimitsData, b: AgentLimitsData): boolean {
  const mints = (l: AgentLimitsData) => l.mints.map((m) => `${m.mint}:${m.maxPerPayment}:${m.dailyCap}`).sort().join("|");
  const recipients = (l: AgentLimitsData) => [...l.recipients].sort().join("|");
  return mints(a) === mints(b) && recipients(a) === recipients(b);
}

/** A renewal: the same limits, a later expiry. Anything else that changes the limits is "limits changed". */
export function isRenewal(previous: AgentLimitsData | null, current: AgentLimitsData): boolean {
  return previous !== null && current.expiresAt > previous.expiresAt && sameLimits(previous, current);
}

/**
 * The limits the agent had before the transaction `signature`: the newest earlier add / update of that
 * agent on its policy account (the account's own history, a few calls and only for update rows).
 */
export async function previousLimits(c: Connection, wallet: PublicKey, agent: PublicKey, signature: string): Promise<AgentLimitsData | null> {
  const policy = agentPda(wallet, agent);
  let before = signature;
  // The app's RPC proxy allows at most 25 signatures per call (lib/rpc/allowlist.ts); a busy agent's own
  // payments sit between its updates, so look back a few pages.
  for (let page = 0; page < PREVIOUS_PAGES; page++) {
    const sigs = await c.getSignaturesForAddress(policy, { before, limit: PAGE });
    for (const s of sigs) {
      if (s.err) continue;
      const tx = await c.getTransaction(s.signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
      if (!tx || tx.meta?.err) continue;
      const found = agentActionsOf(tx).find((a) => a.agent.equals(agent) && a.limits);
      if (found?.limits) return found.limits;
    }
    if (sigs.length < PAGE) break;
    before = sigs[sigs.length - 1]!.signature;
  }
  return null;
}

const PAGE = 25;
const PREVIOUS_PAGES = 3;
