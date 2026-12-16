// Wallet activity, parsed from niara_wallet events (owner transfers are logged
// with `emit!`, agent transfers through event CPI) plus plain incoming token
// and SOL transfers (balance changes) that carry no program event.
import { PublicKey, type Connection, type VersionedTransactionResponse } from "@solana/web3.js";
import { connection } from "./chain.ts";
import { ACTION_KINDS, DISC, decodeEvent, type ActionKindName, type ProgramEvent } from "./accounts.ts";
import { agentActionsOf, isRenewal, ixBytes, previousLimits, type AgentLimitsData } from "./agent-actions.ts";
import { base58Decode, equalBytes, fromBase64 } from "./bytes.ts";
import { PROGRAM_ID } from "./niara.ts";

export type ActivityItem = {
  signature: string;
  time: number | null;
  ok: boolean;
} & (
  // `proposedBy` (W7j): the owner approved, with the passkey, a payment this agent asked for (an approval
  // link); the chain records the agent (AgentProposalExecuted), so both sides show it as an agent act.
  | { type: "sent"; mint: PublicKey | null; amount: bigint; counterparty: PublicKey; reference: PublicKey | null; viaAgent?: true; proposedBy?: PublicKey }
  | { type: "received"; mint: PublicKey | null; amount: bigint; counterparty: PublicKey | null; reference: PublicKey | null; agent?: PublicKey; viaAgent?: true; proposedBy?: PublicKey }
  | { type: "agent"; mint: PublicKey; amount: bigint; counterparty: PublicKey; reference: PublicKey; agent: PublicKey }
  | { type: "action"; kind: AccountEventKind }
  | {
      // The owner configured an agent. `limits` is what an add / update signed (a renewal is decided from it in `markRenewals`).
      type: "agentConfig";
      kind: AgentConfigKind;
      agent: PublicKey | null;
      limits: AgentLimitsData | null;
    }
  | { type: "created" }
);

/** Account events with no program event of their own: a charges session closed (instruction `close_charge_session`). */
export type AccountEventKind = ActionKindName | "closeChargeSession";
export type AgentConfigKind = "created" | "limits" | "renewed" | "revoked";
const AGENT_CONFIG_KINDS: Partial<Record<ActionKindName, AgentConfigKind>> = { addAgent: "created", updateAgentLimits: "limits", revokeAgent: "revoked" };

/** `ChargePaid.path` of a charge an agent paid (programs/niara_wallet/src/state.rs `pay_path::AGENT`). */
export const CHARGE_PAID_BY_AGENT = 2;

/** Events emitted by niara_wallet in this transaction (logs and event CPIs). */
export function programEvents(tx: VersionedTransactionResponse): ProgramEvent[] {
  const out: ProgramEvent[] = [];
  const self = PROGRAM_ID.toBase58();
  const stack: string[] = [];
  for (const line of tx.meta?.logMessages ?? []) {
    const invoke = /^Program (\w+) invoke \[\d+\]$/.exec(line);
    if (invoke) {
      stack.push(invoke[1]!);
      continue;
    }
    if (/^Program \w+ (success|failed)/.test(line)) {
      stack.pop();
      continue;
    }
    if (line.startsWith("Program data: ") && stack[stack.length - 1] === self) {
      try {
        const ev = decodeEvent(fromBase64(line.slice("Program data: ".length)));
        if (ev) out.push(ev);
      } catch {
        // not one of ours
      }
    }
  }
  const keys = accountKeys(tx);
  for (const inner of tx.meta?.innerInstructions ?? []) {
    for (const ix of inner.instructions) {
      if (!keys[ix.programIdIndex]?.equals(PROGRAM_ID)) continue;
      const data = base58Decode(ix.data);
      if (data.length > 16 && equalBytes(data.subarray(0, 8), DISC.eventIxTag)) {
        const ev = decodeEvent(data.subarray(8));
        if (ev) out.push(ev);
      }
    }
  }
  return out;
}

/** `close_charge_session` ran on one of this wallet's sessions (anyone may send it; the program emits no event). */
function closedSessionOf(tx: VersionedTransactionResponse, wallet: PublicKey): boolean {
  const keys = accountKeys(tx);
  return (tx.transaction.message.compiledInstructions ?? []).some((ix) => {
    const data = ixBytes(ix.data);
    if (!keys[ix.programIdIndex]?.equals(PROGRAM_ID) || data.length < 8 || !equalBytes(data.subarray(0, 8), DISC.ixCloseChargeSession)) return false;
    // Accounts: session, wallet, rent_payer.
    const w = ix.accountKeyIndexes[1];
    return w !== undefined && !!keys[w]?.equals(wallet);
  });
}

function accountKeys(tx: VersionedTransactionResponse): PublicKey[] {
  const msg = tx.transaction.message;
  const loaded = tx.meta?.loadedAddresses;
  return [...msg.staticAccountKeys, ...(loaded?.writable ?? []), ...(loaded?.readonly ?? [])];
}

