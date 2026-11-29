// Builds the transaction a Solana Pay transaction request returns for a
// test-USDT charge. Pure apart from reads through the given connection (no
// server-only import), so it is tested against a local validator.
//
// The transaction, paid and signed by the payer (`account`) only:
//   1. Associated Token Account CreateIdempotent for the recipient wallet
//      (a no-op when it exists; otherwise the payer pays its rent);
//   2. transfer_checked of the exact amount, payer's token account -> the
//      recipient wallet's token account, with the charge reference appended
//      as a read-only non-signer key (Solana Pay's convention, so watching
//      the reference finds the payment).
// No memo: the charge message is returned as the response `message`.
import { PublicKey, Transaction, type Connection } from "@solana/web3.js";
import { DISC, isWalletSize } from "../accounts.ts";
import { equalBytes } from "../bytes.ts";
import { USDT_DECIMALS, USDT_MINT } from "../config.ts";
import { PROGRAM_ID } from "../niara.ts";
import { formatUnits } from "../units.ts";
import { PayRequestError, type PayParams } from "../pay-request.ts";
import { verifyPayment } from "../payment-proof.ts";
import { associatedTokenAddress, createAtaIdempotentIx, decodeMint, decodeTokenAccount, isTokenProgram, transferCheckedIx } from "../spl.ts";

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
  const base = `Paying ${formatUnits(p.amount, USDT_DECIMALS)} USDT to Niara Wallet`;
  const note = p.message ?? p.label;
  return note ? `${base}: ${note}` : base;
}

export interface BuiltPayment {
  /** base64 of the unsigned, serialized legacy transaction. */
  transaction: string;
  message: string;
}

export const ALREADY_PAID = "This charge has already been paid.";

/**
 * Refuses to build a second transaction for a charge that is already paid, by the shared rule
 * (lib/payment-proof.ts): a successful transaction among the reference's newest 20 that credits
 * exactly this amount of test USDT to the recipient's token account. A transaction that only
 * lists the reference does not count, so it cannot block a charge. Fails closed: if the RPC
 * cannot answer, nothing is built. Best effort only: it runs when the transaction is BUILT, so
 * two wallets confirming within seconds can still both pay (see README).
 */
export async function assertChargeUnpaid(connection: Connection, p: PayParams, tokenProgram: PublicKey): Promise<void> {
  let verdict;
  try {
    verdict = await verifyPayment(connection, {
      reference: p.reference,
      recipient: p.recipient,
      asset: { kind: "token", mint: USDT_MINT, tokenProgram },
      amount: p.amount,
    });
  } catch (e) {
    console.error("pay guard: could not check the reference", e);
    throw new PayRequestError("rpc-unavailable", "Could not check whether this charge was already paid; try again in a moment.");
  }
  if (verdict.state === "paid") throw new PayRequestError("already-paid", ALREADY_PAID);
}

export async function buildPayTransaction(connection: Connection, p: PayParams, payer: PublicKey): Promise<BuiltPayment> {
  if (payer.equals(p.recipient)) throw new PayRequestError("bad-account", "the payer cannot pay itself");
  const [mintInfo, recipientOk] = await Promise.all([connection.getAccountInfo(USDT_MINT), isWalletAccount(connection, p.recipient)]);
  if (!recipientOk) throw new PayRequestError("not-a-wallet", "the recipient is not a Niara wallet");
  if (!mintInfo || !isTokenProgram(mintInfo.owner) || decodeMint(mintInfo.data).decimals !== USDT_DECIMALS) {
    throw new PayRequestError("bad-mint-account", "the test USDT mint was not found on this cluster");
  }
  const tokenProgram = mintInfo.owner;
  await assertChargeUnpaid(connection, p, tokenProgram);
  const source = associatedTokenAddress(payer, USDT_MINT, tokenProgram);
  const destination = associatedTokenAddress(p.recipient, USDT_MINT, tokenProgram);

  const sourceInfo = await connection.getAccountInfo(source);
  if (!sourceInfo) throw new PayRequestError("no-usdt", "this wallet has no test USDT");
  const balance = decodeTokenAccount(sourceInfo.data).amount;
  if (balance < p.amount) throw new PayRequestError("insufficient-usdt", "not enough test USDT in this wallet");

  const transfer = transferCheckedIx({ source, mint: USDT_MINT, destination, owner: payer, amount: p.amount, decimals: USDT_DECIMALS, tokenProgram });
  transfer.keys.push({ pubkey: p.reference, isSigner: false, isWritable: false });

  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const tx = new Transaction({ feePayer: payer, blockhash, lastValidBlockHeight });
  tx.add(createAtaIdempotentIx({ payer, owner: p.recipient, mint: USDT_MINT, tokenProgram }), transfer);
  const transaction = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
  return { transaction, message: payMessage(p) };
}
