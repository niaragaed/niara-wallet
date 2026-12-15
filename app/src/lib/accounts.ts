// Decoders for niara_wallet accounts and events (Anchor layout: 8-byte
// discriminator, then Borsh). Discriminators are pinned and checked against the
// IDL in test/accounts.test.ts.
import { PublicKey } from "@solana/web3.js";
import { Reader, equalBytes, fromHex } from "./bytes.ts";
import { SPEND_WINDOW_ENTRIES, windowFromDayCounter, type ApprovalPolicy, type SpendEntry } from "../../../client/src/program.ts";

export const DISC = {
  wallet: fromHex("18593b8b519ae85f"),
  agentPolicy: fromHex("94c1da811560c34d"),
  alias: fromHex("af173122714fe5cc"),
  config: fromHex("9b0caae01efacc82"),
  ownerTransfer: fromHex("0779f730404d1ed2"),
  agentTransfer: fromHex("c303708634250ae9"),
  walletCreated: fromHex("9fbdb11ec09de5b3"),
  ownerActionExecuted: fromHex("699a2bc9043f3e31"),
  policyUpdated: fromHex("e17070435fecf5a1"),
  agentProposalExecuted: fromHex("cee538f3efced025"),
  charge: fromHex("7cde68badaa1a57f"),
  chargeSession: fromHex("e5689fbd70245c14"),
  chargeCreated: fromHex("532ed3e8487155dd"),
  chargePaid: fromHex("6fd5abef6849589e"),
  chargeRevoked: fromHex("db2dda96788181d7"),
  delegation: fromHex("ed5a8c9f7cfff350"),
  deviceHistory: fromHex("795b0f0eec4d7ffc"),
  delegationApproved: fromHex("a589e8e83baf6b93"),
  delegationRevoked: fromHex("3b9e8e31a474dc08"),
  ixExpireDelegation: fromHex("961200b20c06358c"),
  ixCreateWallet: fromHex("52ac8012a1cf583f"),
  ixExecute: fromHex("82ddf29a0dc1bd1d"),
  /** W7j: an owner action an agent proposed (first argument: the agent). */
  ixExecuteProposal: fromHex("ba3c74856c806f1c"),
  ixCreateCharge: fromHex("5e02235210589950"),
  ixRevokeCharge: fromHex("a11757118feee809"),
  ixPayCharge: fromHex("0b82c0d2f57fad34"),
  ixCloseChargeSession: fromHex("329b703e73a2427a"),
  /** Anchor's EVENT_IX_TAG_LE: prefix of event-CPI instruction data. */
  eventIxTag: fromHex("e445a52e51cb9a1d"),
} as const;

/** Account sizes (8 + InitSpace): fixed, so they work as getProgramAccounts filters. */
export const SIZE = { wallet: 806, agentPolicy: 578, alias: 109, charge: 219, chargeSession: 155, delegation: 194 } as const;
/** Wallets created before the approval policy; grown to SIZE.wallet by their first owner action. */
export const LEGACY_WALLET_SIZE = 313;
/** Wallets created with the approval policy before W7j (UTC-day counters); grown the same way. */
export const DAY_COUNTER_WALLET_SIZE = 534;

/** True for every wallet account size the program reads. */
export function isWalletSize(len: number): boolean {
  return len === SIZE.wallet || len === DAY_COUNTER_WALLET_SIZE || len === LEGACY_WALLET_SIZE;
}

function expectDisc(data: Uint8Array, disc: Uint8Array, name: string): Reader {
  if (data.length < 8 || !equalBytes(data.subarray(0, 8), disc)) throw new Error(`not a ${name} account`);
  const r = new Reader(data);
  r.bytes(8);
  return r;
}

const pk = (r: Reader) => new PublicKey(r.bytes(32));

export interface WalletAccount {
  id: Uint8Array;
  passkeys: { pubkey: Uint8Array; credentialIdHash: Uint8Array }[];
  nonce: bigint;
  /** Distinct passkeys a protected action needs. */
  approvalThreshold: number;
  /** Lamports that fewer than `approvalThreshold` devices may send in any 24 hours (0 = none). */
  solDailyAllowance: bigint;
  /** Those single-approval SOL spends of the last 24 hours. */
  solWindow: SpendEntry[];
  /** Same per token; a mint not listed has allowance 0. */
  allowances: { mint: PublicKey; amount: bigint; window: SpendEntry[] }[];
  /** Still in the pre-policy layout (threshold 1, no high values). */
  legacy: boolean;
}

