// Instruction builders, PDAs and the signed payload for niara_wallet.
import {
  PublicKey,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  SystemProgram,
  TransactionInstruction,
  type AccountMeta,
} from "@solana/web3.js";
import { Writer } from "./borsh.ts";

export const PROGRAM_ID = new PublicKey("62hYjowYhyhzWNTxMeoNi4fzABn6LaS3qvGeCfitXYSA");
export const SECP256R1_PROGRAM_ID = new PublicKey("Secp256r1SigVerify1111111111111111111111111");
export const BPF_LOADER_UPGRADEABLE_ID = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
export const EXECUTE_DOMAIN = new TextEncoder().encode("niara-wallet:execute:v2");
/** Domain of an owner action an agent proposed (`execute_proposal`, W7j): the agent is in the challenge. */
export const EXECUTE_ORIGIN_DOMAIN = new TextEncoder().encode("niara-wallet:execute-origin:v1");
/** Chain tag of the devnet deployment (stored in Config, part of every signed payload). */
export const DEVNET_CHAIN_TAG = "solana:devnet";
export const MAX_CHAIN_TAG_LEN = 32;
/** Most (rpId, origin) pairs the program config holds. */
export const MAX_RELYING_PARTIES = 8;
export const MAX_ORIGIN_LEN = 96;

/** The (rpId, origin) pairs planned for devnet: local development and production. */
export const PLANNED_RELYING_PARTIES: readonly { rpId: string; origin: string }[] = [
  { rpId: "localhost", origin: "http://localhost:3000" },
  { rpId: "niaraglobal.com", origin: "https://wallet.niaraglobal.com" },
];

const enc = new TextEncoder();

export async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data as BufferSource));
}

export function base64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// ------------------------------------------------------------------ PDAs

export function configPda(programId = PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync([enc.encode("config")], programId)[0];
}

/** Wallet PDA from the FIRST passkey's compressed public key (33 bytes). */
export async function walletPda(firstPasskey: Uint8Array, programId = PROGRAM_ID): Promise<PublicKey> {
  const id = await sha256(firstPasskey);
  return PublicKey.findProgramAddressSync([enc.encode("wallet"), id], programId)[0];
}

export function agentPda(wallet: PublicKey, agent: PublicKey, programId = PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync(
    [enc.encode("agent"), wallet.toBytes(), agent.toBytes()],
    programId,
  )[0];
}

/** Lowercases the handle like the program does; does not validate it. */
export async function aliasPda(handle: string, programId = PROGRAM_ID): Promise<PublicKey> {
  const seed = await sha256(enc.encode(normalizeHandle(handle)));
  return PublicKey.findProgramAddressSync([enc.encode("alias"), seed], programId)[0];
}

/** Charge PDA: ["charge", wallet, reference] (spec §15.6). Exists while the charge is open. */
export function chargePda(wallet: PublicKey, reference: PublicKey, programId = PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync([enc.encode("charge"), wallet.toBytes(), reference.toBytes()], programId)[0];
}

/** Charges session PDA: ["charge_session", wallet, sha256(compressed P-256 session key)]. */
export async function chargeSessionPda(wallet: PublicKey, sessionKey: Uint8Array, programId = PROGRAM_ID): Promise<PublicKey> {
  if (sessionKey.length !== 33) throw new Error("session key: 33-byte compressed P-256 key");
  return PublicKey.findProgramAddressSync([enc.encode("charge_session"), wallet.toBytes(), await sha256(sessionKey)], programId)[0];
}

/** Delegation record PDA: ["delegation", wallet, mint, delegate] (spec §4, D3). */
export function delegationPda(wallet: PublicKey, mint: PublicKey, delegate: PublicKey, programId = PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync([enc.encode("delegation"), wallet.toBytes(), mint.toBytes(), delegate.toBytes()], programId)[0];
}

/** Device history PDA: ["device_history", wallet] (spec §7). */
export function deviceHistoryPda(wallet: PublicKey, programId = PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync([enc.encode("device_history"), wallet.toBytes()], programId)[0];
}

export function eventAuthority(programId = PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync([enc.encode("__event_authority")], programId)[0];
}

export function programDataAddress(programId = PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync([programId.toBytes()], BPF_LOADER_UPGRADEABLE_ID)[0];
}

/** ASCII lowercase, 3..=32 chars of [a-z0-9._-]; throws otherwise. */
export function normalizeHandle(handle: string): string {
  const h = handle.replace(/[A-Z]/g, (c) => c.toLowerCase());
  if (!/^[a-z0-9._-]{3,32}$/.test(h)) throw new Error("handle: 3-32 chars of [a-z0-9._-]");
  return h;
}

// ------------------------------------------------------------------ actions

export interface Passkey {
  /** 33-byte compressed P-256 key. */
  pubkey: Uint8Array;
  /** sha256(credential id). */
  credentialIdHash: Uint8Array;
}

export interface MintLimit {
  mint: PublicKey;
  maxPerPayment: bigint;
  dailyCap: bigint;
}

/**
 * Daily single-approval allowance: transfers of `mint` approved by fewer than
 * the threshold may total `amount` (base units) per UTC day.
 */
export interface DailyAllowance {
  mint: PublicKey;
  amount: bigint;
}

export const MAX_PASSKEYS = 4;

// ------------------------------------------------------------------ delegation (spec §4, D3)

