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
/** Chain tag of the devnet deployment (stored in Config, part of every signed payload). */
export const DEVNET_CHAIN_TAG = "solana:devnet";
export const MAX_CHAIN_TAG_LEN = 32;
export const MAX_RELYING_PARTIES = 4;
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
  | { kind: "setPolicy"; threshold: number; solDailyAllowance: bigint; allowances: DailyAllowance[] };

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
  }
  return w.finish();
}

// ------------------------------------------------------------------ approval policy

/** The wallet fields that decide how many approvals an action needs. */
export interface ApprovalPolicy {
  /** Number of passkeys on the wallet. */
  passkeys: number;
  approvalThreshold: number;
  /** UTC day (unix / 86400) the spent counters refer to. */
  dayIndex: bigint;
  solDailyAllowance: bigint;
  solSpentToday: bigint;
  allowances: { mint: PublicKey; amount: bigint; spentToday: bigint }[];
}

/** Actions that always need the approval threshold (mirrors WalletAction::required_approvals). */
const PROTECTED_KINDS: readonly WalletAction["kind"][] = ["approve", "addPasskey", "removePasskey", "addAgent", "updateAgentLimits", "revokeAgent", "setPolicy"];

/** Today's single-approval allowance and what is left of it, for SOL (`mint` null) or a token. */
export function allowanceLeft(p: ApprovalPolicy, mint: PublicKey | null, nowSec: number): { allowance: bigint; spent: bigint; left: bigint } {
  const sameDay = p.dayIndex === BigInt(Math.floor(nowSec / 86_400));
  let allowance = 0n;
  let spent = 0n;
  if (mint === null) {
    allowance = p.solDailyAllowance;
    spent = p.solSpentToday;
  } else {
    const a = p.allowances.find((x) => x.mint.equals(mint));
    if (a) [allowance, spent] = [a.amount, a.spentToday];
  }
  if (!sameDay) spent = 0n;
  return { allowance, spent, left: allowance > spent ? allowance - spent : 0n };
}

/**
 * Distinct passkeys `a` needs on a wallet with policy `p` at `nowSec`,
 * exactly as the program decides it: protected actions need the threshold,
 * a transfer needs it when it does not fit in today's allowance of its
 * asset, everything else needs one. Threshold 1: always one.
 */
export function requiredApprovals(p: ApprovalPolicy, a: WalletAction, nowSec = Math.floor(Date.now() / 1000)): number {
  const threshold = Math.max(1, p.approvalThreshold);
  if (threshold === 1) return 1;
  if (PROTECTED_KINDS.includes(a.kind)) return threshold;
  if (a.kind === "transferSol") return a.lamports <= allowanceLeft(p, null, nowSec).left ? 1 : threshold;
  if (a.kind === "transferToken") return a.amount <= allowanceLeft(p, a.mint, nowSec).left ? 1 : threshold;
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
): Promise<Uint8Array> {
  const actionBytes = encodeAction(action);
  const data = new Writer()
    .bytes(EXECUTE_DOMAIN)
    .string(validateChainTag(chainTag))
    .pubkey(programId)
    .pubkey(wallet)
    .vecBytes(actionBytes)
    .u64(nonce)
    .i64(expiresAt)
    .finish();
  return sha256(data);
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
  /** transferToken / approve / revoke: SPL Token or Token-2022 program. */
  tokenProgram?: PublicKey;
  /** approve: mint of the token account. */
  mint?: PublicKey;
  /** releaseAlias: who paid the alias rent (gets it back). */
  rentPayer?: PublicKey;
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
    case "revoke":
      return [w(a.tokenAccount), r(need(acc.tokenProgram, "tokenProgram"))];
    case "addPasskey":
    case "removePasskey":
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

/** Same rule as the program: 1..=4 pairs, origins 1..=96 bytes and unique. */
export function validateRelyingParties(rps: readonly RelyingParty[]): readonly RelyingParty[] {
  if (rps.length < 1 || rps.length > MAX_RELYING_PARTIES) throw new Error("1 to 4 relying parties");
  const seen = new Set<string>();
  for (const rp of rps) {
    const len = enc.encode(rp.origin).length;
    if (len < 1 || len > MAX_ORIGIN_LEN) throw new Error(`origin length: ${rp.origin}`);
    if (seen.has(rp.origin)) throw new Error(`duplicate origin: ${rp.origin}`);
    if (rp.rpIdHash.length !== 32) throw new Error("rpIdHash must be 32 bytes");
    seen.add(rp.origin);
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

/** Admin only: replaces the relying parties and sets the admin. */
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
    keys: [{ pubkey: p.admin, isSigner: true, isWritable: false }, w(configPda(programId))],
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
}): Promise<TransactionInstruction> {
  const programId = p.programId ?? PROGRAM_ID;
  if (p.clientData.length < 1 || p.clientData.length > MAX_ASSERTIONS) throw new Error(`1 to ${MAX_ASSERTIONS} assertions`);
  const data = new Writer()
    .bytes(await discriminator("execute"))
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
