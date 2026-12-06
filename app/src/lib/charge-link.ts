// What a charge's link /c/<reference> shows (docs/program-v2-spec.md §15.6). Shared by the server
// (src/proxy.ts reads the store and the chain, answers the HTTP status, and hands an open charge to
// the page) and the browser (the page reads the chain again before it shows any pay button).
//
// Every value that is shown or put in a payment request (amount, mint, recipient, reference) comes
// from the on-chain charge account. The store only says which wallet a reference belongs to and
// keeps the label and message, which are shown only when they match the label hash the creator
// committed to on-chain (labelMatches); otherwise they are hidden.
//
// A registered charge is paid only through the transaction request (/api/pay -> pay_charge) or the
// Niara app: the page never offers a transfer link. Charges are in the allowlisted currencies only
// (currencies.ts): an open charge in any other token is not payable here (/api/pay refuses it too).
// The amount is shown with the decimals read from the mint account.
import { PublicKey } from "@solana/web3.js";
import { labelMatches, type ChargeState } from "./charge-chain.ts";
import { isOldCharge, type StoredCharge } from "./charges.ts";
import { currencyOfMint, isChargeMint, type CurrencyCode, type MintMeta } from "./currencies.ts";
import { encodeTransactionRequest } from "./pay-request.ts";
import { fromBase64Url, toBase64Url } from "./bytes.ts";

/** An open, payable charge: everything the page shows and puts in the payment request. */
export interface OpenChargeView {
  kind: "open";
  wallet: string;
  reference: string;
  /** Base units of `mint`, from the charge account. */
  amount: string;
  /** The charge account's mint: always an allowlisted currency. */
  mint: string;
  code: CurrencyCode;
  /** Read from the mint account. */
  decimals: number;
  /** Shown only when they match the on-chain label hash; otherwise null. */
  label: string | null;
  message: string | null;
}

export type ChargeLinkView =
  | OpenChargeView
  | { kind: "paid" | "revoked" | "missing" | "old" | "not-accepted" }
  /** The store or the chain could not be read (fail closed: no page, no request). */
  | { kind: "unavailable" | "store-missing" | "rate-limited" };

export type ChargeLinkKind = ChargeLinkView["kind"];

/** The HTTP status of /c/<reference> for each view. */
export function chargeLinkStatus(kind: ChargeLinkKind): number {
  switch (kind) {
    case "open":
      return 200;
    case "paid":
    case "revoked":
      return 410;
    case "missing":
      return 404;
    case "old":
    case "not-accepted":
      return 409;
    case "rate-limited":
      return 429;
    case "unavailable":
    case "store-missing":
      return 503;
  }
}

export const isReference = (s: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);

/** Reads a mint account (decimals, token program). Throws when the RPC fails or it is not a mint. */
export type MintReader = (mint: PublicKey) => Promise<MintMeta>;

/**
 * The view from the store record and the chain's state of that charge. `stored` null: the
 * reference is not listed. `state` is ignored for an old record (it is never payable).
 */
export async function chargeLinkView(stored: StoredCharge | null, state: ChargeState | null, readMint: MintReader): Promise<ChargeLinkView> {
  if (!stored) return { kind: "missing" };
  if (isOldCharge(stored)) return { kind: "old" };
  if (!state || state.state === "none") return { kind: "missing" };
  if (!state.wallet.equals(new PublicKey(stored.wallet)) || state.reference.toBase58() !== stored.reference) return { kind: "missing" };
  if (state.state === "paid") return { kind: "paid" };
  if (state.state === "revoked") return { kind: "revoked" };
  const currency = currencyOfMint(state.mint);
  if (!currency) return { kind: "not-accepted" };
  const [verified, mint] = await Promise.all([labelMatches(state.labelHash, stored.label, stored.message), readMint(state.mint)]);
  return {
    kind: "open",
    wallet: state.wallet.toBase58(),
    reference: state.reference.toBase58(),
    amount: state.amount.toString(),
    mint: currency.mint.toBase58(),
    code: currency.code,
    decimals: mint.decimals,
    label: verified ? stored.label : null,
    message: verified ? stored.message : null,
  };
}

/**
 * The browser's second read: the view from its own chain state, with the label and message the
 * server verified, checked again against this read's label hash.
 */
export function browserView(server: OpenChargeView, state: ChargeState, readMint: MintReader): Promise<ChargeLinkView> {
  const stored: StoredCharge = { v: 3, reference: server.reference, wallet: server.wallet, label: server.label ?? "", message: server.message ?? "", listedAt: 0, deletedAt: null };
  return chargeLinkView(stored, state, readMint);
}

/** True when two open views ask for the same payment (wallet, reference, mint, amount). */
export function samePayment(a: OpenChargeView, b: OpenChargeView): boolean {
  return a.wallet === b.wallet && a.reference === b.reference && a.mint === b.mint && a.amount === b.amount && a.decimals === b.decimals;
}

/**
 * The origin of a charge's transaction request: PAY_ORIGIN, or this app's own origin when it runs
 * on localhost (development and the local end-to-end tests).
 */
export function payOriginFor(appOrigin: string, payOrigin: string): string {
  try {
    const h = new URL(appOrigin).hostname;
    return h === "localhost" || h === "127.0.0.1" ? appOrigin : payOrigin;
  } catch {
    return payOrigin;
  }
}

/** The solana: transaction request of an open charge (the same string as the owner's QR). */
export function chargeRequest(origin: string, v: OpenChargeView): string {
  return encodeTransactionRequest(origin, {
    recipient: new PublicKey(v.wallet),
    currency: currencyOfMint(v.mint)!,
    decimals: v.decimals,
    amount: BigInt(v.amount),
    reference: new PublicKey(v.reference),
    label: v.label || undefined,
    message: v.message || undefined,
  });
}

// ---------------------------------------------------------------- proxy -> page

/** The request header the proxy hands an open charge to the page in. The proxy drops any value a client sends. */
export const CHARGE_LINK_HEADER = "x-niara-charge-link";

export interface ChargeLinkHandoff {
  view: OpenChargeView;
  /** The recipient's payment key (from the chain), or null. */
  alias: string | null;
}

export function encodeHandoff(h: ChargeLinkHandoff): string {
  return toBase64Url(new TextEncoder().encode(JSON.stringify(h)));
}

/** The handoff, or null when the header is missing or not one. */
export function decodeHandoff(s: string | null): ChargeLinkHandoff | null {
  if (!s || s.length > 4096) return null;
  try {
    const h = JSON.parse(new TextDecoder().decode(fromBase64Url(s))) as ChargeLinkHandoff;
    const v = h?.view;
    const str = (x: unknown) => x === null || typeof x === "string";
    if (v?.kind !== "open" || !isReference(v.reference) || !isReference(v.wallet) || !/^\d{1,20}$/.test(v.amount)) return null;
    if (typeof v.mint !== "string" || !isChargeMint(v.mint) || currencyOfMint(v.mint)!.code !== v.code) return null;
    if (!Number.isInteger(v.decimals) || v.decimals < 0 || v.decimals > 18) return null;
    if (!str(v.label) || !str(v.message) || !str(h.alias)) return null;
    const view: OpenChargeView = { kind: "open", wallet: v.wallet, reference: v.reference, amount: v.amount, mint: v.mint, code: v.code, decimals: v.decimals, label: v.label, message: v.message };
    return { view, alias: h.alias };
  } catch {
    return null;
  }
}