/** Longest delegation the program accepts (DL2, a proposal: 30 days). */
export const MAX_DELEGATION_SEC = 30 * 86_400;

/** A settlement authority a wallet may delegate tokens to. */
export interface SettlementAuthority {
  address: PublicKey;
  /** Which Niara settlement program it serves. */
  service: "exchange" | "register" | "sme";
  name: string;
}

/**
 * Mirrors `delegation::allowed_delegates` in programs/niara_wallet/src/delegation.rs: the only
 * delegates the program accepts, per chain tag. Compiled into the program; a change needs an upgrade.
 */
export const SETTLEMENT_AUTHORITIES: Readonly<Record<string, readonly SettlementAuthority[]>> = {
  "solana:devnet": [{ address: new PublicKey("84kn8YgJXxTVSRkBuNXLtxmeHDUiBMSSVzfgqzGmuu8U"), service: "exchange", name: "Solana Exchange (settlement vault)" }],
};

export function settlementAuthorities(chainTag: string): readonly SettlementAuthority[] {
  return SETTLEMENT_AUTHORITIES[chainTag] ?? [];
}

export function settlementAuthority(chainTag: string, delegate: PublicKey): SettlementAuthority | null {
  return settlementAuthorities(chainTag).find((a) => a.address.equals(delegate)) ?? null;
}
export const MAX_ALLOWANCE_MINTS = 4;
/** Most assertions (distinct passkeys) one execute accepts. */
export const MAX_ASSERTIONS = 4;

export interface AgentLimits {
  mints: MintLimit[];
  /** Empty = any recipient. */
  recipients: PublicKey[];
  expiresAt: bigint;
}

/** Mirrors `WalletAction` in programs/niara_wallet/src/actions.rs (same variant order). */
export type WalletAction =
  | { kind: "transferSol"; recipient: PublicKey; lamports: bigint; reference?: PublicKey | null }
  | {
      kind: "transferToken";
      mint: PublicKey;
      recipient: PublicKey;
      amount: bigint;
      decimals: number;
      reference?: PublicKey | null;
    }
  | { kind: "approve"; tokenAccount: PublicKey; delegate: PublicKey; amount: bigint; decimals: number }
  | { kind: "revoke"; tokenAccount: PublicKey }
  | { kind: "addPasskey"; passkey: Passkey }
  | { kind: "removePasskey"; pubkey: Uint8Array }
  | { kind: "addAgent"; agent: PublicKey; limits: AgentLimits }
  | { kind: "updateAgentLimits"; agent: PublicKey; limits: AgentLimits }
  | { kind: "revokeAgent"; agent: PublicKey }
  | { kind: "registerAlias"; handle: string }
  | { kind: "releaseAlias"; handle: string }
  | { kind: "setPolicy"; threshold: number; solDailyAllowance: bigint; allowances: DailyAllowance[] }
  | { kind: "createCharge"; reference: PublicKey; mint: PublicKey; amount: bigint; labelHash: Uint8Array }
  | { kind: "revokeCharge"; reference: PublicKey }
  /** Pays `recipient`'s open charge: a token transfer for the approval rules and the daily allowance. */
  | { kind: "payCharge"; recipient: PublicKey; reference: PublicKey; mint: PublicKey; amount: bigint }
  /** `sessionKey`: 33-byte compressed P-256 key; `expiresAt` at most 12 hours away. */
  | { kind: "openChargeSession"; sessionKey: Uint8Array; expiresAt: bigint }
  /** SPL approve to an allowlisted settlement authority until `expiresAt` (at most 30 days away); needs the threshold. */
  | { kind: "approveDelegation"; tokenAccount: PublicKey; delegate: PublicKey; amount: bigint; decimals: number; expiresAt: bigint };

const VARIANT: Record<WalletAction["kind"], number> = {
  transferSol: 0,
  transferToken: 1,
  approve: 2,
  revoke: 3,
  addPasskey: 4,
  removePasskey: 5,
  addAgent: 6,
  updateAgentLimits: 7,
  revokeAgent: 8,
  registerAlias: 9,
  releaseAlias: 10,
  setPolicy: 11,
  createCharge: 12,
  revokeCharge: 13,
  payCharge: 14,
  openChargeSession: 15,
  approveDelegation: 16,
};

function writeLimits(w: Writer, l: AgentLimits): void {
  w.vec(l.mints, (w, m) => w.pubkey(m.mint).u64(m.maxPerPayment).u64(m.dailyCap));
  w.vec(l.recipients, (w, r) => w.pubkey(r));
  w.i64(l.expiresAt);
}

