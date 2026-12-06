// Builds the transaction a Solana Pay transaction request returns for an on-chain charge
// (docs/program-v2-spec.md §15.6). Pure apart from reads through the given connection (no
// server-only import), so it is tested against a local validator.
//
// The transaction, paid and signed by the payer (`account`) only:
//   1. Associated Token Account CreateIdempotent for the recipient wallet
//      (a no-op when it exists; otherwise the payer pays its rent);
//   2. niara_wallet pay_charge: checks the charge account is open and that the amount, the mint and
//      the recipient match exactly, transfer_checked from the payer's token account to the
//      wallet's, and closes the charge (rent back to whoever created it), all in one instruction.
//      The reference is a read-only account of it, so watching the reference finds the payment.
// A second payment fails in the program: the charge account no longer exists. Nothing is built
// for a reference that is not an open on-chain charge: no plain transfer is ever offered for a
// charge (a plain transfer to the wallet is a deposit, never a charge payment).
// No memo: the charge message is returned as the response `message`.
import { PublicKey, Transaction, type Connection } from "@solana/web3.js";
import { DISC, isWalletSize } from "../accounts.ts";
import { equalBytes } from "../bytes.ts";
import { PROGRAM_ID, payChargeIx } from "../niara.ts";
import { chargeState, readCharge } from "../charge-chain.ts";
import { formatUnits } from "../units.ts";
import { readMintMeta, type MintMeta } from "../currencies.ts";
import { PayRequestError, payParams, type PayParams, type PayQuery } from "../pay-request.ts";
import { associatedTokenAddress, createAtaIdempotentIx, decodeTokenAccount } from "../spl.ts";

/** True if `key` is an existing niara_wallet Wallet account (a PDA of the program). */
export async function isWalletAccount(connection: Connection, key: PublicKey): Promise<boolean> {
  const info = await connection.getAccountInfo(key);
  return !!info && info.owner.equals(PROGRAM_ID) && isWalletSize(info.data.length) && equalBytes(info.data.subarray(0, 8), DISC.wallet);
}

export function parseAccount(v: unknown): PublicKey {
  if (typeof v !== "string") throw new PayRequestError("bad-account", "account is missing");
  let k: PublicKey;
  try {
    k = new PublicKey(v);
  } catch {
    throw new PayRequestError("bad-account", "account is not a valid address");
  }
  if (k.toBase58() !== v || !PublicKey.isOnCurve(k.toBytes())) {
    throw new PayRequestError("bad-account", "account must be a wallet that can sign");
  }
  return k;
}

/** The optional Solana Pay `message` of the POST response, which wallets show to the payer. */
export function payMessage(p: PayParams): string {
  const base = `Paying ${formatUnits(p.amount, p.decimals)} ${p.currency.code} to Niara Wallet`;
  const note = p.message ?? p.label;
  return note ? `${base}: ${note}` : base;
}

export interface BuiltPayment {
  /** base64 of the unsigned, serialized legacy transaction. */
  transaction: string;
  message: string;
}

export const ALREADY_PAID = "This charge has already been paid.";
export const CHARGE_CANCELLED = "Charge cancelled: the owner cancelled this charge. Do not pay it. / Cobrança cancelada: o dono cancelou esta cobrança. Não pague.";
export const NOT_A_CHARGE = "This is not an open charge of this wallet. Do not pay it; ask for a new charge. / Esta não é uma cobrança aberta desta carteira. Não pague; peça uma nova cobrança.";
export const CHARGE_MISMATCH = "This link does not match the charge (amount or token). Do not pay it. / Este link não confere com a cobrança (valor ou token). Não pague.";

/**
 * The open on-chain charge this request names, matching it exactly; otherwise throws: already paid,
 * cancelled, not a charge, or a link whose amount or token is not the charge's. Fails closed: an
 * RPC failure throws "rpc-unavailable".
 */
export async function openChargeFor(connection: Connection, p: PayParams) {
  try {
    const open = await readCharge(connection, p.recipient, p.reference);
    if (open) {
      if (open.amount !== p.amount || !open.mint.equals(p.currency.mint)) throw new PayRequestError("charge-mismatch", CHARGE_MISMATCH);
      return open;
    }
    const s = await chargeState(connection, p.recipient, p.reference);
    if (s.state === "paid") throw new PayRequestError("already-paid", ALREADY_PAID);
    if (s.state === "revoked") throw new PayRequestError("charge-cancelled", CHARGE_CANCELLED);
  } catch (e) {
    if (e instanceof PayRequestError) throw e;
    console.error("pay: could not read the charge", e);
    throw new PayRequestError("rpc-unavailable", "Could not check this charge; try again in a moment.");
  }
  throw new PayRequestError("not-a-charge", NOT_A_CHARGE);
}

/** The mint of an allowlisted currency, read from the chain: decimals and token program (its owner). */
export async function chargeMint(connection: Connection, q: Pick<PayQuery, "currency">): Promise<MintMeta> {
  try {
    return await readMintMeta(connection, q.currency.mint);
  } catch (e) {
    console.error("pay: could not read the mint", e);
    throw new PayRequestError("bad-mint-account", `the ${q.currency.code} mint was not found on this cluster`);
  }
}

/**
 * The unsigned pay_charge transaction for the charge a /api/pay link names. The amount is read with
 * the mint's own decimals and the token program is the mint account's owner (SPL Token or
 * Token-2022), both from the chain.
 */
export async function buildPayTransaction(connection: Connection, q: PayQuery, payer: PublicKey): Promise<BuiltPayment> {
  if (payer.equals(q.recipient)) throw new PayRequestError("bad-account", "the payer cannot pay itself");
  const [mint, recipientOk] = await Promise.all([chargeMint(connection, q), isWalletAccount(connection, q.recipient)]);
  if (!recipientOk) throw new PayRequestError("not-a-wallet", "the recipient is not a Niara wallet");
  const p: PayParams = payParams(q, mint.decimals);
  const { tokenProgram } = mint;
  const charge = await openChargeFor(connection, p);
  const source = associatedTokenAddress(payer, p.currency.mint, tokenProgram);
  const destination = associatedTokenAddress(p.recipient, p.currency.mint, tokenProgram);

  const sourceInfo = await connection.getAccountInfo(source);
  if (!sourceInfo) throw new PayRequestError("no-token", `this wallet has no ${p.currency.code}`);
  const balance = decodeTokenAccount(sourceInfo.data).amount;
  if (balance < p.amount) throw new PayRequestError("insufficient-token", `not enough ${p.currency.code} in this wallet`);

  const pay = await payChargeIx({
    payer,
    wallet: p.recipient,
    reference: p.reference,
    rentPayer: charge.rentPayer,
    mint: p.currency.mint,
    source,
    destination,
    tokenProgram,
    amount: p.amount,
  });

  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const tx = new Transaction({ feePayer: payer, blockhash, lastValidBlockHeight });
  tx.add(createAtaIdempotentIx({ payer, owner: p.recipient, mint: p.currency.mint, tokenProgram }), pay);
  const transaction = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
  return { transaction, message: payMessage(p) };
}
