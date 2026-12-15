// What the fee relayer is willing to pay for. Pure checks (plus one account
// lookup), so they can be unit tested. The relayer then rebuilds the
// transaction with itself as fee payer; it never signs anything else.
//
// Accepted instructions, nothing else:
//   - ComputeBudget SetComputeUnitLimit / SetComputeUnitPrice (bounded, at most one each);
//   - exactly one secp256r1 precompile with 1..=4 inline signatures (one per
//     approving passkey; required by, and only with, execute);
//   - exactly one niara_wallet instruction: create_wallet, execute, a charges session's
//     create_charge / revoke_charge (the relayer is payer and signer; the session key's signature is
//     the one secp256r1 signature, which the program checks; an agent pays for itself), or
//     expire_delegation (permissionless: no signer at all, the relayer only pays the fee; the
//     program refuses it before the delegation's expiry and refunds the record's rent to its payer);
//   - Associated Token Account CreateIdempotent whose owner is a niara_wallet
//     wallet (an existing one, or the one created earlier in this transaction).
// The only signer allowed anywhere is the relayer, and only in the payer slot.
import { PublicKey, SystemProgram, SYSVAR_INSTRUCTIONS_PUBKEY, type TransactionInstruction } from "@solana/web3.js";
import { ATA_PROGRAM_ID, COMPUTE_BUDGET_PROGRAM_ID } from "../config.ts";
import { ACTION_KINDS, CHARGE_RENT_KINDS, DEVICE_RENT_KINDS, DISC, RENT_PAYING_KINDS } from "../accounts.ts";
import { equalBytes } from "../bytes.ts";
import { associatedTokenAddress, isTokenProgram } from "../spl.ts";
import { PROGRAM_ID, SECP256R1_PROGRAM_ID, agentPda, configPda, eventAuthority, walletPda } from "../niara.ts";

export const MAX_INSTRUCTIONS = 6;
export const MAX_COMPUTE_UNITS = 1_400_000;
export const MAX_MICRO_LAMPORTS = 100_000;
export const MAX_ATA_CREATES = 2;