/** Borsh bytes of a WalletAction: exactly what the owner signs. */
export function encodeAction(a: WalletAction): Uint8Array {
  const w = new Writer().u8(VARIANT[a.kind]);
  switch (a.kind) {
    case "transferSol":
      w.pubkey(a.recipient).u64(a.lamports).optionPubkey(a.reference);
      break;
    case "transferToken":
      w.pubkey(a.mint).pubkey(a.recipient).u64(a.amount).u8(a.decimals).optionPubkey(a.reference);
      break;
    case "approve":
      w.pubkey(a.tokenAccount).pubkey(a.delegate).u64(a.amount).u8(a.decimals);
      break;
    case "revoke":
      w.pubkey(a.tokenAccount);
      break;
    case "addPasskey":
      w.fixed(a.passkey.pubkey, 33).fixed(a.passkey.credentialIdHash, 32);
      break;
    case "removePasskey":
      w.fixed(a.pubkey, 33);
      break;
    case "addAgent":
    case "updateAgentLimits":
      w.pubkey(a.agent);
      writeLimits(w, a.limits);
      break;
    case "revokeAgent":
      w.pubkey(a.agent);
      break;
    case "registerAlias":
    case "releaseAlias":
      w.string(a.handle);
      break;
    case "setPolicy":
      w.u8(a.threshold).u64(a.solDailyAllowance);
      w.vec(a.allowances, (w, h) => w.pubkey(h.mint).u64(h.amount));
      break;
    case "createCharge":
      w.pubkey(a.reference).pubkey(a.mint).u64(a.amount).fixed(a.labelHash, 32);
      break;
    case "revokeCharge":
      w.pubkey(a.reference);
      break;
    case "payCharge":
      w.pubkey(a.recipient).pubkey(a.reference).pubkey(a.mint).u64(a.amount);
      break;
    case "openChargeSession":
      w.fixed(a.sessionKey, 33).i64(a.expiresAt);
      break;
    case "approveDelegation":
      w.pubkey(a.tokenAccount).pubkey(a.delegate).u64(a.amount).u8(a.decimals).i64(a.expiresAt);
      break;
  }
  return w.finish();
}

// ------------------------------------------------------------------ approval policy

/**
 * One recorded single-approval spend (programs/niara_wallet/src/state.rs SpendEntry): `amount` base units
 * at chain time `at` (or later, once merged). `amount` 0 = an empty entry.
 */
export interface SpendEntry {
  at: bigint;
  amount: bigint;
}

/** The single-approval allowance window: any 24 hours of the chain clock (W7j; before, a UTC day). */
export const SPEND_WINDOW_SECS = 86_400;
export const SPEND_WINDOW_ENTRIES = 4;

function live(e: SpendEntry, nowSec: number): boolean {
  return e.amount > 0n && BigInt(nowSec) - e.at < BigInt(SPEND_WINDOW_SECS);
}

/** Spent in the 24 hours up to `nowSec` (mirrors SpendWindow::spent). */
export function windowSpent(entries: readonly SpendEntry[], nowSec: number): bigint {
  return entries.filter((e) => live(e, nowSec)).reduce((a, e) => a + e.amount, 0n);
}

/** When the oldest spend still counted stops counting (unix seconds), or null when nothing counts. */
export function windowNextRelease(entries: readonly SpendEntry[], nowSec: number): number | null {
  const ats = entries.filter((e) => live(e, nowSec)).map((e) => Number(e.at));
  return ats.length ? Math.min(...ats) + SPEND_WINDOW_SECS : null;
}

/**
 * The window of a wallet written before W7j (a UTC-day counter), as the program reads it
 * (SpendWindow::from_day_counter): the spend gets the latest time it can have had.
 */
export function windowFromDayCounter(day: bigint, spent: bigint, nowSec: number): SpendEntry[] {
  const today = BigInt(Math.floor(nowSec / SPEND_WINDOW_SECS));
  const at = day >= today ? BigInt(nowSec) : (day + 1n) * BigInt(SPEND_WINDOW_SECS) - 1n;
  const e = { at, amount: spent };
  return spent > 0n && live(e, nowSec) ? [e] : [];
}

/** The wallet fields that decide how many approvals an action needs. */
export interface ApprovalPolicy {
  /** Number of passkeys on the wallet. */
  passkeys: number;
  approvalThreshold: number;
  solDailyAllowance: bigint;
  /** Single-approval SOL spends of the last 24 hours. */
  solWindow: readonly SpendEntry[];
  allowances: { mint: PublicKey; amount: bigint; window: readonly SpendEntry[] }[];
}

/** Actions that always need the approval threshold (mirrors WalletAction::required_approvals). */
const PROTECTED_KINDS: readonly WalletAction["kind"][] = ["approve", "approveDelegation", "addPasskey", "removePasskey", "addAgent", "updateAgentLimits", "setPolicy"];

/**
 * The single-approval allowance for SOL (`mint` null) or a token, what of it the last 24 hours
 * used, what is left, and when the oldest counted spend frees up (null: nothing counted).
 */
export function allowanceLeft(
  p: ApprovalPolicy,
  mint: PublicKey | null,
  nowSec: number,
): { allowance: bigint; spent: bigint; left: bigint; nextRelease: number | null } {
  let allowance = 0n;
  let window: readonly SpendEntry[] = [];
  if (mint === null) {
    allowance = p.solDailyAllowance;
    window = p.solWindow;
  } else {
    const a = p.allowances.find((x) => x.mint.equals(mint));
    if (a) [allowance, window] = [a.amount, a.window];
  }
  const spent = windowSpent(window, nowSec);
  return { allowance, spent, left: allowance > spent ? allowance - spent : 0n, nextRelease: windowNextRelease(window, nowSec) };
}

/**
 * Distinct passkeys `a` needs on a wallet with policy `p` at `nowSec`,
 * exactly as the program decides it: protected actions need the threshold,
 * a transfer needs it when it does not fit in what is left of its asset's
 * allowance over the last 24 hours, everything else needs one. Threshold 1: always one.
 */
