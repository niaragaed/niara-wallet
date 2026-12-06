// What the model passes to `pay`: a target (solana: URL, payment-key alias or address), an amount and an
// optional asset. Everything here is pure; resolving an alias needs the chain and lives in chain.ts.
import { PublicKey } from "@solana/web3.js";
import { parseSolanaPayUrl, SolanaPayError, type TransferRequest } from "../../app/src/lib/solana-pay.ts";
import { chargeCurrencies, currencyOfCode, defaultCurrency } from "../../app/src/lib/currencies.ts";

export class TargetError extends Error {}

export type Target =
  | { kind: "address"; recipient: PublicKey }
  | { kind: "alias"; handle: string }
  | { kind: "url"; request: TransferRequest };

const ALIAS = /^[A-Za-z0-9._-]{3,32}$/;

function asKey(s: string): PublicKey | null {
  try {
    const k = new PublicKey(s);
    return k.toBase58() === s ? k : null;
  } catch {
    return null;
  }
}

/**
 * A `solana:` Solana Pay transfer URL, a Niara charge link (a transaction request to `payOrigins`'
 * /api/pay, read as the charge it pays), a wallet/token-owner address, or a payment key (alias, "@" optional).
 */
export function parseTarget(input: string, payOrigins: readonly string[] = []): Target {
  const s = input.trim();
  if (s === "") throw new TargetError("target is empty");
  if (s.length > 1024) throw new TargetError("target is too long");
  if (/^solana:/i.test(s)) {
    let request: TransferRequest;
    try {
      request = parseSolanaPayUrl(s, payOrigins);
    } catch (e) {
      if (e instanceof SolanaPayError && e.code === "transaction-request") {
        throw new TargetError("transaction-request links (solana:https://...) are only supported from the Niara app (its charge links); other ones are not");
      }
      throw new TargetError(`invalid solana: URL (${e instanceof Error ? e.message : "unreadable"})`);
    }
    if (request.references.length > 1) throw new TargetError("links with more than one reference are not supported");
    return { kind: "url", request };
  }
  const address = asKey(s);
  if (address) return { kind: "address", recipient: address };
  const handle = s.replace(/^@/, "");
  if (ALIAS.test(handle)) return { kind: "alias", handle: handle.toLowerCase() };
  throw new TargetError("target must be a solana: URL, a payment key (alias) or a wallet address");
}

export type Asset = { kind: "sol" } | { kind: "token"; mint: PublicKey };

export function sameAsset(a: Asset, b: Asset): boolean {
  return a.kind === "sol" ? b.kind === "sol" : b.kind === "token" && a.mint.equals(b.mint);
}

const CODES = () => chargeCurrencies().map((c) => c.code).join(", ");

/** "SOL", the code of an allowlisted currency ("USDT", "USDC", ..., app/src/lib/currencies.ts) or a mint address. */
export function parseAsset(input: string): Asset {
  const s = input.trim();
  if (/^sol$/i.test(s)) return { kind: "sol" };
  const listed = currencyOfCode(s);
  if (listed) return { kind: "token", mint: listed.mint };
  const mint = asKey(s);
  if (!mint) throw new TargetError(`mint must be "SOL", one of ${CODES()}, or a token mint address`);
  return { kind: "token", mint };
}

/** Plain decimal, no sign or exponent: "5", "0.25". Canonical form drops redundant zeros. */
export function normalizeAmount(input: string | number): string {
  const s = (typeof input === "number" ? String(input) : input).trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new TargetError("amount must be a plain positive decimal number such as 5 or 0.25");
  const [whole = "0", frac = ""] = s.split(".");
  const w = whole.replace(/^0+(?=\d)/, "");
  const f = frac.replace(/0+$/, "");
  return f ? `${w}.${f}` : w;
}

export interface PaymentIntent {
  target: Target;
  /** Canonical decimal string in whole units of `asset`. */
  amount: string;
  asset: Asset;
  /** Solana Pay reference from the link, if any. */
  reference: PublicKey | null;
}

/**
 * Combines the `pay` arguments. A link is never trusted over the explicit arguments: an amount or
 * asset in the link that disagrees with what the model passed (and the user confirmed) is an error.
 * Without an explicit asset, a plain alias or address means USDT (the default currency) and a link means what the link says
 * (no spl-token = SOL, per the Solana Pay spec).
 */
export function buildIntent(p: { target: string; amount: string | number; mint?: string }, payOrigins: readonly string[] = []): PaymentIntent {
  const target = parseTarget(p.target, payOrigins);
  const amount = normalizeAmount(p.amount);
  const explicit = p.mint !== undefined && p.mint.trim() !== "" ? parseAsset(p.mint) : null;
  let asset: Asset;
  let reference: PublicKey | null = null;
  if (target.kind === "url") {
    const req = target.request;
    if (req.amount !== undefined && normalizeAmount(req.amount) !== amount) {
      throw new TargetError(`the link asks for ${normalizeAmount(req.amount)} but the amount argument is ${amount}; confirm the amount with the user`);
    }
    const fromLink: Asset = req.splToken ? { kind: "token", mint: req.splToken } : { kind: "sol" };
    if (explicit && !sameAsset(explicit, fromLink)) {
      throw new TargetError("the mint argument does not match the asset in the link");
    }
    asset = fromLink;
    reference = req.references[0] ?? null;
  } else {
    asset = explicit ?? { kind: "token", mint: defaultCurrency().mint };
  }
  return { target, amount, asset, reference };
}
