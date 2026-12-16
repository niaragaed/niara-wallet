// The trading allowance (E4b task B; exchange decisions W5, W7; wallet D3, DL2, DL3): one standing
// SPL delegation per mint to the Exchange's settlement vault authority, granted with the existing
// ApproveDelegation action. Every passkey-signed order of the wallet on that mint draws on it, and
// the engine sums them (niara-exchange-engine docs/webauthn-intent-spec.md §7).
//
// - Delegate: the cluster's compiled "exchange" settlement authority (client SETTLEMENT_AUTHORITIES,
//   mirroring the program's delegation.rs; devnet 84kn8YgJXxTVSRkBuNXLtxmeHDUiBMSSVzfgqzGmuu8U).
// - Amount: chosen by the user, per mint, in the mint's own decimals.
// - Expiry: 7 days by default, 30 at most (DL2; the program refuses more).
// - Outside the daily allowance and every agent's limits (DL3): a delegate spends through the token
//   program directly.
// - Renewal: the same ApproveDelegation again (the program renews the record of the same token
//   account); offered from RENEW_WINDOW_SEC before the expiry. Revocation needs one device.
import type { PublicKey } from "@solana/web3.js";
import type { WalletDelegation } from "./delegations.ts";
import { MAX_DELEGATION_SEC, settlementAuthorities, type SettlementAuthority } from "./niara.ts";

export const ALLOWANCE_DEFAULT_DAYS = 7;
export const ALLOWANCE_MAX_DAYS = MAX_DELEGATION_SEC / 86_400;
/** The renewal banner shows from 48 hours before the expiry (and after it, until renewed or ended). */
export const RENEW_WINDOW_SEC = 48 * 3600;
/**
 * Subtracted from the chosen expiry when signing: the program checks `expires_at <= now + 30 days`
 * at the time the transaction lands, which is a little after the passkey signs.
 */
export const EXPIRY_MARGIN_SEC = 60;

/** The Exchange's settlement authority on the cluster of `chainTag`, or null if none is compiled in. */
export function exchangeDelegate(chainTag: string): SettlementAuthority | null {
  return settlementAuthorities(chainTag).find((a) => a.service === "exchange") ?? null;
}

/** Whole days 1..30 typed by the user, or null. */
export function parseAllowanceDays(text: string): number | null {
  const s = text.trim();
  if (!/^\d{1,2}$/.test(s)) return null;
  const n = Number(s);
  return n >= 1 && n <= ALLOWANCE_MAX_DAYS ? n : null;
}

/** The expiry to sign for `days` from `nowSec` (chain.ts expiryBaseSec: always inside the program's 30-day bound). */
export function allowanceExpiresAt(nowSec: number, days: number): bigint {
  return BigInt(nowSec + days * 86_400 - EXPIRY_MARGIN_SEC);
}

/** Within the renewal window, or already expired. */
export function needsRenewal(expiresAt: number, nowSec: number): boolean {
  return expiresAt - nowSec <= RENEW_WINDOW_SEC;
}

/** The wallet's trading allowances: its delegation records to `delegate`, soonest expiry first. */
export function tradingAllowances(list: readonly WalletDelegation[], delegate: PublicKey): WalletDelegation[] {
  return list.filter((d) => d.record.delegate.equals(delegate)).sort((a, b) => a.record.expiresAt - b.record.expiresAt);
}

/** The allowances to offer for renewal: still set on-chain (active or expired) and inside the window. */
export function allowancesToRenew(list: readonly WalletDelegation[], delegate: PublicKey, nowSec: number): WalletDelegation[] {
  return tradingAllowances(list, delegate).filter((d) => d.status !== "ended" && needsRenewal(d.record.expiresAt, nowSec));
}
