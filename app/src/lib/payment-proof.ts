// "Was this charge (or approval) paid?" — one rule used everywhere: /api/pay, /approve, /a/<id>
// (through /api/short/used), /cosign, Pay, Receive, the charges list and the MCP check_payment.
//
// A reference is public (it is in the QR and the link), so a transaction that merely lists it
// proves nothing: anyone can send a cheap transaction that includes the reference. As in Solana
// Pay's validateTransfer, a payment counts only if a SUCCESSFUL transaction
//   1. lists the reference among its account keys, and
//   2. credits exactly the expected amount of the expected asset to the expected recipient
//      account: for a token, the recipient's associated token account for that mint (balance
//      change from preTokenBalances to postTokenBalances, which also covers a transferChecked
//      made by the Niara program through CPI), held by the expected token program (the mint
//      account's owner, SPL Token or Token-2022: the caller reads it, never assumes it); for SOL,
//      the recipient's lamports.
// A charge is never proven here: it is paid only by pay_charge, and its state comes from the chain
// (charge-chain.ts), whose mint the readers check against the charge allowlist (currencies.ts).
// A successful transaction that lists the reference but does not meet 2 is reported as
// "reference used, payment not valid" and never as paid. Failed transactions are ignored.
//
// Fails closed: an RPC failure throws, and callers must not allow the payment.
import { PublicKey, type VersionedTransactionResponse } from "@solana/web3.js";
import { associatedTokenAddress } from "./spl.ts";

/** Newest signatures looked at (a later failed attempt must not hide an earlier payment). */
export const REFERENCE_LOOKUP_LIMIT = 20;

export type ExpectedAsset = { kind: "sol" } | { kind: "token"; mint: PublicKey; tokenProgram: PublicKey };

export interface ExpectedPayment {
  reference: PublicKey;
  /** The wallet that must be credited (for a token: the owner of the associated token account). */
  recipient: PublicKey;
  asset: ExpectedAsset;
  /** Base units. `null` only for a link that fixes no amount: then any positive credit counts. */
  amount: bigint | null;
}

export interface PaymentFound {
  signature: string;
  amount: bigint;
  /** Who paid, when the balances show it (the account debited by at least the amount). */
  from: PublicKey | null;
  blockTime: number | null;
}

export type PaymentVerdict =
  | { state: "unpaid" }
  /** `payments` oldest first; `signature` is the first valid payment. */
  | { state: "paid"; signature: string; payments: PaymentFound[]; invalid: string[] }
  /** The reference was used by successful transactions, none of which is a valid payment. */
  | { state: "invalid"; invalid: string[] };

/** The part of web3.js `Connection` this check needs (tests pass a fake). */
export interface PaymentSource {
  getSignaturesForAddress(
    address: PublicKey,
    options: { limit: number },
    commitment: "confirmed",
  ): Promise<readonly { signature: string; err: unknown }[]>;
  getTransaction(
    signature: string,
    options: { maxSupportedTransactionVersion: 0; commitment: "confirmed" },
  ): Promise<VersionedTransactionResponse | null>;
}

type TxLike = Pick<VersionedTransactionResponse, "meta" | "transaction" | "blockTime">;

/** All account keys in message order: static keys, then loaded writable, then loaded read-only. */
function accountKeys(tx: TxLike): PublicKey[] {
  const msg = tx.transaction.message as unknown as { staticAccountKeys?: PublicKey[]; accountKeys?: PublicKey[] };
  const statics = msg.staticAccountKeys ?? msg.accountKeys ?? [];
  const loaded = tx.meta?.loadedAddresses;
  return [...statics, ...(loaded?.writable ?? []), ...(loaded?.readonly ?? [])].map((k) => new PublicKey(k));
}

/**
 * What this one transaction validly paid, or null. Pure: no RPC. null when the transaction
 * failed, does not list the reference, or does not credit exactly the expected amount of the
 * expected asset to the expected account.
 */
