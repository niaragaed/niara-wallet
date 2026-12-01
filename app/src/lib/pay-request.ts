// Solana Pay transaction requests for test-USDT charges
// (https://docs.solanapay.com/spec#specification-transaction-request):
//
//   solana:<url-encoded https://<app>/api/pay?recipient=&amount=&spl-token=&reference=&label=&message=>
//
// Some wallets (Phantom mobile) cannot build Token-2022 transfers from a
// transfer request; with a transaction request the server builds the exact
// transaction and the payer's wallet only signs it. Shared by the browser
// (Receive, Pay) and the /api/pay route; no server-only imports.
import { PublicKey } from "@solana/web3.js";
import { USDT_DECIMALS, USDT_MINT } from "./config.ts";
import { formatUnits, toBaseUnits } from "./units.ts";

export const PAY_PATH = "/api/pay";
/** Production origin; the Pay screen also accepts the app's own origin (development). */
export const PAY_ORIGIN = "https://wallet.niaraglobal.com";
/** Largest charge the endpoint builds, in whole test USDT. */
export const MAX_PAY_USDT = 10_000n;
export const MAX_LABEL_LEN = 80;
export const MAX_MESSAGE_LEN = 140;

export class PayRequestError extends Error {
  readonly code: "bad-recipient" | "bad-mint" | "bad-amount" | "bad-reference" | "bad-text" | "bad-account" | "not-a-wallet" | "no-usdt" | "insufficient-usdt" | "bad-mint-account" | "already-paid" | "rpc-unavailable" | "charge-cancelled" | "charge-mismatch" | "not-a-charge";
  constructor(code: PayRequestError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export interface PayParams {
  /** A niara_wallet wallet (checked on-chain by the server). */
  recipient: PublicKey;
  /** Base units (6 decimals). */
  amount: bigint;
  reference: PublicKey;
  label?: string;
  message?: string;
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
export function parsePayParams(q: URLSearchParams): PayParams {
  const recipient = key(q.get("recipient"), "bad-recipient", "recipient");
  const mint = key(q.get("spl-token"), "bad-mint", "spl-token");
  if (!mint.equals(USDT_MINT)) throw new PayRequestError("bad-mint", "only the test USDT can be charged this way");
  const raw = q.get("amount") ?? "";
  if (!/^\d{1,12}(\.\d{1,6})?$/.test(raw)) throw new PayRequestError("bad-amount", "amount: a plain decimal with at most 6 decimals");
  const amount = toBaseUnits(raw, USDT_DECIMALS);
  if (amount <= 0n || amount > MAX_PAY_USDT * 10n ** BigInt(USDT_DECIMALS)) {
    throw new PayRequestError("bad-amount", `amount must be above 0 and at most ${MAX_PAY_USDT} USDT`);
  }
  const refs = q.getAll("reference");
  if (refs.length !== 1) throw new PayRequestError("bad-reference", "exactly one reference is required");
  const reference = key(refs[0]!, "bad-reference", "reference");
  return { recipient, amount, reference, label: text(q.get("label"), MAX_LABEL_LEN, "label"), message: text(q.get("message"), MAX_MESSAGE_LEN, "message") };
}

/** The https link (not yet wrapped in solana:). */
export function payLink(origin: string, p: PayParams): string {
  const q = new URLSearchParams();
  q.set("recipient", p.recipient.toBase58());
  q.set("amount", formatUnits(p.amount, USDT_DECIMALS).replace(/,/g, ""));
  q.set("spl-token", USDT_MINT.toBase58());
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