const readWindow = (r: Reader): SpendEntry[] =>
  Array.from({ length: SPEND_WINDOW_ENTRIES }, () => ({ at: r.i64(), amount: r.u64() })).filter((e) => e.amount > 0n);

/**
 * Reads the three layouts the program reads (Wallet::load): the pre-policy one (LEGACY_WALLET_SIZE),
 * the UTC-day counters (DAY_COUNTER_WALLET_SIZE, converted at `nowSec` exactly as the program does)
 * and the 24-hour windows (SIZE.wallet).
 */
export function decodeWallet(data: Uint8Array, nowSec = Math.floor(Date.now() / 1000)): WalletAccount {
  const r = expectDisc(data, DISC.wallet, "Wallet");
  const id = Uint8Array.from(r.bytes(32));
  const passkeys = r.vec((r) => ({ pubkey: Uint8Array.from(r.bytes(33)), credentialIdHash: Uint8Array.from(r.bytes(32)) }));
  const nonce = r.u64();
  r.u8(); // bump
  if (data.length === LEGACY_WALLET_SIZE) {
    // Bytes after `bump` may be leftovers of a removed passkey: never read them.
    return { id, passkeys, nonce, approvalThreshold: 1, solDailyAllowance: 0n, solWindow: [], allowances: [], legacy: true };
  }
  const approvalThreshold = Math.max(1, r.u8());
  if (data.length === DAY_COUNTER_WALLET_SIZE) {
    const day = r.i64();
    const solDailyAllowance = r.u64();
    const solWindow = windowFromDayCounter(day, r.u64(), nowSec);
    const allowances = r.vec((r) => ({ mint: pk(r), amount: r.u64(), window: windowFromDayCounter(day, r.u64(), nowSec) }));
    return { id, passkeys, nonce, approvalThreshold, solDailyAllowance, solWindow, allowances, legacy: false };
  }
  const solDailyAllowance = r.u64();
  const solWindow = readWindow(r);
  const allowances = r.vec((r) => ({ mint: pk(r), amount: r.u64(), window: readWindow(r) }));
  return { id, passkeys, nonce, approvalThreshold, solDailyAllowance, solWindow, allowances, legacy: false };
}

/** The fields `requiredApprovals` (client) needs. */
export function approvalPolicy(w: WalletAccount): ApprovalPolicy {
  return {
    passkeys: w.passkeys.length,
    approvalThreshold: w.approvalThreshold,
    solDailyAllowance: w.solDailyAllowance,
    solWindow: w.solWindow,
    allowances: w.allowances,
  };
}

export interface AgentPolicyAccount {
  wallet: PublicKey;
  agent: PublicKey;
  expiresAt: bigint;
  revoked: boolean;
  dayIndex: bigint;
  mints: { mint: PublicKey; maxPerPayment: bigint; dailyCap: bigint; spentToday: bigint }[];
  recipients: PublicKey[];
}

export function decodeAgentPolicy(data: Uint8Array): AgentPolicyAccount {
  const r = expectDisc(data, DISC.agentPolicy, "AgentPolicy");
  return {
    wallet: pk(r),
    agent: pk(r),
    expiresAt: r.i64(),
    revoked: r.bool(),
    dayIndex: r.i64(),
    mints: r.vec((r) => ({ mint: pk(r), maxPerPayment: r.u64(), dailyCap: r.u64(), spentToday: r.u64() })),
    recipients: r.vec(pk),
  };
}

/** What an agent can still spend today for one mint (the counter resets each UTC day). */
export function spentToday(p: AgentPolicyAccount, mintIndex: number, nowSec: number): bigint {
  const today = BigInt(Math.floor(nowSec / 86_400));
  return p.dayIndex === today ? p.mints[mintIndex]!.spentToday : 0n;
}

/** One device of a wallet over time (DeviceRecord): 0 = unknown (`addedAt`) / still on the wallet (`removedAt`). */
export interface DeviceHistoryEntry {
  pubkey: Uint8Array;
  addedAt: number;
  removedAt: number;
}

/** The DeviceHistory account ["device_history", wallet] (spec §7). */
export function decodeDeviceHistory(data: Uint8Array): { wallet: PublicKey; devices: DeviceHistoryEntry[] } {
  const r = expectDisc(data, DISC.deviceHistory, "DeviceHistory");
  r.u8(); // version
  const wallet = pk(r);
  r.u8(); // bump
  const devices = r.vec((r) => ({ pubkey: Uint8Array.from(r.bytes(33)), addedAt: Number(r.i64()), removedAt: Number(r.i64()) }));
  return { wallet, devices };
}

