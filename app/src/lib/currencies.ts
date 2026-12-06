// The charge currencies: ONE allowlist per cluster, and the only place a mint becomes chargeable,
// payable as a charge or shown as a charge currency. Every path reads it: charge creation (the app,
// the MCP connector and its agent), /api/pay, the /api/rpc send policy (rpc/send-policy.ts), the
// payment proof (payment-proof.ts), the /c/ page, the owner's charge screen and the Home balances.
//
// Founder rules (W4):
//   - USDT and USDC are the defaults, shown first; EURC and BRS are also accepted ("Other
//     currencies"). BRLA stays out until its issuer publishes an official Solana mint.
//   - EURCV was removed from Niara (2026-12-06; docs/kyc-kyb-design.md L14). It is in no list here,
//     so nothing offers, creates or pays an EURCV charge. An EURCV charge opened on devnet before
//     the removal still shows in the owner's list as "unsupported currency" and can be revoked, like
//     any charge whose mint is not in the list (the devnet test mint was EPAVUH15…KH8LCiT).
//   - Niara's own fees: USDT preferred, USDC accepted (NIARA_FEE_CURRENCIES).
//   - A plain transfer or an exchange withdrawal is a deposit and never closes a charge: a charge is
//     paid only by pay_charge (the program closes the charge account in the same instruction).
//
// What an entry does NOT hold:
//   - decimals: they come from the mint account (readMintMeta), never from this file;
//   - the token program: it is the mint account's owner (SPL Token or Token-2022), read at every use.
//
// The app serves Solana devnet only (server/env.ts refuses any other genesis), so APP_CLUSTER is
// "devnet". The mainnet entries are data only: copied from each issuer's own page (cited next to
// each), never used on devnet, and a test checks no mainnet mint is in the devnet list.
import { PublicKey } from "@solana/web3.js";
import { decodeMint, isTokenProgram } from "./spl.ts";
import { formatUnits, toBaseUnits } from "./units.ts";

export type Cluster = "devnet" | "mainnet-beta";
export type CurrencyCode = "USDT" | "USDC" | "EURC" | "BRS";
export type Fiat = "USD" | "EUR" | "BRL";

export interface Currency {
  code: CurrencyCode;
  /** The currency it is pegged to: picks the limit and the symbol (US$, €, R$). */
  fiat: Fiat;
  mint: PublicKey;
  /** The token's name in the app. On devnet, a name that cannot pass for the real token. */
  name: string;
  /** USDT and USDC: the defaults, shown first. The others are under "Other currencies". */
  primary: boolean;
  /** Mainnet: the issuer's own page the mint was copied from. Devnet: null. */
  source: string | null;
}

/** Display and picker order: the defaults first. */
export const CURRENCY_ORDER: readonly CurrencyCode[] = ["USDT", "USDC", "EURC", "BRS"];

const FIAT: Record<CurrencyCode, Fiat> = { USDT: "USD", USDC: "USD", EURC: "EUR", BRS: "BRL" };

const entry = (code: CurrencyCode, mint: string, name: string, source: string | null): Currency =>
  Object.freeze({ code, fiat: FIAT[code], mint: new PublicKey(mint), name, primary: code === "USDT" || code === "USDC", source });

/**
 * Devnet: test tokens with no value. USDT is the Exchange's mock USDT (Token-2022). The other three
 * are classic SPL Token mints created 2026-12-05 by scripts/create-test-mints.ts, with the real
 * tokens' decimals and on-chain names "Niara test USDC", "Niara test EURC" and "Niara test BRS";
 * mint authority: the devnet deployer (docs/devnet-deploy.md, "W4 test mints").
 */
const DEVNET: readonly Currency[] = Object.freeze([
  entry("USDT", "8iWQ7VxYrkUv471vEoZ664eLwDzWinPiCJpRvcTUA24y", "USDT (test)", null),
  entry("USDC", "5f6SexDbXjjU27W2ybYhzbp5gZe3tUSntvS8jhu9opmx", "USDC (test)", null),
  entry("EURC", "8oqifgS9dT8iXEG595jHTUuszVSx5kWDyTQkqJVkim2i", "EURC (test)", null),
  entry("BRS", "3H1zXgUGagnDW34hpyQhwZPrYmN1SKN13W5RDQ92T9xy", "BRS (test)", null),
]);

/**
 * Mainnet-beta: DATA ONLY. Each mint copied from the issuer's own page on 2026-12-05.
 */