export function validPayment(tx: TxLike, exp: ExpectedPayment): Omit<PaymentFound, "signature"> | null {
  const meta = tx.meta;
  if (!meta || meta.err) return null;
  const keys = accountKeys(tx);
  if (!keys.some((k) => k.equals(exp.reference))) return null;
  const ok = (credited: bigint) => credited > 0n && (exp.amount === null || credited === exp.amount);
  const blockTime = tx.blockTime ?? null;

  if (exp.asset.kind === "sol") {
    const i = keys.findIndex((k) => k.equals(exp.recipient));
    if (i < 0) return null;
    const credited = BigInt(meta.postBalances[i] ?? 0) - BigInt(meta.preBalances[i] ?? 0);
    if (!ok(credited)) return null;
    const j = keys.findIndex((_, n) => n !== i && BigInt(meta.preBalances[n] ?? 0) - BigInt(meta.postBalances[n] ?? 0) >= credited);
    return { amount: credited, from: j >= 0 ? keys[j]! : null, blockTime };
  }

  const mint = exp.asset.mint.toBase58();
  const ata = associatedTokenAddress(exp.recipient, exp.asset.mint, exp.asset.tokenProgram);
  const i = keys.findIndex((k) => k.equals(ata));
  if (i < 0) return null;
  const amountAt = (list: typeof meta.preTokenBalances, n: number) =>
    BigInt(list?.find((b) => b.accountIndex === n && b.mint === mint)?.uiTokenAmount.amount ?? "0");
  const post = meta.postTokenBalances?.find((b) => b.accountIndex === i && b.mint === mint);
  if (!post) return null;
  // The balance names its token program: it must be the mint's (an account of the other program is not this asset).
  if (post.programId !== undefined && post.programId !== exp.asset.tokenProgram.toBase58()) return null;
  const credited = amountAt(meta.postTokenBalances, i) - amountAt(meta.preTokenBalances, i);
  if (!ok(credited)) return null;
  const debited = (meta.preTokenBalances ?? []).find(
    (b) => b.mint === mint && b.accountIndex !== i && BigInt(b.uiTokenAmount.amount) - amountAt(meta.postTokenBalances, b.accountIndex) >= credited,
  );
  return { amount: credited, from: debited?.owner ? new PublicKey(debited.owner) : null, blockTime };
}

/** Looks at the newest REFERENCE_LOOKUP_LIMIT signatures of the reference. Throws when the RPC fails. */
export async function verifyPayment(source: PaymentSource, exp: ExpectedPayment): Promise<PaymentVerdict> {
  const sigs = await source.getSignaturesForAddress(exp.reference, { limit: REFERENCE_LOOKUP_LIMIT }, "confirmed");
  const ok = sigs.filter((s) => s.err === null || s.err === undefined).reverse(); // oldest first
  const payments: PaymentFound[] = [];
  const invalid: string[] = [];
  for (const s of ok) {
    const tx = await source.getTransaction(s.signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
    // Listed but not readable yet: do not decide on partial data.
    if (!tx) throw new Error(`transaction ${s.signature} is not available yet`);
    const p = validPayment(tx, exp);
    if (p) payments.push({ signature: s.signature, ...p });
    else invalid.push(s.signature);
  }
  if (payments.length > 0) return { state: "paid", signature: payments[0]!.signature, payments, invalid };
  if (invalid.length > 0) return { state: "invalid", invalid };
  return { state: "unpaid" };
}

type TransferLike =
  | { kind: "transferSol"; recipient: PublicKey; lamports: bigint; reference?: PublicKey | null }
  | { kind: "transferToken"; mint: PublicKey; recipient: PublicKey; amount: bigint; reference?: PublicKey | null };

/**
 * What a Niara transfer action (an agent's proposal, a /cosign request) must have paid. null when
 * the action carries no reference. A token needs its mint's program (SPL Token or Token-2022).
 */
export function expectedForTransfer(a: TransferLike, tokenProgram: PublicKey | null): ExpectedPayment | null {
  if (!a.reference) return null;
  if (a.kind === "transferSol") return { reference: a.reference, recipient: a.recipient, asset: { kind: "sol" }, amount: a.lamports };
  if (!tokenProgram) throw new Error("the token program of the mint is required");
  return { reference: a.reference, recipient: a.recipient, asset: { kind: "token", mint: a.mint, tokenProgram }, amount: a.amount };
}