/** What one transaction means for `wallet` (`tokenAccounts`: its accounts of the allowlisted currencies). */
export function describeTransaction(
  tx: VersionedTransactionResponse,
  signature: string,
  wallet: PublicKey,
  tokenAccounts: readonly PublicKey[],
): ActivityItem[] {
  const base = { signature, time: tx.blockTime ?? null, ok: !tx.meta?.err };
  const items: ActivityItem[] = [];
  const events = programEvents(tx);
  // An owner action an agent proposed (W7j, execute_proposal): its transfer is that agent's act.
  const proposal = events.find((e): e is Extract<ProgramEvent, { name: "AgentProposalExecuted" }> => e.name === "AgentProposalExecuted");
  for (const ev of events) {
    if (ev.name === "WalletCreated" && ev.wallet.equals(wallet)) items.push({ ...base, type: "created" });
    if (ev.name === "OwnerTransfer") {
      const proposedBy = proposal && proposal.wallet.equals(ev.wallet) ? { proposedBy: proposal.agent } : {};
      if (ev.wallet.equals(wallet)) {
        items.push({ ...base, type: "sent", mint: ev.mint, amount: ev.amount, counterparty: ev.recipient, reference: ev.reference, ...proposedBy });
      } else if (ev.recipient.equals(wallet)) {
        items.push({ ...base, type: "received", mint: ev.mint, amount: ev.amount, counterparty: ev.wallet, reference: ev.reference, ...proposedBy });
      }
    }
    // Charges created or cancelled are not Statement rows (W6f): Charges follows them (lib/charge-chain.ts, chargeHistory).
    if (ev.name === "AgentTransfer") {
      if (ev.wallet.equals(wallet)) {
        items.push({ ...base, type: "agent", mint: ev.mint, amount: ev.amount, counterparty: ev.recipient, reference: ev.reference, agent: ev.agent });
      } else if (ev.recipient.equals(wallet)) {
        items.push({ ...base, type: "received", mint: ev.mint, amount: ev.amount, counterparty: ev.wallet, reference: ev.reference, agent: ev.agent });
      }
    }
    if (ev.name === "ChargePaid") {
      // `path` says an agent paid it (state::pay_path::AGENT) but ChargePaid does not carry the agent's
      // key, so these rows know that an agent paid, not which one (`agent` stays unset).
      const viaAgent = ev.path === CHARGE_PAID_BY_AGENT ? ({ viaAgent: true } as const) : {};
      if (ev.payer.equals(wallet)) {
        items.push({ ...base, type: "sent", mint: ev.mint, amount: ev.amount, counterparty: ev.wallet, reference: ev.reference, ...viaAgent });
      } else if (ev.wallet.equals(wallet)) {
        items.push({ ...base, type: "received", mint: ev.mint, amount: ev.amount, counterparty: ev.payer, reference: ev.reference, ...viaAgent });
      }
    }
    if (ev.name === "OwnerActionExecuted" && ev.wallet.equals(wallet)) {
      const kind = ACTION_KINDS[ev.kind];
      const config = kind ? AGENT_CONFIG_KINDS[kind] : undefined;
      if (config && kind) {
        // The event does not name the agent; the instruction the owner signed does.
        const acted = agentActionsOf(tx).find((a) => a.kind === kind);
        items.push({ ...base, type: "agentConfig", kind: config, agent: acted?.agent ?? null, limits: acted?.limits ?? null });
      } else if (kind && kind !== "transferSol" && kind !== "transferToken" && kind !== "payCharge") items.push({ ...base, type: "action", kind });
    }
  }
  if (closedSessionOf(tx, wallet)) items.push({ ...base, type: "action", kind: "closeChargeSession" });
  if (items.some((i) => i.type === "sent" || i.type === "received" || i.type === "agent")) return items;

  // No transfer event: an incoming transfer from outside the program (faucet,
  // another wallet app). Use the balance change of the wallet's accounts.
  const keys = accountKeys(tx);
  for (const ataIndex of keys.flatMap((k, i) => (tokenAccounts.some((t) => t.equals(k)) ? [i] : []))) {
    const pre = tx.meta?.preTokenBalances?.find((b) => b.accountIndex === ataIndex);
    const post = tx.meta?.postTokenBalances?.find((b) => b.accountIndex === ataIndex);
    const delta = BigInt(post?.uiTokenAmount.amount ?? "0") - BigInt(pre?.uiTokenAmount.amount ?? "0");
    if (delta > 0n && post) {
      const sender = tx.meta?.preTokenBalances?.find((b) => {
        const after = tx.meta?.postTokenBalances?.find((p) => p.accountIndex === b.accountIndex);
        return b.mint === post.mint && BigInt(b.uiTokenAmount.amount) > BigInt(after?.uiTokenAmount.amount ?? "0");
      });
      items.push({
        ...base,
        type: "received",
        mint: new PublicKey(post.mint),
        amount: delta,
        counterparty: sender?.owner ? new PublicKey(sender.owner) : null,
        reference: null,
      });
    }
  }
  const wIndex = keys.findIndex((k) => k.equals(wallet));
  if (wIndex >= 0 && tx.meta) {
    const delta = BigInt(tx.meta.postBalances[wIndex] ?? 0) - BigInt(tx.meta.preBalances[wIndex] ?? 0);
    if (delta > 0n && !items.some((i) => i.type === "created")) {
      items.push({ ...base, type: "received", mint: null, amount: delta, counterparty: keys[0] ?? null, reference: null });
    }
  }
  return items;
}