/**
 * The reader rule of spec §7: was `pubkey` a device of the wallet at `at` (the record's own time)?
 * With a history: one of the key's entries has addedAt <= at and (still on the wallet, or
 * at < removedAt). A key on the wallet that the history does not list was there before the
 * history existed (time unknown). Without a history (no device change since phase 2b): only the
 * current keys. Returns null when it was, or why not.
 */
export function deviceAt(
  current: readonly Uint8Array[],
  history: readonly DeviceHistoryEntry[] | null,
  pubkey: Uint8Array,
  at: number,
): null | "removed" | "not-yet-added" | "unknown" {
  const same = (k: Uint8Array) => equalBytes(k, pubkey);
  const entries = (history ?? []).filter((e) => same(e.pubkey));
  if (entries.some((e) => e.addedAt <= at && (e.removedAt === 0 || at < e.removedAt))) return null;
  if (entries.length === 0 && current.some(same)) return null;
  if (entries.some((e) => e.removedAt !== 0 && at >= e.removedAt)) return "removed";
  if (entries.some((e) => e.addedAt > at)) return "not-yet-added";
  return "unknown";
}

export interface AliasAccount {
  wallet: PublicKey;
  handle: string;
  rentPayer: PublicKey;
}

export function decodeAlias(data: Uint8Array): AliasAccount {
  const r = expectDisc(data, DISC.alias, "Alias");
  return { wallet: pk(r), handle: r.string(), rentPayer: pk(r) };
}

// ------------------------------------------------------------------ events

export type ProgramEvent =
  | {
      name: "OwnerTransfer";
      wallet: PublicKey;
      mint: PublicKey | null;
      amount: bigint;
      recipient: PublicKey;
      reference: PublicKey | null;
    }
  | {
      name: "AgentTransfer";
      wallet: PublicKey;
      agent: PublicKey;
      mint: PublicKey;
      amount: bigint;
      recipient: PublicKey;
      reference: PublicKey;
      dayIndex: bigint;
      spentToday: bigint;
    }
  | { name: "WalletCreated"; wallet: PublicKey; passkey: Uint8Array }
  | { name: "OwnerActionExecuted"; wallet: PublicKey; nonce: bigint; kind: number; approvals: number }
  /** W7j: the owner approved an action this agent proposed (approval link); follows the same nonce's OwnerActionExecuted. */
  | { name: "AgentProposalExecuted"; wallet: PublicKey; nonce: bigint; kind: number; agent: PublicKey }
  | {
      name: "PolicyUpdated";
      wallet: PublicKey;
      approvalThreshold: number;
      solDailyAllowance: bigint;
      allowances: { mint: PublicKey; amount: bigint }[];
    }
  | {
      name: "ChargeCreated";
      charge: PublicKey;
      wallet: PublicKey;
      reference: PublicKey;
      mint: PublicKey;
      amount: bigint;
      labelHash: Uint8Array;
      /** 0 owner, 1 agent, 2 session. */
      creatorKind: number;
      creator: PublicKey;
      createdAt: number;
    }
  | {
      name: "ChargePaid";
      charge: PublicKey;
      wallet: PublicKey;
      reference: PublicKey;
      mint: PublicKey;
      amount: bigint;
      labelHash: Uint8Array;
      /** The signing payer (direct) or the paying Niara wallet (owner or agent path). */
      payer: PublicKey;
      source: PublicKey;
      destination: PublicKey;
      /** 0 direct (pay_charge), 1 owner (execute), 2 agent. */
      path: number;
      createdAt: number;
      paidAt: number;
    }
  | {
      name: "ChargeRevoked";
      charge: PublicKey;
      wallet: PublicKey;
      reference: PublicKey;
      mint: PublicKey;
      amount: bigint;
      labelHash: Uint8Array;
      /** 0 owner, 1 agent, 2 session. */
      byKind: number;
      by: PublicKey;
      revokedAt: number;
    };

const optPk = (r: Reader) => (r.u8() === 1 ? pk(r) : null);