export function requiredApprovals(p: ApprovalPolicy, a: WalletAction, nowSec = Math.floor(Date.now() / 1000)): number {
  const threshold = Math.max(1, p.approvalThreshold);
  if (threshold === 1) return 1;
  if (PROTECTED_KINDS.includes(a.kind)) return threshold;
  if (a.kind === "transferSol") return a.lamports <= allowanceLeft(p, null, nowSec).left ? 1 : threshold;
  if (a.kind === "transferToken" || a.kind === "payCharge") return a.amount <= allowanceLeft(p, a.mint, nowSec).left ? 1 : threshold;
  return 1;
}

/** Same rules as the program's set_policy; throws with a readable message. */
export function validatePolicy(passkeys: number, a: Extract<WalletAction, { kind: "setPolicy" }>): void {
  if (!Number.isInteger(a.threshold) || a.threshold < 1 || a.threshold > passkeys) {
    throw new Error(`threshold must be between 1 and ${passkeys}`);
  }
  if (a.solDailyAllowance < 0n) throw new Error("the SOL allowance cannot be negative");
  if (a.allowances.length > MAX_ALLOWANCE_MINTS) throw new Error(`at most ${MAX_ALLOWANCE_MINTS} token allowances`);
  const seen = new Set<string>();
  for (const h of a.allowances) {
    if (h.amount <= 0n) throw new Error("token allowances must be greater than zero (leave a token out for none)");
    if (h.mint.equals(PublicKey.default)) throw new Error("invalid mint");
    if (seen.has(h.mint.toBase58())) throw new Error("one allowance per mint");
    seen.add(h.mint.toBase58());
  }
}

/**
 * sha256(domain | u32 LE len(chainTag) | chainTag | program id | wallet |
 *        u32 LE len(action) | action | u64 LE nonce | i64 LE expiresAt).
 * With `origin` (an action an agent proposed, sent as `execute_proposal`): the domain is
 * EXECUTE_ORIGIN_DOMAIN and the agent's key follows the wallet.
 * Pass these 32 bytes as the WebAuthn `challenge`; the browser writes
 * base64url(hash) into clientDataJSON, which the program recomputes with the
 * chain tag stored in its Config.
 */
export async function executePayloadHash(
  chainTag: string,
  wallet: PublicKey,
  action: WalletAction,
  nonce: bigint,
  expiresAt: bigint,
  programId = PROGRAM_ID,
  origin: PublicKey | null = null,
): Promise<Uint8Array> {
  return sha256(executePayloadPreimage(chainTag, wallet, action, nonce, expiresAt, programId, origin));
}

/** The bytes whose sha256 is the execute payload hash (what a passkey assertion commits to). */
export function executePayloadPreimage(
  chainTag: string,
  wallet: PublicKey,
  action: WalletAction,
  nonce: bigint,
  expiresAt: bigint,
  programId = PROGRAM_ID,
  origin: PublicKey | null = null,
): Uint8Array {
  const w = new Writer()
    .bytes(origin ? EXECUTE_ORIGIN_DOMAIN : EXECUTE_DOMAIN)
    .string(validateChainTag(chainTag))
    .pubkey(programId)
    .pubkey(wallet);
  if (origin) w.pubkey(origin);
  return w.vecBytes(encodeAction(action)).u64(nonce).i64(expiresAt).finish();
}

// ------------------------------------------------------------------ charges session

export const CHARGE_SESSION_DOMAIN = enc.encode("niara-wallet:charge-session:v1");
export const MAX_CHARGE_SESSION_SEC = 12 * 60 * 60;

export type SessionOp =
  | { op: "create"; reference: PublicKey; mint: PublicKey; amount: bigint; labelHash: Uint8Array }
  | { op: "revoke"; reference: PublicKey };

/**
 * The 32 bytes a charges session key signs for one create or revoke (webauthn.rs,
 * session_payload_hash): sha256(domain | u32 LE len(chainTag) | chainTag | program id | wallet |
 * session key (33) | u64 LE nonce | u8 op | body).
 */
export async function sessionPayloadHash(chainTag: string, wallet: PublicKey, sessionKey: Uint8Array, nonce: bigint, op: SessionOp, programId = PROGRAM_ID): Promise<Uint8Array> {
  const w = new Writer()
    .bytes(CHARGE_SESSION_DOMAIN)
    .string(validateChainTag(chainTag))
    .pubkey(programId)
    .pubkey(wallet)
    .fixed(sessionKey, 33)
    .u64(nonce);
  if (op.op === "create") w.u8(1).pubkey(op.reference).pubkey(op.mint).u64(op.amount).fixed(op.labelHash, 32);
  else w.u8(2).pubkey(op.reference);
  return sha256(w.finish());
}

// ------------------------------------------------------------------ remaining accounts

const w = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: true });
const r = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: false });

/** Accounts each action needs, in the order the program expects. */
export interface ActionAccounts {
  /** transferToken: wallet's source token account. */
  source?: PublicKey;
  /** transferToken: recipient's token account (owner must be `recipient`). */
  destination?: PublicKey;
  /** transferToken / approve / approveDelegation / revoke: SPL Token or Token-2022 program. */
  tokenProgram?: PublicKey;
  /** approve / approveDelegation: mint of the token account. */
  mint?: PublicKey;
  /** releaseAlias, revokeCharge, payCharge, revoke with a delegation record: who paid the rent (gets it back). */
  rentPayer?: PublicKey;
  /** revoke: the delegation record of the delegate being removed (closed, rent to `rentPayer`). */
  delegation?: PublicKey;
}

