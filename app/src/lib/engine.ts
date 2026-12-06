// The Niara Exchange engine, as the wallet app reaches it (E4b task C). TESTNET ONLY.
//
// One call today: after a passkey removal is confirmed on-chain, ask the engine to cancel the
// wallet's resting orders signed by that passkey now, instead of at its next sweep:
//   POST {NEXT_PUBLIC_ENGINE_URL}/v1/wallets/{wallet}/passkeys/recheck   (no body, no auth)
// (niara-exchange-engine docs/webauthn-intent-spec.md §6). The engine trusts only the chain, so the
// call carries nothing but the wallet address. Best effort: the engine's sweep (every 30 s by
// default) is the backstop, so a failure is never shown to the user as a problem, and the call is
// retried at most twice.
//
// NEXT_PUBLIC_ENGINE_URL is the name niara-site uses for the same API (https://api.niaraglobal.com
// in production). It must be https:// with no trailing slash; http://localhost and 127.0.0.1 are
// accepted outside production only. Unset or invalid: no call is made.
import type { PublicKey } from "@solana/web3.js";

/** The engine's base URL, or null when it is unset or not an acceptable URL. */
export function engineBaseUrl(raw: string | undefined, production: boolean): string | null {
  const v = (raw ?? "").trim();
  if (!v || v.endsWith("/")) return null;
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    return null;
  }
  if (url.search || url.hash || url.username || url.password) return null;
  const local = url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
  if (url.protocol !== "https:" && !(local && !production)) return null;
  // The text as written, once it is known to be a plain URL (URL() would add a "/" to a bare origin).
  return v;
}

/** The configured engine (literal process.env read: Next.js inlines only those). */
export function configuredEngine(): string | null {
  if (typeof process === "undefined" || !process.env) return null;
  return engineBaseUrl(process.env.NEXT_PUBLIC_ENGINE_URL, process.env.NODE_ENV === "production");
}

/** The engine's origin, for the page's connect-src (empty when no engine is configured). */
export function engineConnectOrigins(base: string | null = configuredEngine()): string[] {
  return base ? [new URL(base).origin] : [];
}

/** Waits before each retry: 2 s, then 5 s (at most two retries). */
export const RECHECK_RETRY_DELAYS_MS: readonly number[] = [2_000, 5_000];

export type RecheckOutcome =
  | { kind: "done"; cancelled: readonly string[] }
  | { kind: "skipped" }
  | { kind: "failed"; attempts: number };

/** A response worth one more try: the engine could not read the chain, was busy, or failed. */
const retryable = (status: number) => status === 429 || status >= 500;

/**
 * POST .../passkeys/recheck for `wallet`. Never throws and never needs the caller to wait: the
 * outcome is for tests and logs only. At most 1 + 2 attempts; a 4xx other than 429 is final.
 */
export async function recheckPasskeys(
  wallet: PublicKey | string,
  opts: { base?: string | null; fetch?: typeof fetch; sleep?: (ms: number) => Promise<void> } = {},
): Promise<RecheckOutcome> {
  const base = opts.base === undefined ? configuredEngine() : opts.base;
  if (!base) return { kind: "skipped" };
  const doFetch = opts.fetch ?? globalThis.fetch.bind(globalThis);
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const address = typeof wallet === "string" ? wallet : wallet.toBase58();
  const url = `${base}/v1/wallets/${encodeURIComponent(address)}/passkeys/recheck`;
  let attempts = 0;
  for (;;) {
    attempts++;
    let retry = false;
    try {
      const res = await doFetch(url, { method: "POST", cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer" });
      if (res.ok) {
        const body = (await res.json().catch(() => null)) as { cancelled?: unknown } | null;
        const cancelled = Array.isArray(body?.cancelled) ? body.cancelled.filter((x): x is string => typeof x === "string") : [];
        return { kind: "done", cancelled };
      }
      retry = retryable(res.status);
    } catch {
      retry = true; // network error or CORS refusal: worth one more try
    }
    const delay = RECHECK_RETRY_DELAYS_MS[attempts - 1];
    if (!retry || delay === undefined) return { kind: "failed", attempts };
    await sleep(delay);
  }
}