export class RelayRejected extends Error {
  readonly code: string;
  readonly status: number;
  logs?: string[];
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

type PlanKind = "create_wallet" | "execute" | "create_charge" | "revoke_charge" | "expire_delegation";

export interface RelayPlan {
  kind: PlanKind;
  /** The niara wallet this transaction is for. */
  wallet: PublicKey;
  /** execute only: WalletAction variant name. */
  action?: (typeof ACTION_KINDS)[number];
  /** The relayer pays rent for a new alias, agent policy or delegation record (daily capped). */
  rentPaying: boolean;
  /** The relayer pays for the device history's growth: add or remove a device (daily capped separately). */
  deviceRent: boolean;
  /** The relayer pays rent for a charge or a charges session, refunded when it closes (daily capped separately). */
  chargeRent: boolean;
  instructions: TransactionInstruction[];
}

export interface PolicyContext {
  relayer: PublicKey;
  /** True if the account exists, is owned by niara_wallet and is a Wallet. */
  isNiaraWallet: (key: PublicKey) => Promise<boolean>;
}

const reject = (code: string, message: string) => {
  throw new RelayRejected(code, message);
};

function noSigners(ix: TransactionInstruction, what: string, from = 0) {
  ix.keys.slice(from).forEach((k) => {
    if (k.isSigner) reject("unexpected-signer", `${what}: only the relayer may sign, as fee payer`);
  });
}

function expectPayer(ix: TransactionInstruction, relayer: PublicKey, what: string) {
  const k = ix.keys[0];
  if (!k || !k.pubkey.equals(relayer) || !k.isSigner || !k.isWritable) {
    reject("bad-payer", `${what}: the first account must be the relayer (signer, writable)`);
  }
}

function expectKey(ix: TransactionInstruction, i: number, key: PublicKey, writable: boolean, what: string) {
  const k = ix.keys[i];
  if (!k || !k.pubkey.equals(key) || k.isWritable !== writable || k.isSigner) {
    reject("bad-accounts", `${what}: account ${i} must be ${key.toBase58()}${writable ? " (writable)" : ""}`);
  }
}

function checkComputeBudget(ix: TransactionInstruction, seen: Set<number>) {
  if (ix.keys.length !== 0) reject("bad-compute-budget", "ComputeBudget takes no accounts");
  const d = ix.data;
  const tag = d[0];
  if (tag === 2 && d.length === 5) {
    if (d.readUInt32LE(1) > MAX_COMPUTE_UNITS) reject("bad-compute-budget", "compute unit limit too high");
  } else if (tag === 3 && d.length === 9) {
    if (d.readBigUInt64LE(1) > BigInt(MAX_MICRO_LAMPORTS)) reject("bad-compute-budget", "compute unit price too high");
  } else {
    reject("bad-compute-budget", "only SetComputeUnitLimit and SetComputeUnitPrice are accepted");
  }
  if (seen.has(tag!)) reject("bad-compute-budget", "duplicate ComputeBudget instruction");
  seen.add(tag!);
}

export const MAX_PRECOMPILE_SIGNATURES = 4;

function checkPrecompile(ix: TransactionInstruction): number {
  if (ix.keys.length !== 0) reject("bad-precompile", "secp256r1 takes no accounts");
  const d = ix.data;
  // 1..=4 signatures (one per approving passkey), all data inline
  // (instruction index u16::MAX); the program re-checks all of this.
  const n = d[0] ?? 0;
  if (n < 1 || n > MAX_PRECOMPILE_SIGNATURES) reject("bad-precompile", `secp256r1 instruction must carry 1 to ${MAX_PRECOMPILE_SIGNATURES} signatures`);
  // Each signature needs its offsets, key and signature; messages may be shared. A passkey's
  // message is >= 69 bytes, a charges session key's is its 32-byte payload hash.
  if (d.length < 2 + n * (14 + 33 + 64) + 32 || d.length > 1100) reject("bad-precompile", "malformed secp256r1 instruction");
  for (let i = 0; i < n; i++) {
    const base = 2 + 14 * i; // signature, public key and message instruction indices
    for (const field of [2, 6, 12]) {
      if (d.readUInt16LE(base + field) !== 0xffff) reject("bad-precompile", "secp256r1 data must be inline");
    }
  }
  return n;
}

/** create_charge / revoke_charge in session mode: the relayer pays and signs, nothing else signs. */
function checkSessionCharge(ix: TransactionInstruction, relayer: PublicKey, kind: "create_charge" | "revoke_charge"): PublicKey {
  const create = kind === "create_charge";
  if (ix.keys.length !== (create ? 12 : 10)) reject("bad-charge", `malformed ${kind}`);
  if (create) {
    if (ix.data.length !== 8 + 8 + 32) reject("bad-charge", "malformed create_charge");
    expectPayer(ix, relayer, kind);
  }
  // The signer (create: after the payer) is the relayer: an agent signs and pays for itself.
  const signerAt = create ? 1 : 0;
  const signer = ix.keys[signerAt]!;
  if (!signer.pubkey.equals(relayer) || !signer.isSigner) reject("bad-charge", `${kind}: only a charges session's request is relayed`);
  noSigners(ix, kind, signerAt + 1);
  const at = signerAt + 1;
  expectKey(ix, at, configPda(), false, kind);
  const wallet = ix.keys[at + 1]!;
  if (wallet.isWritable) reject("bad-accounts", `${kind}: wallet must be read-only`);
  const tail = ix.keys.slice(-4);
  const [sysvar, last2, authority, program] = [tail[0]!, tail[1]!, tail[2]!, tail[3]!];
  if (create) {
    // ..., instructions sysvar, system program, event authority, program
    if (!sysvar.pubkey.equals(SYSVAR_INSTRUCTIONS_PUBKEY) || !last2.pubkey.equals(SystemProgram.programId)) reject("bad-accounts", `${kind}: sysvar and system program`);
  } else {
    // ..., reference, instructions sysvar, event authority, program
    if (!last2.pubkey.equals(SYSVAR_INSTRUCTIONS_PUBKEY)) reject("bad-accounts", `${kind}: instructions sysvar`);
  }
  if (!authority.pubkey.equals(eventAuthority()) || !program.pubkey.equals(PROGRAM_ID)) reject("bad-accounts", `${kind}: event authority and program`);
  return wallet.pubkey;
}

/** expire_delegation: [delegation (w), wallet, token account (w), rent payer (w), token program, event authority, program]. */
function checkExpireDelegation(ix: TransactionInstruction): PublicKey {
  if (ix.keys.length !== 7 || ix.data.length !== 8) reject("bad-expire-delegation", "malformed expire_delegation");
  noSigners(ix, "expire_delegation");
  const [record, wallet, token, rentPayer, tokenProgram, authority, program] = ix.keys as [AccountMetaLike, ...AccountMetaLike[]];
  if (!record.isWritable || !token!.isWritable || !rentPayer!.isWritable) reject("bad-accounts", "expire_delegation: record, token account and rent payer are writable");
  if (wallet!.isWritable) reject("bad-accounts", "expire_delegation: wallet must be read-only");
  if (!isTokenProgram(tokenProgram!.pubkey)) reject("bad-accounts", "expire_delegation: unknown token program");
  if (!authority!.pubkey.equals(eventAuthority()) || !program!.pubkey.equals(PROGRAM_ID)) reject("bad-accounts", "expire_delegation: event authority and program");
  return wallet!.pubkey;
}

type AccountMetaLike = { pubkey: PublicKey; isSigner: boolean; isWritable: boolean };

/** What an agent may propose (execute_proposal; the program refuses anything else, ProposalNotAllowed). */
const PROPOSABLE: readonly string[] = ["transferSol", "transferToken", "updateAgentLimits"];

export async function planRelay(ixs: TransactionInstruction[], ctx: PolicyContext): Promise<RelayPlan> {
  if (ixs.length === 0) reject("empty", "no instructions");
  if (ixs.length > MAX_INSTRUCTIONS) reject("too-many-instructions", `at most ${MAX_INSTRUCTIONS} instructions`);

  const budget = new Set<number>();
  let precompiles = 0;
  let precompileSignatures = 0;
  let niara: { index: number; kind: PlanKind; wallet: PublicKey; variant?: number } | null = null;
  const atas: { index: number; owner: PublicKey }[] = [];

  for (const [index, ix] of ixs.entries()) {
    const pid = ix.programId;
    if (pid.equals(COMPUTE_BUDGET_PROGRAM_ID)) {
      checkComputeBudget(ix, budget);
    } else if (pid.equals(SECP256R1_PROGRAM_ID)) {
      precompileSignatures = checkPrecompile(ix);
      precompiles++;
    } else if (pid.equals(PROGRAM_ID)) {
      if (niara) reject("too-many-wallet-instructions", "one niara_wallet instruction per transaction");
      const disc = ix.data.subarray(0, 8);
      if (equalBytes(disc, DISC.ixCreateWallet)) {
        if (ix.data.length !== 8 + 33 + 32 || ix.keys.length !== 3) reject("bad-create-wallet", "malformed create_wallet");
        expectPayer(ix, ctx.relayer, "create_wallet");
        const wallet = await walletPda(Uint8Array.from(ix.data.subarray(8, 41)));
        expectKey(ix, 1, wallet, true, "create_wallet");
        expectKey(ix, 2, SystemProgram.programId, false, "create_wallet");
        niara = { index, kind: "create_wallet", wallet };
      } else if (equalBytes(disc, DISC.ixExecute)) {
        if (ix.keys.length < 5) reject("bad-execute", "malformed execute");
        expectPayer(ix, ctx.relayer, "execute");
        expectKey(ix, 1, configPda(), false, "execute");
        const walletKey = ix.keys[2]!;
        if (walletKey.isSigner || !walletKey.isWritable) reject("bad-accounts", "execute: wallet must be writable");
        expectKey(ix, 3, SYSVAR_INSTRUCTIONS_PUBKEY, false, "execute");
        expectKey(ix, 4, SystemProgram.programId, false, "execute");
        noSigners(ix, "execute", 1);
        const variant = ix.data[8];
        if (variant === undefined || variant >= ACTION_KINDS.length) reject("bad-execute", "unknown action");
        niara = { index, kind: "execute", wallet: walletKey.pubkey, variant };
      } else if (equalBytes(disc, DISC.ixExecuteProposal)) {
        // W7j: an owner action an agent proposed. Same accounts as execute, then the agent's policy
        // (read-only, the PDA of this wallet and the agent named in the first argument); relayed as an
        // owner request ("execute") of the same action.
        if (ix.keys.length < 6 || ix.data.length < 8 + 32 + 1) reject("bad-execute", "malformed execute_proposal");
        expectPayer(ix, ctx.relayer, "execute_proposal");
        expectKey(ix, 1, configPda(), false, "execute_proposal");
        const walletKey = ix.keys[2]!;
        if (walletKey.isSigner || !walletKey.isWritable) reject("bad-accounts", "execute_proposal: wallet must be writable");
        expectKey(ix, 3, SYSVAR_INSTRUCTIONS_PUBKEY, false, "execute_proposal");
        expectKey(ix, 4, SystemProgram.programId, false, "execute_proposal");
        const agent = new PublicKey(ix.data.subarray(8, 40));
        expectKey(ix, 5, agentPda(walletKey.pubkey, agent), false, "execute_proposal");
        noSigners(ix, "execute_proposal", 1);
        const variant = ix.data[40];
        if (variant === undefined || !PROPOSABLE.includes(ACTION_KINDS[variant]!)) reject("bad-execute", "execute_proposal: an agent may only propose a payment or a change of its own limits");
        niara = { index, kind: "execute", wallet: walletKey.pubkey, variant };
      } else if (equalBytes(disc, DISC.ixCreateCharge)) {
        niara = { index, kind: "create_charge", wallet: checkSessionCharge(ix, ctx.relayer, "create_charge") };
      } else if (equalBytes(disc, DISC.ixRevokeCharge)) {
        niara = { index, kind: "revoke_charge", wallet: checkSessionCharge(ix, ctx.relayer, "revoke_charge") };
      } else if (equalBytes(disc, DISC.ixExpireDelegation)) {
        niara = { index, kind: "expire_delegation", wallet: checkExpireDelegation(ix) };
      } else {
        reject("instruction-not-allowed", "only create_wallet, execute, execute_proposal, a charges session's create_charge or revoke_charge, and expire_delegation are relayed");
      }
    } else if (pid.equals(ATA_PROGRAM_ID)) {
      if (ix.data.length !== 1 || ix.data[0] !== 1 || ix.keys.length !== 6) {
        reject("bad-ata", "only Associated Token Account CreateIdempotent is accepted");
      }
      expectPayer(ix, ctx.relayer, "create token account");
      noSigners(ix, "create token account", 1);
      const [, ata, owner, mint, system, tokenProgram] = ix.keys as [unknown, ...{ pubkey: PublicKey }[]];
      if (!isTokenProgram(tokenProgram!.pubkey)) reject("bad-ata", "unknown token program");
      if (!system!.pubkey.equals(SystemProgram.programId)) reject("bad-ata", "wrong system program");
      if (!ata!.pubkey.equals(associatedTokenAddress(owner!.pubkey, mint!.pubkey, tokenProgram!.pubkey))) {
        reject("bad-ata", "token account is not the associated address");
      }
      atas.push({ index, owner: owner!.pubkey });
      if (atas.length > MAX_ATA_CREATES) reject("bad-ata", `at most ${MAX_ATA_CREATES} token accounts per transaction`);
    } else {
      reject("program-not-allowed", `program ${pid.toBase58()} is not relayed`);
    }
  }

  if (!niara) reject("no-wallet-instruction", "a create_wallet or execute instruction is required");
  const plan = niara!;
  if (plan.kind === "execute" && precompiles !== 1) reject("bad-precompile", "execute needs exactly one secp256r1 instruction");
  if (plan.kind === "create_wallet" && precompiles !== 0) reject("bad-precompile", "create_wallet takes no secp256r1 instruction");
  if ((plan.kind === "create_charge" || plan.kind === "revoke_charge") && (precompiles !== 1 || precompileSignatures !== 1)) {
    reject("bad-precompile", `${plan.kind}: exactly one secp256r1 instruction with the session key's one signature`);
  }
  if (plan.kind === "revoke_charge" && atas.length > 0) reject("bad-ata", "revoke_charge creates no token account");
  if (plan.kind === "expire_delegation" && (precompiles !== 0 || atas.length > 0)) reject("bad-expire-delegation", "expire_delegation goes alone");

  if (plan.kind !== "create_wallet" && !(await ctx.isNiaraWallet(plan.wallet))) {
    reject("not-a-wallet", `${plan.kind}: the wallet account is not a niara_wallet wallet`);
  }
  for (const a of atas) {
    const isNew = plan.kind === "create_wallet" && a.owner.equals(plan.wallet);
    if (isNew) {
      if (a.index < plan.index) reject("bad-ata", "create the wallet before its token account");
    } else if (!(await ctx.isNiaraWallet(a.owner))) {
      reject("bad-ata", "token accounts are only created for niara_wallet wallets");
    }
  }

  const variant = plan.variant;
  return {
    kind: plan.kind,
    wallet: plan.wallet,
    action: variant === undefined ? undefined : ACTION_KINDS[variant],
    rentPaying: variant !== undefined && RENT_PAYING_KINDS.includes(variant),
    deviceRent: variant !== undefined && DEVICE_RENT_KINDS.includes(variant),
    chargeRent: plan.kind === "create_charge" || (variant !== undefined && CHARGE_RENT_KINDS.includes(variant)),
    instructions: ixs,
  };
}