/** `c` defaults to the browser connection; the agent connector passes its own. */
export async function fetchActivity(
  wallet: PublicKey,
  tokenAccounts: readonly PublicKey[],
  limit = 15,
  c: Connection = connection(),
): Promise<ActivityItem[]> {
  const [a, ...b] = await Promise.all([
    c.getSignaturesForAddress(wallet, { limit }),
    ...tokenAccounts.map((t) => c.getSignaturesForAddress(t, { limit }).catch(() => [])),
  ]);
  const seen = new Set<string>();
  const sigs = [...a, ...b.flat()]
    .filter((s) => (seen.has(s.signature) ? false : (seen.add(s.signature), true)))
    .sort((x, y) => (y.slot ?? 0) - (x.slot ?? 0))
    .slice(0, limit);
  const out: ActivityItem[] = [];
  for (const s of sigs) {
    const tx = await c.getTransaction(s.signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
    if (!tx || tx.meta?.err) continue;
    out.push(...describeTransaction(tx, s.signature, wallet, tokenAccounts));
  }
  return markRenewals(out, wallet, c);
}

/** An agent update that keeps the limits and moves the expiry later is a renewal: decided against the agent's previous limits (a few extra reads, only for update rows). */
export async function markRenewals(items: ActivityItem[], wallet: PublicKey, c: Connection): Promise<ActivityItem[]> {
  const out: ActivityItem[] = [];
  for (const i of items) {
    if (i.type !== "agentConfig" || i.kind !== "limits" || !i.agent || !i.limits) {
      out.push(i);
      continue;
    }
    try {
      out.push(isRenewal(await previousLimits(c, wallet, i.agent, i.signature), i.limits) ? { ...i, kind: "renewed" } : i);
    } catch {
      out.push(i);
    }
  }
  return out;
}

/**
 * The wallet's account events (passkeys, approval policy, payment keys, charges sessions, delegations,
 * creation), newest first, for Settings > Account history. Read from the wallet's own signatures only:
 * these events never touch a token account.
 */
export async function fetchAccountHistory(wallet: PublicKey, max = 50, c: Connection = connection()): Promise<Extract<ActivityItem, { type: "action" | "created" }>[]> {
  const out: Extract<ActivityItem, { type: "action" | "created" }>[] = [];
  let before: string | undefined;
  // The app's RPC proxy allows at most 25 signatures per call (lib/rpc/allowlist.ts): read pages of 25.
  for (let read = 0; read < max; read += SIGNATURE_PAGE) {
    const sigs = await c.getSignaturesForAddress(wallet, { limit: SIGNATURE_PAGE, ...(before ? { before } : {}) });
    for (const s of sigs) {
      if (s.err) continue;
      const tx = await c.getTransaction(s.signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
      if (!tx || tx.meta?.err) continue;
      for (const i of describeTransaction(tx, s.signature, wallet, [])) if (i.type === "action" || i.type === "created") out.push(i);
    }
    if (sigs.length < SIGNATURE_PAGE) break;
    before = sigs[sigs.length - 1]!.signature;
  }
  return out;
}

/**
 * An agent's configuration events (created, limits changed, renewed, revoked), newest first, for
 * Agents > Agent history. Read from the wallet's own signatures, like `fetchAccountHistory`; a renewal
 * is told from a limits change against the agent's previous limits (`markRenewals`).
 */
export async function fetchAgentHistory(wallet: PublicKey, max = 50, c: Connection = connection()): Promise<Extract<ActivityItem, { type: "agentConfig" }>[]> {
  const out: Extract<ActivityItem, { type: "agentConfig" }>[] = [];
  let before: string | undefined;
  for (let read = 0; read < max; read += SIGNATURE_PAGE) {
    const sigs = await c.getSignaturesForAddress(wallet, { limit: SIGNATURE_PAGE, ...(before ? { before } : {}) });
    for (const s of sigs) {
      if (s.err) continue;
      const tx = await c.getTransaction(s.signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
      if (!tx || tx.meta?.err) continue;
      for (const i of describeTransaction(tx, s.signature, wallet, [])) if (i.type === "agentConfig") out.push(i);
    }
    if (sigs.length < SIGNATURE_PAGE) break;
    before = sigs[sigs.length - 1]!.signature;
  }
  return (await markRenewals(out, wallet, c)) as Extract<ActivityItem, { type: "agentConfig" }>[];
}

const SIGNATURE_PAGE = 25;