export async function actionRemainingAccounts(
  wallet: PublicKey,
  a: WalletAction,
  acc: ActionAccounts = {},
  programId = PROGRAM_ID,
): Promise<AccountMeta[]> {
  const need = <T>(v: T | undefined, name: string): T => {
    if (v === undefined) throw new Error(`${a.kind}: missing account ${name}`);
    return v;
  };
  switch (a.kind) {
    case "transferSol":
      return [w(a.recipient), ...(a.reference ? [r(a.reference)] : [])];
    case "transferToken":
      return [
        w(need(acc.source, "source")),
        r(a.mint),
        w(need(acc.destination, "destination")),
        r(need(acc.tokenProgram, "tokenProgram")),
        ...(a.reference ? [r(a.reference)] : []),
      ];
    case "approve":
      return [w(a.tokenAccount), r(need(acc.mint, "mint")), r(a.delegate), r(need(acc.tokenProgram, "tokenProgram"))];
    case "approveDelegation": {
      const mint = need(acc.mint, "mint");
      return [w(a.tokenAccount), r(mint), r(a.delegate), r(need(acc.tokenProgram, "tokenProgram")), w(delegationPda(wallet, mint, a.delegate, programId))];
    }
    case "revoke":
      return [
        w(a.tokenAccount),
        r(need(acc.tokenProgram, "tokenProgram")),
        ...(acc.delegation ? [w(acc.delegation), w(need(acc.rentPayer, "rentPayer"))] : []),
      ];
    case "addPasskey":
    case "removePasskey":
      return [w(deviceHistoryPda(wallet, programId))];
    case "setPolicy":
      return [];
    case "addAgent":
    case "updateAgentLimits":
    case "revokeAgent":
      return [w(agentPda(wallet, a.agent, programId))];
    case "registerAlias":
      return [w(await aliasPda(a.handle, programId))];
    case "releaseAlias":
      return [w(await aliasPda(a.handle, programId)), w(need(acc.rentPayer, "rentPayer"))];
    case "createCharge":
      return [w(chargePda(wallet, a.reference, programId)), r(a.mint), r(a.reference)];
    case "revokeCharge":
      return [w(chargePda(wallet, a.reference, programId)), w(need(acc.rentPayer, "rentPayer")), r(a.reference)];
    case "payCharge":
      return [
        w(chargePda(a.recipient, a.reference, programId)),
        w(need(acc.rentPayer, "rentPayer")),
        w(need(acc.source, "source")),
        r(a.mint),
        w(need(acc.destination, "destination")),
        r(need(acc.tokenProgram, "tokenProgram")),
        r(a.reference),
      ];
    case "openChargeSession":
      return [w(await chargeSessionPda(wallet, a.sessionKey, programId))];
  }
}

// ------------------------------------------------------------------ instructions

async function discriminator(name: string): Promise<Uint8Array> {
  return (await sha256(enc.encode(`global:${name}`))).subarray(0, 8);
}

/** One accepted WebAuthn context: exact origin + sha256(rpId). */
export interface RelyingParty {
  rpIdHash: Uint8Array;
  origin: string;
}

export async function relyingParty(rpId: string, origin: string): Promise<RelyingParty> {
  return { rpIdHash: await sha256(enc.encode(rpId)), origin };
}

/** Same rule as the program: 1..=32 bytes of printable ASCII, no spaces. */
export function validateChainTag(tag: string): string {
  if (!/^[\x21-\x7e]{1,32}$/.test(tag)) throw new Error(`invalid chain tag: ${JSON.stringify(tag)}`);
  return tag;
}

/**
 * Same rule as the program: 1..=MAX_RELYING_PARTIES pairs, origins 1..=96 bytes, no (rpIdHash,
 * origin) pair twice. An origin may appear with several rpIds and an rpId with several origins.
 */
export function validateRelyingParties(rps: readonly RelyingParty[]): readonly RelyingParty[] {
  if (rps.length < 1 || rps.length > MAX_RELYING_PARTIES) throw new Error(`1 to ${MAX_RELYING_PARTIES} relying parties`);
  const seen = new Set<string>();
  for (const rp of rps) {
    const len = enc.encode(rp.origin).length;
    if (len < 1 || len > MAX_ORIGIN_LEN) throw new Error(`origin length: ${rp.origin}`);
    if (rp.rpIdHash.length !== 32) throw new Error("rpIdHash must be 32 bytes");
    const key = `${Array.from(rp.rpIdHash, (b) => b.toString(16).padStart(2, "0")).join("")} ${rp.origin}`;
    if (seen.has(key)) throw new Error(`duplicate pair: ${rp.origin}`);
    seen.add(key);
  }
  return rps;
}

function writeRelyingParties(w: Writer, rps: readonly RelyingParty[]): Writer {
  return w.vec(validateRelyingParties(rps), (w, rp) => w.fixed(rp.rpIdHash, 32).string(rp.origin));
}

/** Upgrade authority only. The chain tag cannot be changed afterwards. */
export async function initConfigIx(p: {
  admin: PublicKey;
  chainTag: string;
  relyingParties: readonly RelyingParty[];
  programId?: PublicKey;
}): Promise<TransactionInstruction> {
  const programId = p.programId ?? PROGRAM_ID;
  const data = writeRelyingParties(
    new Writer().bytes(await discriminator("init_config")).string(validateChainTag(p.chainTag)),
    p.relyingParties,
  ).finish();
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: p.admin, isSigner: true, isWritable: true },
      w(configPda(programId)),
      r(programId),
      r(programDataAddress(programId)),
      r(SystemProgram.programId),
    ],
    data: Buffer.from(data),
  });
}

