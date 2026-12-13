// What /api/rpc lets through for sendTransaction: ONE thing, a charge payment exactly as /api/pay
// builds it, signed by its payer. Pure (no I/O) except checkChargeOnChain, which reads one account.
// Every check, in order:
//   1. base64 that round-trips, at most 1232 bytes (Solana's packet limit), a legacy transaction
//      whose re-serialization is byte-identical (no trailing bytes);
//   2. exactly one signature, by the fee payer, valid (the payer is the only signer);
//   3. instructions: up to two leading ComputeBudget instructions (SetComputeUnitLimit <= 400,000
//      units, SetComputeUnitPrice <= 500,000 micro-lamports per unit: at most 0.0002 SOL of
//      priority fee), each at most once, nothing else of that program; then the idempotent
//      create of the recipient's token account (ATA program, data [1]); then pay_charge
//      (niara_wallet program, discriminator + u64); nothing after it;
//   4. accounts: the create's payer is the fee payer, its mint is in the charge allowlist
//      (currencies.ts: every allowlisted mint passes, nothing else does), its token program is
//      Token or Token-2022, its account is the recipient's ATA; pay_charge's payer is the fee payer
//      and the only signer, its charge is the PDA of (recipient, reference), its mint is the same
//      mint, source is the payer's ATA, destination the recipient's ATA, and the program, event
//      authority and token program are the real ones;
//   5. (on chain, checkChargeOnChain) the mint account's owner is the token program the
//      transaction names (read, never assumed), and the charge account exists, is open, and its
//      mint, amount and rent payer are the ones the transaction carries.
import { PublicKey, SystemProgram, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { ATA_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "../config.ts";
import { NotAMintError, isChargeMint, readMintMeta } from "../currencies.ts";
import { chargePda, eventAuthority, PROGRAM_ID } from "../niara.ts";
import { associatedTokenAddress } from "../spl.ts";
import { payChargeAmount, payChargeShape } from "../pay-shape.ts";
import { readCharge, type ChargeSource } from "../charge-chain.ts";

export const MAX_SEND_TX_BYTES = 1232;
export const COMPUTE_BUDGET_PROGRAM_ID = new PublicKey("ComputeBudget111111111111111111111111111111");
/** SetComputeUnitLimit units: a charge payment needs well under this. */
export const MAX_COMPUTE_UNIT_LIMIT = 400_000;
/** SetComputeUnitPrice, micro-lamports per unit: with the unit cap, at most 200,000 lamports (0.0002 SOL). */
export const MAX_COMPUTE_UNIT_PRICE = 500_000n;

/** What a validated charge payment names. */
export interface PaySend {
  payer: PublicKey;
  wallet: PublicKey;
  reference: PublicKey;
  charge: PublicKey;
  /** An allowlisted charge mint. */
  mint: PublicKey;
  /** The token program the transaction names; checked against the mint account's owner on chain. */
  tokenProgram: PublicKey;
  amount: bigint;
  rentPayer: PublicKey;
  /** The payer's signature (hex): the transaction's id, so a repeat of the same signed bytes is recognized. */
  signature: string;
}

export type Inspected = { ok: true; send: PaySend } | { ok: false; why: string };

const NOT_A_PAYMENT = "only a charge payment can be sent";
const no = (why: string): Inspected => ({ ok: false, why });

/** Splits the leading ComputeBudget instructions (within the caps) from the payment. Null why = fine. */
function splitComputeBudget(ixs: TransactionInstruction[]): { rest: TransactionInstruction[] } | { why: string } {
  let i = 0;
  let limit = false;
  let price = false;
  for (; i < ixs.length && ixs[i]!.programId.equals(COMPUTE_BUDGET_PROGRAM_ID); i++) {
    const { data, keys } = ixs[i]!;
    if (keys.length !== 0) return { why: "a compute budget instruction takes no accounts" };
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (data[0] === 2 && data.length === 5 && !limit) {
      if (view.getUint32(1, true) > MAX_COMPUTE_UNIT_LIMIT) return { why: `the compute unit limit is capped at ${MAX_COMPUTE_UNIT_LIMIT}` };
      limit = true;
    } else if (data[0] === 3 && data.length === 9 && !price) {
      if (view.getBigUint64(1, true) > MAX_COMPUTE_UNIT_PRICE) return { why: `the priority fee is capped at ${MAX_COMPUTE_UNIT_PRICE} micro-lamports per unit` };
      price = true;
    } else {
      return { why: "only SetComputeUnitLimit and SetComputeUnitPrice, once each, are accepted" };
    }
  }
  return { rest: ixs.slice(i) };
}

/** Steps 1 to 4 for a base64 transaction. */
export function inspectPaySend(base64: unknown): Inspected {
  if (typeof base64 !== "string" || base64.length === 0) return no("sendTransaction takes a base64 transaction");
  const raw = Buffer.from(base64, "base64");
  if (raw.toString("base64") !== base64) return no("sendTransaction takes canonical base64");
  if (raw.length > MAX_SEND_TX_BYTES) return no(`a transaction is at most ${MAX_SEND_TX_BYTES} bytes`);
  let tx: Transaction;
  try {
    tx = Transaction.from(raw);
  } catch {
    return no("sendTransaction takes a legacy transaction");
  }
  if (!tx.feePayer) return no("a charge payment names its payer");
  if (!tx.serialize({ requireAllSignatures: false, verifySignatures: false }).equals(raw)) return no("the transaction has bytes that are not part of it");
  if (tx.signatures.length !== 1 || !tx.signatures[0]!.publicKey.equals(tx.feePayer)) return no("only the payer signs a charge payment");
  if (!tx.verifySignatures(true)) return no("the charge payment is not signed by its payer");

  const split = splitComputeBudget(tx.instructions);
  if ("why" in split) return no(split.why);
  const payer = tx.feePayer;
  const body = { feePayer: payer, instructions: split.rest };
  const why = payChargeShape(body);
  if (why) return no(why === "the payer must be the fee payer" || why === "a charge payment names its payer" ? why : NOT_A_PAYMENT);

  const [create, pay] = split.rest as [TransactionInstruction, TransactionInstruction];
  if (create.keys.length !== 6 || pay.keys.length !== 10) return no(NOT_A_PAYMENT);
  const tokenProgram = create.keys[5]!.pubkey;
  if (!tokenProgram.equals(TOKEN_PROGRAM_ID) && !tokenProgram.equals(TOKEN_2022_PROGRAM_ID)) return no("the token program is not a token program");
  const wallet = create.keys[2]!.pubkey;
  const reference = pay.keys[6]!.pubkey;
  const mint = create.keys[3]!.pubkey;
  if (!isChargeMint(mint)) return no("the token is not one of the accepted charge currencies");
  const destination = associatedTokenAddress(wallet, mint, tokenProgram);
  const accounts: [PublicKey, PublicKey][] = [
    [create.keys[0]!.pubkey, payer],
    [create.keys[1]!.pubkey, destination],
    [create.keys[4]!.pubkey, SystemProgram.programId],
    [pay.keys[0]!.pubkey, payer],
    [pay.keys[1]!.pubkey, chargePda(wallet, reference)],
    [pay.keys[3]!.pubkey, mint],
    [pay.keys[4]!.pubkey, associatedTokenAddress(payer, mint, tokenProgram)],
    [pay.keys[5]!.pubkey, destination],
    [pay.keys[7]!.pubkey, tokenProgram],
    [pay.keys[8]!.pubkey, eventAuthority()],
    [pay.keys[9]!.pubkey, PROGRAM_ID],
  ];
  if (accounts.some(([got, want]) => !got.equals(want))) return no("the accounts are not those of this charge payment");
  if (!create.programId.equals(ATA_PROGRAM_ID) || pay.keys.some((k, i) => k.isSigner !== (i === 0))) return no(NOT_A_PAYMENT);

  const amount = payChargeAmount(body as unknown as Transaction);
  const signature = Buffer.from(tx.signatures[0]!.signature!).toString("hex");
  return { ok: true, send: { payer, wallet, reference, charge: pay.keys[1]!.pubkey, mint, tokenProgram, amount, rentPayer: pay.keys[2]!.pubkey, signature } };
}

export type OnChain = { ok: true } | { ok: false; status: 409 | 400; message: string };

/** Step 5. Throws when the RPC fails (the caller answers 503: a send is never forwarded unchecked). */
export async function checkChargeOnChain(chain: Pick<ChargeSource, "getAccountInfo">, send: PaySend): Promise<OnChain> {
  if (!isChargeMint(send.mint)) return { ok: false, status: 400, message: "The token is not one of the accepted charge currencies" };
  let tokenProgram: PublicKey;
  try {
    tokenProgram = (await readMintMeta(chain, send.mint)).tokenProgram;
  } catch (e) {
    // Not a mint of either token program is a refusal; an RPC failure is thrown on (503).
    if (e instanceof NotAMintError) return { ok: false, status: 400, message: "The charge token's mint was not found on this cluster" };
    throw e;
  }
  if (!tokenProgram.equals(send.tokenProgram)) return { ok: false, status: 400, message: "The token program is not the one that owns the mint" };
  const charge = await readCharge(chain, send.wallet, send.reference);
  if (!charge) return { ok: false, status: 409, message: "This is not an open charge: it is paid, cancelled or does not exist" };
  if (!charge.mint.equals(send.mint) || charge.amount !== send.amount || !charge.rentPayer.equals(send.rentPayer)) {
    return { ok: false, status: 400, message: "The payment does not match the open charge (mint, amount or rent payer)" };
  }
  return { ok: true };
}
