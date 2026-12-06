// Solana Pay transaction requests for on-chain charges in the allowlisted currencies
// (currencies.ts; https://docs.solanapay.com/spec#specification-transaction-request):
//
//   solana:<url-encoded https://<app>/api/pay?recipient=&amount=&spl-token=&reference=&label=&message=>
//
// Some wallets (Phantom mobile) cannot build Token-2022 transfers from a
// transfer request; with a transaction request the server builds the exact
// transaction and the payer's wallet only signs it. Shared by the browser
// (Receive, Pay) and the /api/pay route; no server-only imports.
//
// Two steps, because decimals come from the mint account and parsing a link reads nothing:
//   parsePayQuery: the link's text (recipient, an allowlisted spl-token, a plain decimal amount, one
//                  reference, label and message);
//   payParams:     with the decimals read from the mint, the amount in base units, checked against
//                  the currency's limit.
import { PublicKey } from "@solana/web3.js";
import { ChargeAmountError, chargeUnits, currencyOfMint, overLimitText, plainAmount, type Currency } from "./currencies.ts";

export const PAY_PATH = "/api/pay";
/** Production origin; the Pay screen also accepts the app's own origin (development). */
export const PAY_ORIGIN = "https://wallet.niaraglobal.com";
export const MAX_LABEL_LEN = 80;
export const MAX_MESSAGE_LEN = 140;

export class PayRequestError extends Error {
  readonly code: "bad-recipient" | "bad-mint" | "bad-amount" | "bad-reference" | "bad-text" | "bad-account" | "not-a-wallet" | "no-token" | "insufficient-token" | "bad-mint-account" | "already-paid" | "rpc-unavailable" | "charge-cancelled" | "charge-mismatch" | "not-a-charge";
  constructor(code: PayRequestError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

/** A /api/pay link as written: nothing read from the chain yet. */
export interface PayQuery {
  /** A niara_wallet wallet (checked on-chain by the server). */
  recipient: PublicKey;
  /** The link's spl-token: always an allowlisted charge currency. */
  currency: Currency;
  /** Plain decimal in whole units, as in the link. */
  amount: string;
  reference: PublicKey;
  label?: string;
  message?: string;
}

export interface PayParams extends Omit<PayQuery, "amount"> {
  /** Decimals of the mint, read from the mint account. */
  decimals: number;
  /** Base units of the mint. */
  amount: bigint;
}

function key(s: string | null, code: PayRequestError["code"], what: string): PublicKey {
  if (!s) throw new PayRequestError(code, `${what} is missing`);
  try {
    const k = new PublicKey(s);
    if (k.toBase58() !== s) throw new Error();
    return k;
  } catch {
    throw new PayRequestError(code, `${what} is not a valid address`);
  }
}

function text(v: string | null, max: number, what: string): string | undefined {
  if (v === null || v === "") return undefined;
  if (v.length > max || /[\u0000-\u001f\u007f]/.test(v)) throw new PayRequestError("bad-text", `${what}: at most ${max} printable characters`);
  return v;
}

/** Validates the query of a /api/pay URL. Throws PayRequestError. */
export function parsePayQuery(q: URLSearchParams): PayQuery {
  const recipient = key(q.get("recipient"), "bad-recipient", "recipient");
  const mint = key(q.get("spl-token"), "bad-mint", "spl-token");
  const currency = currencyOfMint(mint);
  if (!currency) throw new PayRequestError("bad-mint", "this token cannot be charged: it is not one of the accepted currencies");
  const amount = q.get("amount") ?? "";
  if (!/^\d{1,12}(\.\d{1,18})?$/.test(amount)) throw new PayRequestError("bad-amount", "amount: a plain decimal number");
  if (!/[1-9]/.test(amount)) throw new PayRequestError("bad-amount", "amount must be above 0");
  if (overLimitText(amount, currency)) throw new PayRequestError("bad-amount", `amount must be at most the ${currency.code} limit`);
  const refs = q.getAll("reference");
  if (refs.length !== 1) throw new PayRequestError("bad-reference", "exactly one reference is required");
  const reference = key(refs[0]!, "bad-reference", "reference");
  return { recipient, currency, amount, reference, label: text(q.get("label"), MAX_LABEL_LEN, "label"), message: text(q.get("message"), MAX_MESSAGE_LEN, "message") };
}

/** The query with the mint's decimals: the amount in base units, within the currency's limit. Throws PayRequestError. */
export function payParams(q: PayQuery, decimals: number): PayParams {
  try {
    return { ...q, decimals, amount: chargeUnits(q.amount, q.currency, decimals) };
  } catch (e) {
    if (e instanceof ChargeAmountError) throw new PayRequestError("bad-amount", e.message);
    throw e;
  }
}

/** The https link (not yet wrapped in solana:). */
export function payLink(origin: string, p: PayParams): string {
  const q = new URLSearchParams();
  q.set("recipient", p.recipient.toBase58());
  q.set("amount", plainAmount(p.amount, p.decimals));
  q.set("spl-token", p.currency.mint.toBase58());
  q.set("reference", p.reference.toBase58());
  if (p.label) q.set("label", p.label);
  if (p.message) q.set("message", p.message);
  return `${origin.replace(/\/$/, "")}${PAY_PATH}?${q.toString()}`;
}

/** solana:<url-encoded link>, as the spec requires for links with a query. */
export function encodeTransactionRequest(origin: string, p: PayParams): string {
  return `solana:${encodeURIComponent(payLink(origin, p))}`;
}

/**
 * The https link inside a solana: transaction request, or null if the URL is
 * not one. Accepts both the encoded form and a raw https link after solana:.
 */
export function transactionRequestLink(input: string): URL | null {
  const s = input.trim();
  if (!/^solana:/i.test(s)) return null;
  const rest = s.slice("solana:".length);
  let link: string;
  try {
    link = /^https?%3A/i.test(rest) ? decodeURIComponent(rest) : rest;
  } catch {
    return null;
  }
  if (!/^https?:\/\//i.test(link)) return null;
  try {
    return new URL(link);
  } catch {
    return null;
  }
}

/** True only for this app's own /api/pay on an allowed origin. */
export function isOwnPayLink(u: URL, allowedOrigins: readonly string[]): boolean {
  return allowedOrigins.includes(u.origin) && u.pathname === PAY_PATH && !u.username && !u.password && !u.hash;
}
