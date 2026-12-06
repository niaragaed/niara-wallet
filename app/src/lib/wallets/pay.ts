// Paying /c/<reference> from a connected wallet. Every path is the same:
//   POST /api/pay {account} -> the unsigned pay_charge transaction /api/pay builds
//   -> the page checks it pays exactly this charge from this account (pay-shape.ts), never edits it
//   -> the wallet signs and sends it (signAndSendTransaction), or signs it and the page sends those
//      exact bytes through /api/rpc, which only accepts a charge payment of that shape.
// The page never builds a transaction. The live status (chain polling) then shows Paid.
import { PublicKey, Transaction } from "@solana/web3.js";
import { checkPayAnswer } from "../pay-shape.ts";

/** Wallet Standard chain the payment is made on: the server only works against devnet. */
export const PAY_CHAIN = "solana:devnet" as const;

export type PayErrorCode =
  | "rejected" // the payer said no in the wallet
  | "already-paid"
  | "cancelled"
  | "not-payable" // not an open charge, or the link does not match it
  | "no-token" // the payer has no account of the charge's currency
  | "insufficient-token"
  | "wrong-network" // wallet on another cluster (mainnet), or the transaction failed preflight there
  | "unsupported" // the wallet cannot sign this transaction
  | "tampered" // /api/pay's answer or the signed bytes are not this charge's payment
  | "unavailable" // server or RPC down
  | "failed";

export class PayError extends Error {
  readonly code: PayErrorCode;
  constructor(code: PayErrorCode, message: string) {
    super(message);
    this.name = "PayError";
    this.code = code;
  }
}

/** The charge the page read on the chain (and the browser read again). */
export interface PayTarget {
  /** The /api/pay URL of this charge (the Solana Pay transaction request link, without "solana:"). */
  endpoint: string;
  amount: bigint;
  reference: PublicKey;
}

const API_ERRORS: Record<string, PayErrorCode> = {
  "charge-cancelled": "cancelled",
  "not-a-charge": "not-payable",
  "charge-mismatch": "not-payable",
  "charge-old": "not-payable",
  "no-token": "no-token",
  "insufficient-token": "insufficient-token",
  "bad-account": "not-payable",
};

/** The transaction request URL from a solana: link (Solana Pay: the link is the encoded https URL). */
export function endpointOf(solanaPayUrl: string): string {
  const rest = solanaPayUrl.replace(/^solana:/, "");
  return /^https?%3A/i.test(rest) ? decodeURIComponent(rest) : rest;
}

/** POST /api/pay {account}; the unsigned transaction, checked against the charge. */
export async function requestPayment(target: PayTarget, account: PublicKey, fetcher: typeof fetch = fetch): Promise<Transaction> {
  let res: Response;
  try {
    res = await fetcher(target.endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account: account.toBase58() }),
      cache: "no-store",
    });
  } catch {
    throw new PayError("unavailable", "could not reach the payment server");
  }
  const body = (await res.json().catch(() => null)) as { transaction?: unknown; error?: unknown; message?: unknown } | null;
  if (!res.ok || typeof body?.transaction !== "string") {
    const message = typeof body?.message === "string" ? body.message : `payment server answered ${res.status}`;
    if (res.status === 409 && typeof body?.error === "string" && /already|paid|pago/i.test(body.error)) throw new PayError("already-paid", message);
    const code = typeof body?.error === "string" ? API_ERRORS[body.error] : undefined;
    throw new PayError(code ?? (res.status >= 500 ? "unavailable" : "failed"), message);
  }
  const tx = Transaction.from(Buffer.from(body.transaction, "base64"));
  const why = checkPayAnswer(tx, { account, amount: target.amount, reference: target.reference });
  if (why) throw new PayError("tampered", why);
  return tx;
}

/** A signed transaction must carry exactly the message the page handed over. */
export function sameMessage(unsigned: Transaction, signed: Transaction): boolean {
  return unsigned.serializeMessage().equals(signed.serializeMessage());
}

/** Turns a wallet's thrown error into a code the page explains in plain words. */
export function classifyWalletError(e: unknown): PayError {
  if (e instanceof PayError) return e;
  const err = e as { code?: unknown; name?: unknown; message?: unknown } | null;
  const text = `${String(err?.name ?? "")} ${String(err?.message ?? e ?? "")}`;
  if (err?.code === 4001 || /reject|denied|declin|cancel|closed|user abort|0x6985/i.test(text)) return new PayError("rejected", "the wallet did not approve");
  if (/blockhash not found|cluster|network|genesis|mainnet/i.test(text)) return new PayError("wrong-network", "the wallet is on another network");
  if (/insufficient|0x1\b|no record of a prior credit/i.test(text)) return new PayError("insufficient-token", "not enough funds for this payment");
  if (/AlreadyPaid|already/i.test(text)) return new PayError("already-paid", "this charge is already paid");
  if (/not supported|unsupported|version/i.test(text)) return new PayError("unsupported", "this wallet cannot sign this payment");
  return new PayError("failed", text.trim().slice(0, 200) || "the wallet failed");
}

/** Sends signed bytes through /api/rpc (it accepts only a charge payment of /api/pay's shape). */
export async function sendSigned(signed: Transaction, send: (raw: Buffer) => Promise<string>): Promise<string> {
  try {
    return await send(signed.serialize());
  } catch (e) {
    throw classifyWalletError(e);
  }
}

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** Base58 of a transaction signature (how Solana writes signatures). */
export function signatureToString(sig: Uint8Array): string {
  let n = 0n;
  for (const b of sig) n = (n << 8n) | BigInt(b);
  let out = "";
  while (n > 0n) {
    out = B58[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of sig) {
    if (b !== 0) break;
    out = "1" + out;
  }
  return out;
}