/**
 * Admin only: replaces the relying parties and sets the admin. The admin pays the rent when the
 * config grows (a config created with room for 4 pairs grows to room for 8 on its first update).
 */
export async function updateConfigIx(p: {
  admin: PublicKey;
  relyingParties: readonly RelyingParty[];
  newAdmin: PublicKey;
  programId?: PublicKey;
}): Promise<TransactionInstruction> {
  const programId = p.programId ?? PROGRAM_ID;
  const data = writeRelyingParties(new Writer().bytes(await discriminator("update_config")), p.relyingParties)
    .pubkey(p.newAdmin)
    .finish();
  return new TransactionInstruction({
    programId,
    keys: [{ pubkey: p.admin, isSigner: true, isWritable: true }, w(configPda(programId)), r(SystemProgram.programId)],
    data: Buffer.from(data),
  });
}

export async function createWalletIx(p: {
  payer: PublicKey;
  passkey: Passkey;
  programId?: PublicKey;
}): Promise<TransactionInstruction> {
  const programId = p.programId ?? PROGRAM_ID;
  const data = new Writer()
    .bytes(await discriminator("create_wallet"))
    .fixed(p.passkey.pubkey, 33)
    .fixed(p.passkey.credentialIdHash, 32)
    .finish();
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: p.payer, isSigner: true, isWritable: true },
      w(await walletPda(p.passkey.pubkey, programId)),
      r(SystemProgram.programId),
    ],
    data: Buffer.from(data),
  });
}

/**
 * One assertion's clientDataJSON as `execute` takes it (mirrors
 * `ClientDataJson` in webauthn.rs). `compact` is the common browser
 * serialization minus its predictable start, rebuilt on-chain from the
 * payload and the config's relying party number `origin`.
 */
export type ClientDataArg =
  | { raw: Uint8Array }
  | { compact: { origin: number; rest: Uint8Array } }
  /** Same bytes as the earlier entry number `same`. */
  | { same: number };

export async function executeIx(p: {
  payer: PublicKey;
  wallet: PublicKey;
  action: WalletAction;
  nonce: bigint;
  expiresAt: bigint;
  /** One per precompile signature, same order. */
  clientData: ClientDataArg[];
  accounts?: ActionAccounts;
  programId?: PublicKey;
  /**
   * The agent that proposed the action (an approval link): sends `execute_proposal`, whose first
   * argument is the agent and whose sixth account is the agent's policy; the passkeys must have
   * signed executePayloadHash(..., origin).
   */
  origin?: PublicKey | null;
}): Promise<TransactionInstruction> {
  const programId = p.programId ?? PROGRAM_ID;
  if (p.clientData.length < 1 || p.clientData.length > MAX_ASSERTIONS) throw new Error(`1 to ${MAX_ASSERTIONS} assertions`);
  const origin = p.origin ?? null;
  const head = new Writer().bytes(await discriminator(origin ? "execute_proposal" : "execute"));
  if (origin) head.pubkey(origin);
  const data = head
    .bytes(encodeAction(p.action))
    .u64(p.nonce)
    .i64(p.expiresAt)
    .vec(p.clientData, (w, c) => {
      if ("raw" in c) w.u8(0).vecBytes(c.raw);
      else if ("compact" in c) w.u8(1).u8(c.compact.origin).vecBytes(c.compact.rest);
      else w.u8(2).u8(c.same);
    })
    .finish();
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: p.payer, isSigner: true, isWritable: true },
      r(configPda(programId)),
      w(p.wallet),
      r(SYSVAR_INSTRUCTIONS_PUBKEY),
      r(SystemProgram.programId),
      ...(origin ? [r(agentPda(p.wallet, origin, programId))] : []),
      ...(await actionRemainingAccounts(p.wallet, p.action, p.accounts, programId)),
    ],
    data: Buffer.from(data),
  });
}

export async function agentTransferIx(p: {
  agent: PublicKey;
  wallet: PublicKey;
  mint: PublicKey;
  source: PublicKey;
  destination: PublicKey;
  /** Owner of `destination`; checked against the agent's allowlist. */
  recipient: PublicKey;
  /** Solana Pay reference (read-only marker account). */
  reference: PublicKey;
  tokenProgram: PublicKey;
  amount: bigint;
  programId?: PublicKey;
}): Promise<TransactionInstruction> {
  const programId = p.programId ?? PROGRAM_ID;
  const data = new Writer()
    .bytes(await discriminator("agent_transfer"))
    .u64(p.amount)
    .pubkey(p.recipient)
    .finish();
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: p.agent, isSigner: true, isWritable: false },
      r(p.wallet),
      w(agentPda(p.wallet, p.agent, programId)),
      r(p.mint),
      w(p.source),
      w(p.destination),
      r(p.reference),
      r(p.tokenProgram),
      r(eventAuthority(programId)),
      r(programId),
    ],
    data: Buffer.from(data),
  });
}

// ------------------------------------------------------------------ charges (spec §15.6)