const MAINNET: readonly Currency[] = Object.freeze([
  // Tether, "Supported Protocols", Solana row.
  entry("USDT", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", "Tether USD", "https://tether.to/en/supported-protocols/"),
  // Circle, "USDC contract addresses", Solana mainnet row.
  entry("USDC", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "USD Coin", "https://developers.circle.com/stablecoins/usdc-contract-addresses"),
  // Circle, "EURC contract addresses", Solana mainnet row.
  entry("EURC", "HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr", "Euro Coin", "https://developers.circle.com/stablecoins/eurc-contract-addresses"),
  // Nora Finance, BRS page, "Official BRS contracts", Solana.
  entry("BRS", "BRSxQRUaGswjLs7ewcH7uXj3r7SgmfKSSLLXyCKHZtUo", "Brazilian Real Stablecoin", "https://www.nora.finance/brs"),
]);

const LISTS: Record<Cluster, readonly Currency[]> = { devnet: DEVNET, "mainnet-beta": MAINNET };


/** The cluster the app and the MCP connector serve (both refuse any other genesis hash). */
export const APP_CLUSTER: Cluster = "devnet";

/** The allowlist of `cluster`, in CURRENCY_ORDER. */
export function chargeCurrencies(cluster: Cluster = APP_CLUSTER): readonly Currency[] {
  const list = LISTS[cluster];
  return CURRENCY_ORDER.flatMap((code) => list.filter((c) => c.code === code));
}

/** The allowlisted currency of `mint`, or null: then it is not chargeable, payable or shown as a charge currency. */
export function currencyOfMint(mint: PublicKey | string, cluster: Cluster = APP_CLUSTER): Currency | null {
  const key = typeof mint === "string" ? mint : mint.toBase58();
  return LISTS[cluster].find((c) => c.mint.toBase58() === key) ?? null;
}

export function isChargeMint(mint: PublicKey | string, cluster: Cluster = APP_CLUSTER): boolean {
  return currencyOfMint(mint, cluster) !== null;
}

/** The currency of `code` ("usdc" works too), or null when the code is not allowlisted on `cluster`. */
export function currencyOfCode(code: string, cluster: Cluster = APP_CLUSTER): Currency | null {
  const c = code.trim().toUpperCase();
  return LISTS[cluster].find((x) => x.code === c) ?? null;
}

/** The default charge currency (USDT). */
export function defaultCurrency(cluster: Cluster = APP_CLUSTER): Currency {
  const c = currencyOfCode("USDT", cluster);
  if (!c) throw new Error(`USDT is not allowlisted on ${cluster}`);
  return c;
}

/** Niara's own fees: USDT preferred, USDC accepted (founder rule). No path charges a Niara fee yet. */
export const NIARA_FEE_CURRENCIES: readonly CurrencyCode[] = ["USDT", "USDC"];

// ------------------------------------------------------------------ limits

/** Default largest charge, in whole units of each currency's own fiat. */
export const DEFAULT_CHARGE_LIMITS: Readonly<Record<Fiat, bigint>> = Object.freeze({ USD: 10_000n, EUR: 9_000n, BRL: 50_000n });

/**
 * Configurable with NEXT_PUBLIC_CHARGE_LIMIT_USD, _EUR and _BRL (whole units; public: the browser
 * checks the same limit before it creates a charge). Written out literally: Next.js inlines only
 * literal process.env.NEXT_PUBLIC_* reads. A value that is not a positive integer is ignored.
 */
function configuredLimit(fiat: Fiat): string | undefined {
  if (typeof process === "undefined" || !process.env) return undefined;
  if (fiat === "USD") return process.env.NEXT_PUBLIC_CHARGE_LIMIT_USD;
  if (fiat === "EUR") return process.env.NEXT_PUBLIC_CHARGE_LIMIT_EUR;
  return process.env.NEXT_PUBLIC_CHARGE_LIMIT_BRL;
}

/** Largest charge in whole units of `fiat`. */
export function chargeLimit(fiat: Fiat, read: (fiat: Fiat) => string | undefined = configuredLimit): bigint {
  const v = read(fiat)?.trim();
  return v && /^[1-9]\d{0,11}$/.test(v) ? BigInt(v) : DEFAULT_CHARGE_LIMITS[fiat];
}

export class ChargeAmountError extends Error {
  readonly code: "bad-amount" | "over-limit";
  constructor(code: ChargeAmountError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * A charge amount typed as a plain decimal, in base units of a mint with `decimals` (read from the
 * mint), checked against the currency's limit. Throws ChargeAmountError.
 */
export function chargeUnits(text: string, currency: Currency, decimals: number, limit = chargeLimit(currency.fiat)): bigint {
  const s = text.trim();
  if (!/^\d{1,12}(\.\d+)?$/.test(s)) throw new ChargeAmountError("bad-amount", "amount: a plain decimal such as 12.5");
  let units: bigint;
  try {
    units = toBaseUnits(s, decimals);
  } catch {
    throw new ChargeAmountError("bad-amount", `amount: at most ${decimals} decimal places for ${currency.code}`);
  }
  checkChargeUnits(units, currency, decimals, limit);
  return units;
}

/**
 * A plain decimal text above the currency's limit (no decimals needed: the whole part decides).
 * Lets a link be refused before its mint is read; chargeUnits checks again with the decimals.
 */
export function overLimitText(text: string, currency: Currency, limit = chargeLimit(currency.fiat)): boolean {
  const [whole = "0", frac = ""] = text.trim().split(".");
  const w = BigInt(whole || "0");
  return w > limit || (w === limit && /[1-9]/.test(frac));
}

/** Above zero and at most the currency's limit. Throws ChargeAmountError. */
export function checkChargeUnits(units: bigint, currency: Currency, decimals: number, limit = chargeLimit(currency.fiat)): void {
  if (units <= 0n) throw new ChargeAmountError("bad-amount", "amount must be above 0");
  if (units > limit * 10n ** BigInt(decimals)) {
    throw new ChargeAmountError("over-limit", `amount must be at most ${limit} ${currency.code}`);
  }
}

// ------------------------------------------------------------------ the mint account

export interface MintMeta {
  mint: PublicKey;
  decimals: number;
  /** The mint account's owner: SPL Token or Token-2022. Never assumed. */
  tokenProgram: PublicKey;
}

/** What a mint reader needs (web3.js Connection, or a fake in tests). */
export interface MintSource {
  getAccountInfo(key: PublicKey, commitment?: "confirmed"): Promise<{ owner: PublicKey; data: Uint8Array } | null>;
}

/** The account is missing or not owned by a token program (an RPC failure is a different error). */
export class NotAMintError extends Error {
  constructor(mint: PublicKey) {
    super(`${mint.toBase58()} is not a token mint on this cluster`);
    this.name = "NotAMintError";
  }
}

/** Decimals and token program from the mint account. Throws NotAMintError when it is not a mint of either token program. */
export async function readMintMeta(source: MintSource, mint: PublicKey): Promise<MintMeta> {
  const info = await source.getAccountInfo(mint, "confirmed");
  if (!info || !isTokenProgram(info.owner)) throw new NotAMintError(mint);
  return { mint, decimals: decodeMint(info.data).decimals, tokenProgram: info.owner };
}

// ------------------------------------------------------------------ display
//
// ONE amount format for the whole app and the MCP connector (E4b task F): agent limits, approval
// links (/approve, /cosign), charges, balances, the trading allowance. An allowlisted currency is
// "<peg symbol> <amount> <ticker>": en "US$ 8.00 USDT", pt "US$ 8,00 USDT", "€ 9,50 EURC",
// "R$ 1.234,00 BRS". The amount has two decimal places, or more when the amount itself has more
// (a payment or a grant is never shown rounded: "US$ 0.000001 USDT"). SOL and tokens outside the
// allowlist have no peg: "1.50 SOL", "2.00 Ab12…yZ9" (never named as a currency).

export type Lang = "en" | "pt";

const SYMBOL: Record<Fiat, string> = { USD: "US$", EUR: "€", BRL: "R$" };

/** US$, € or R$. */
export function fiatSymbol(fiat: Fiat): string {
  return SYMBOL[fiat];
}

/** en "1,234.5" to pt "1.234,5". */
const toLang = (en: string, lang: Lang) => (lang === "pt" ? en.replace(/[.,]/g, (c) => (c === "," ? "." : ",")) : en);

/** The number with at least two decimal places (fewer only when the token has fewer), exact. */
function moneyNumber(units: bigint, decimals: number, lang: Lang): string {
  const [whole, frac = ""] = formatUnits(units, decimals).split(".");
  return toLang(`${whole}.${frac.padEnd(Math.min(2, decimals), "0")}`.replace(/\.$/, ""), lang);
}

/**
 * An allowlisted currency's amount: peg symbol, amount, ticker. en "US$ 1,234.50 USDC",
 * pt "US$ 1.234,50 USDC"; "€ 9,50 EURC" and "R$ 0,000001 BRS" in pt. Exact (no floating point).
 */
export function formatMoney(units: bigint, decimals: number, currency: Pick<Currency, "code" | "fiat">, lang: Lang): string {
  return `${SYMBOL[currency.fiat]} ${moneyNumber(units, decimals, lang)} ${currency.code}`;
}

/** A mint address shortened for display (first 4, last 4). */
const shortMint = (mint: string) => (mint.length > 10 ? `${mint.slice(0, 4)}…${mint.slice(-4)}` : mint);

/**
 * Any amount the app shows, by asset: `mint` null is SOL (9 decimals are the caller's to pass);
 * an allowlisted mint is money (formatMoney); any other mint is the number and its short address.
 */
export function formatAsset(units: bigint, decimals: number, mint: PublicKey | string | null, lang: Lang, cluster: Cluster = APP_CLUSTER): string {
  if (mint === null) return `${moneyNumber(units, decimals, lang)} SOL`;
  const currency = currencyOfMint(mint, cluster);
  if (currency) return formatMoney(units, decimals, currency, lang);
  return `${moneyNumber(units, decimals, lang)} ${shortMint(typeof mint === "string" ? mint : mint.toBase58())}`;
}

/** The number only, in the reader's format: en 1,234.5; pt 1.234,5. Exact (no floating point). */
export function formatAmount(units: bigint, decimals: number, lang: Lang): string {
  return toLang(formatUnits(units, decimals), lang);
}

/** A plain decimal for a URL (no thousands separators): 1234.5. */
export function plainAmount(units: bigint, decimals: number): string {
  return formatUnits(units, decimals).replace(/,/g, "");
}