/** Decodes `disc || borsh(event)`; null for events the app does not show. */
export function decodeEvent(data: Uint8Array): ProgramEvent | null {
  if (data.length < 8) return null;
  const d = data.subarray(0, 8);
  const r = new Reader(data);
  r.bytes(8);
  try {
    if (equalBytes(d, DISC.ownerTransfer)) {
      return { name: "OwnerTransfer", wallet: pk(r), mint: optPk(r), amount: r.u64(), recipient: pk(r), reference: optPk(r) };
    }
    if (equalBytes(d, DISC.agentTransfer)) {
      return {
        name: "AgentTransfer",
        wallet: pk(r),
        agent: pk(r),
        mint: pk(r),
        amount: r.u64(),
        recipient: pk(r),
        reference: pk(r),
        dayIndex: r.i64(),
        spentToday: r.u64(),
      };
    }
    if (equalBytes(d, DISC.walletCreated)) return { name: "WalletCreated", wallet: pk(r), passkey: Uint8Array.from(r.bytes(33)) };
    if (equalBytes(d, DISC.ownerActionExecuted)) {
      const wallet = pk(r);
      const nonce = r.u64();
      const kind = r.u8();
      // Events from before multi-device approval end here (one approval).
      const approvals = data.length > 8 + 32 + 8 + 1 ? r.u8() : 1;
      return { name: "OwnerActionExecuted", wallet, nonce, kind, approvals };
    }
    if (equalBytes(d, DISC.agentProposalExecuted)) {
      return { name: "AgentProposalExecuted", wallet: pk(r), nonce: r.u64(), kind: r.u8(), agent: pk(r) };
    }
    if (equalBytes(d, DISC.chargeCreated) || equalBytes(d, DISC.chargePaid) || equalBytes(d, DISC.chargeRevoked)) {
      const head = { charge: pk(r), wallet: pk(r), reference: pk(r), mint: pk(r), amount: r.u64(), labelHash: Uint8Array.from(r.bytes(32)) };
      if (equalBytes(d, DISC.chargeCreated)) return { name: "ChargeCreated", ...head, creatorKind: r.u8(), creator: pk(r), createdAt: Number(r.i64()) };
      if (equalBytes(d, DISC.chargePaid)) {
        return { name: "ChargePaid", ...head, payer: pk(r), source: pk(r), destination: pk(r), path: r.u8(), createdAt: Number(r.i64()), paidAt: Number(r.i64()) };
      }
      return { name: "ChargeRevoked", ...head, byKind: r.u8(), by: pk(r), revokedAt: Number(r.i64()) };
    }
    if (equalBytes(d, DISC.policyUpdated)) {
      return {
        name: "PolicyUpdated",
        wallet: pk(r),
        approvalThreshold: r.u8(),
        solDailyAllowance: r.u64(),
        allowances: r.vec((r) => ({ mint: pk(r), amount: r.u64() })),
      };
    }
  } catch {
    return null;
  }
  return null;
}

/** WalletAction variant index -> name (programs/niara_wallet/src/actions.rs order). */
export const ACTION_KINDS = [
  "transferSol",
  "transferToken",
  "approve",
  "revoke",
  "addPasskey",
  "removePasskey",
  "addAgent",
  "updateAgentLimits",
  "revokeAgent",
  "registerAlias",
  "releaseAlias",
  "setPolicy",
  "createCharge",
  "revokeCharge",
  "payCharge",
  "openChargeSession",
  "approveDelegation",
] as const;
export type ActionKindName = (typeof ACTION_KINDS)[number];

/** Owner actions where the fee payer (the relayer) pays rent for a new account. */
export const RENT_PAYING_KINDS: readonly number[] = [
  ACTION_KINDS.indexOf("addAgent"),
  ACTION_KINDS.indexOf("registerAlias"),
  ACTION_KINDS.indexOf("approveDelegation"),
];

/**
 * Owner actions where the relayer pays the device history's rent (["device_history", wallet],
 * spec §7): created on the first device change, then 49 bytes more per change, up to 64 entries.
 * Not refunded; capped per day on its own so device changes do not use the alias/agent slots.
 */
export const DEVICE_RENT_KINDS: readonly number[] = [ACTION_KINDS.indexOf("addPasskey"), ACTION_KINDS.indexOf("removePasskey")];

/**
 * Owner actions where the relayer pays the rent of a charge or a charges session: refunded when the
 * charge is paid or revoked (or the session closed), and capped per day separately.
 */
export const CHARGE_RENT_KINDS: readonly number[] = [ACTION_KINDS.indexOf("createCharge"), ACTION_KINDS.indexOf("openChargeSession")];