/**
 * create_charge by an agent (`signer` = the agent, `authority` = its policy) or by a charges session
 * key (`signer` = `payer`, `authority` = the session account, with the session key's precompile
 * signature in the same transaction).
 */
export async function createChargeIx(p: {
  payer: PublicKey;
  signer: PublicKey;
  wallet: PublicKey;
  authority: PublicKey;
  reference: PublicKey;
  mint: PublicKey;
  amount: bigint;
  labelHash: Uint8Array;
  programId?: PublicKey;
}): Promise<TransactionInstruction> {
  const programId = p.programId ?? PROGRAM_ID;
  const data = new Writer().bytes(await discriminator("create_charge")).u64(p.amount).fixed(p.labelHash, 32).finish();
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: p.payer, isSigner: true, isWritable: true },
      { pubkey: p.signer, isSigner: true, isWritable: false },
      r(configPda(programId)),
      r(p.wallet),
      w(p.authority),
      w(chargePda(p.wallet, p.reference, programId)),
      r(p.mint),
      r(p.reference),
      r(SYSVAR_INSTRUCTIONS_PUBKEY),
      r(SystemProgram.programId),
      r(eventAuthority(programId)),
      r(programId),
    ],
    data: Buffer.from(data),
  });
}

/** revoke_charge by the agent that created it, or by a charges session key (any signer, normally the fee payer). */
export async function revokeChargeIx(p: {
  signer: PublicKey;
  wallet: PublicKey;
  authority: PublicKey;
  reference: PublicKey;
  rentPayer: PublicKey;
  programId?: PublicKey;
}): Promise<TransactionInstruction> {
  const programId = p.programId ?? PROGRAM_ID;
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: p.signer, isSigner: true, isWritable: false },
      r(configPda(programId)),
      r(p.wallet),
      w(p.authority),
      w(chargePda(p.wallet, p.reference, programId)),
      w(p.rentPayer),
      r(p.reference),
      r(SYSVAR_INSTRUCTIONS_PUBKEY),
      r(eventAuthority(programId)),
      r(programId),
    ],
    data: Buffer.from(await discriminator("revoke_charge")),
  });
}

/** pay_charge: `payer` signs and owns `source`; `destination` is a token account of the charging wallet. */
export async function payChargeIx(p: {
  payer: PublicKey;
  wallet: PublicKey;
  reference: PublicKey;
  rentPayer: PublicKey;
  mint: PublicKey;
  source: PublicKey;
  destination: PublicKey;
  tokenProgram: PublicKey;
  amount: bigint;
  programId?: PublicKey;
}): Promise<TransactionInstruction> {
  const programId = p.programId ?? PROGRAM_ID;
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: p.payer, isSigner: true, isWritable: false },
      w(chargePda(p.wallet, p.reference, programId)),
      w(p.rentPayer),
      r(p.mint),
      w(p.source),
      w(p.destination),
      r(p.reference),
      r(p.tokenProgram),
      r(eventAuthority(programId)),
      r(programId),
    ],
    data: Buffer.from(new Writer().bytes(await discriminator("pay_charge")).u64(p.amount).finish()),
  });
}

/** agent_pay_charge: the agent of `payerWallet` pays `wallet`'s open charge within its limits. */
export async function agentPayChargeIx(p: {
  agent: PublicKey;
  payerWallet: PublicKey;
  wallet: PublicKey;
  reference: PublicKey;
  rentPayer: PublicKey;
  mint: PublicKey;
  source: PublicKey;
  destination: PublicKey;
  tokenProgram: PublicKey;
  amount: bigint;
  programId?: PublicKey;
}): Promise<TransactionInstruction> {
  const programId = p.programId ?? PROGRAM_ID;
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: p.agent, isSigner: true, isWritable: false },
      r(p.payerWallet),
      w(agentPda(p.payerWallet, p.agent, programId)),
      w(chargePda(p.wallet, p.reference, programId)),
      w(p.rentPayer),
      r(p.mint),
      w(p.source),
      w(p.destination),
      r(p.reference),
      r(p.tokenProgram),
      r(eventAuthority(programId)),
      r(programId),
    ],
    data: Buffer.from(new Writer().bytes(await discriminator("agent_pay_charge")).u64(p.amount).finish()),
  });
}

/** close_charge_session: anyone, once the session expired or its device was removed. */
export async function closeChargeSessionIx(p: { session: PublicKey; wallet: PublicKey; rentPayer: PublicKey; programId?: PublicKey }): Promise<TransactionInstruction> {
  const programId = p.programId ?? PROGRAM_ID;
  return new TransactionInstruction({
    programId,
    keys: [w(p.session), r(p.wallet), w(p.rentPayer)],
    data: Buffer.from(await discriminator("close_charge_session")),
  });
}

/** expire_delegation: anyone, once the delegation expired (or its SPL delegation is gone); rent to the record's payer. */
export async function expireDelegationIx(p: {
  delegation: PublicKey;
  wallet: PublicKey;
  tokenAccount: PublicKey;
  rentPayer: PublicKey;
  tokenProgram: PublicKey;
  programId?: PublicKey;
}): Promise<TransactionInstruction> {
  const programId = p.programId ?? PROGRAM_ID;
  return new TransactionInstruction({
    programId,
    keys: [w(p.delegation), r(p.wallet), w(p.tokenAccount), w(p.rentPayer), r(p.tokenProgram), r(eventAuthority(programId)), r(programId)],
    data: Buffer.from(await discriminator("expire_delegation")),
  });
}

/** Anchor discriminator of an instruction (`global:<name>`), an account (`account:<Name>`) or an event (`event:<Name>`). */
export async function anchorDiscriminator(kind: "global" | "account" | "event", name: string): Promise<Uint8Array> {
  return (await sha256(enc.encode(`${kind}:${name}`))).subarray(0, 8);
}

/** The `Charge` account (state.rs). */
export interface ChargeAccount {
  version: number;
  wallet: PublicKey;
  mint: PublicKey;
  amount: bigint;
  reference: PublicKey;
  labelHash: Uint8Array;
  createdAt: number;
  /** 0 owner, 1 agent, 2 session. */
  creatorKind: number;
  creator: PublicKey;
  rentPayer: PublicKey;
  bump: number;
}

/** The `ChargeSession` account (state.rs). */
export interface ChargeSessionAccount {
  wallet: PublicKey;
  sessionKey: Uint8Array;
  passkey: Uint8Array;
  expiresAt: number;
  nonce: bigint;
  rentPayer: PublicKey;
  bump: number;
}

class Reader {
  private o = 0;
  private readonly d: Uint8Array;
  constructor(d: Uint8Array) {
    this.d = d;
  }
  take(n: number): Uint8Array {
    if (this.o + n > this.d.length) throw new Error("account data too short");
    const out = this.d.subarray(this.o, this.o + n);
    this.o += n;
    return out;
  }
  u8(): number {
    return this.take(1)[0]!;
  }
  u64(): bigint {
    const b = this.take(8);
    return new DataView(b.buffer, b.byteOffset, 8).getBigUint64(0, true);
  }
  i64(): bigint {
    const b = this.take(8);
    return new DataView(b.buffer, b.byteOffset, 8).getBigInt64(0, true);
  }
  pubkey(): PublicKey {
    return new PublicKey(this.take(32));
  }
}

/** Decodes a `Charge` account's data (discriminator checked by the caller). */
export function decodeChargeAccount(data: Uint8Array): ChargeAccount {
  const r = new Reader(data.subarray(8));
  return {
    version: r.u8(),
    wallet: r.pubkey(),
    mint: r.pubkey(),
    amount: r.u64(),
    reference: r.pubkey(),
    labelHash: Uint8Array.from(r.take(32)),
    createdAt: Number(r.i64()),
    creatorKind: r.u8(),
    creator: r.pubkey(),
    rentPayer: r.pubkey(),
    bump: r.u8(),
  };
}

/** Decodes a `ChargeSession` account's data (discriminator checked by the caller). */
export function decodeChargeSessionAccount(data: Uint8Array): ChargeSessionAccount {
  const r = new Reader(data.subarray(8));
  return {
    wallet: r.pubkey(),
    sessionKey: Uint8Array.from(r.take(33)),
    passkey: Uint8Array.from(r.take(33)),
    expiresAt: Number(r.i64()),
    nonce: r.u64(),
    rentPayer: r.pubkey(),
    bump: r.u8(),
  };
}

/** ChargePaid / ChargeRevoked as emitted (events.rs). */
export type ChargeClosedEvent =
  | {
      kind: "paid";
      charge: PublicKey;
      wallet: PublicKey;
      reference: PublicKey;
      mint: PublicKey;
      amount: bigint;
      labelHash: Uint8Array;
      payer: PublicKey;
      source: PublicKey;
      destination: PublicKey;
      /** 0 direct (pay_charge), 1 owner (execute), 2 agent. */
      path: number;
      createdAt: number;
      paidAt: number;
    }
  | {
      kind: "revoked";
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

/** Decodes an event body (after its 8-byte discriminator) of ChargePaid or ChargeRevoked. */
export function decodeChargeClosedEvent(kind: "paid" | "revoked", body: Uint8Array): ChargeClosedEvent {
  const r = new Reader(body);
  const head = { charge: r.pubkey(), wallet: r.pubkey(), reference: r.pubkey(), mint: r.pubkey(), amount: r.u64(), labelHash: Uint8Array.from(r.take(32)) };
  if (kind === "paid") {
    return { kind, ...head, payer: r.pubkey(), source: r.pubkey(), destination: r.pubkey(), path: r.u8(), createdAt: Number(r.i64()), paidAt: Number(r.i64()) };
  }
  return { kind, ...head, byKind: r.u8(), by: r.pubkey(), revokedAt: Number(r.i64()) };
}

/** The `Delegation` account (state.rs). */
export interface DelegationAccount {
  version: number;
  wallet: PublicKey;
  tokenAccount: PublicKey;
  mint: PublicKey;
  delegate: PublicKey;
  amount: bigint;
  expiresAt: number;
  approvedAt: number;
  rentPayer: PublicKey;
  bump: number;
}

/** Decodes a `Delegation` account's data (discriminator checked by the caller). */
export function decodeDelegationAccount(data: Uint8Array): DelegationAccount {
  const r = new Reader(data.subarray(8));
  return {
    version: r.u8(),
    wallet: r.pubkey(),
    tokenAccount: r.pubkey(),
    mint: r.pubkey(),
    delegate: r.pubkey(),
    amount: r.u64(),
    expiresAt: Number(r.i64()),
    approvedAt: Number(r.i64()),
    rentPayer: r.pubkey(),
    bump: r.u8(),
  };
}
