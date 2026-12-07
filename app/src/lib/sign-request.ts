// The /sign round trip with niaraglobal.com (E4b task A, W5 task B; exchange decisions W1, W2).
// TESTNET ONLY. Protocol version 2.
//
// Popup (preferred): the site opens https://wallet.niaraglobal.com/sign with window.open. The page
// posts READY `{ type: "niara-sign:ready", version: 2 }` to its opener with targetOrigin = each
// allowlisted origin in turn (the browser delivers it only to the one the opener really is). The
// site answers with exactly one REQUEST
//   { type: "niara-sign:request", kind: "intent" | "cancel", text, nonce, wallet }
// The page accepts a message only from window.opener and only from an exact allowlisted origin,
// and replies with postMessage(targetOrigin = that exact origin), never "*".
//
// Redirect (fallback when popups are blocked): the site navigates to
//   /sign#kind=intent|cancel&text=<base64url of the UTF-8 text>&nonce=<nonce>&wallet=<base58>&return_url=<url>
// return_url must be https on an allowlisted origin. The result comes back in its fragment:
//   <return_url>#niara_sign=<base64url of the JSON result>
// (a fragment is never sent to a server). Every parameter is in /sign's fragment for the same reason.
//
// `wallet` (required since version 2): the base58 address of the wallet that must sign, the same
// as the text's "Wallet:" line. /sign refuses a request without it, with an address that does not
// parse, or whose text names another wallet ("invalid_request"), and refuses when this device's
// wallet is another one ("wrong_wallet"). The signature comes from this device's passkey when this
// device holds that wallet, or from a passkey on another device (the browser's cross-device
// prompt, allowCredentials empty); either way /sign returns it only if the credential is an active
// device of `wallet` on-chain ("unknown_device" otherwise).
//
// Result: { type: "niara-sign:result", nonce, ok: true, kind, wallet, signature } or
//         { type: "niara-sign:result", nonce, ok: false, error }, error one of SignError.
import { PublicKey } from "@solana/web3.js";
import { fromBase64Url, toBase64Url } from "./bytes.ts";
import type { SignKind, WebauthnWireSignature } from "./exchange-sign.ts";

/**
 * Origins allowed to ask for a signature (founder decision W2). Only the apex:
 * https://www.niaraglobal.com answers 308 to https://niaraglobal.com (checked 2026-12-06), so it
 * never opens /sign itself. Exact match: no subdomain, no port, no http.
 */
export const SIGN_ORIGINS: readonly string[] = Object.freeze(["https://niaraglobal.com"]);

export const READY_TYPE = "niara-sign:ready";
export const REQUEST_TYPE = "niara-sign:request";
export const RESULT_TYPE = "niara-sign:result";
export const RESULT_PARAM = "niara_sign";
/** The protocol version in READY; a site checks it before sending. 2: the request carries `wallet`. */
export const SIGN_PROTOCOL_VERSION = 2;

export function isSignOrigin(origin: string, allowed: readonly string[] = SIGN_ORIGINS): boolean {
  return allowed.includes(origin);
}

export interface SignRequest {
  kind: SignKind;
  text: string;
  /** The site's own nonce, echoed in the result (ties the answer to its request). */
  nonce: string;
  /** The wallet that must sign (canonical base58); the text must name the same one. */
  wallet: string;
}

/**
 * Why nothing was signed. invalid_request: the request's form, or its `wallet` (missing, not an
 * address, or not the text's wallet). invalid_text: the text is not one the engine builds.
 * wrong_wallet: this device holds another wallet. device_removed: this device is no longer on the
 * wallet. unknown_device: the passkey from another device is not an active device of the wallet.
 * cancelled: the user rejected. failed: the passkey's answer did not check out.
 */
export type SignError = "invalid_request" | "invalid_text" | "wrong_wallet" | "device_removed" | "unknown_device" | "cancelled" | "failed";

export type SignResult =
  | { type: typeof RESULT_TYPE; nonce: string; ok: true; kind: SignKind; wallet: string; signature: WebauthnWireSignature }
  | { type: typeof RESULT_TYPE; nonce: string; ok: false; error: SignError };

const NONCE = /^[A-Za-z0-9_-]{8,128}$/;

/** A canonical base58 Solana address (32 bytes, the exact encoding of those bytes), else null. */
export function parseWalletAddress(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length < 32 || raw.length > 44) return null;
  try {
    const key = new PublicKey(raw);
    return key.toBase58() === raw ? raw : null;
  } catch {
    return null;
  }
}

function checkFields(kind: unknown, text: unknown, nonce: unknown, wallet: unknown): SignRequest | null {
  if (kind !== "intent" && kind !== "cancel") return null;
  if (typeof text !== "string" || text.length === 0 || text.length > 4096) return null;
  if (typeof nonce !== "string" || !NONCE.test(nonce)) return null;
  const address = parseWalletAddress(wallet);
  if (!address) return null;
  return { kind, text, nonce, wallet: address };
}

/** A REQUEST message's data, exactly `{ type, kind, text, nonce, wallet }`; anything else is null. */
export function parseRequestMessage(data: unknown): SignRequest | null {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const o = data as Record<string, unknown>;
  const keys = Object.keys(o).sort().join(",");
  if (keys !== "kind,nonce,text,type,wallet" || o.type !== REQUEST_TYPE) return null;
  return checkFields(o.kind, o.text, o.nonce, o.wallet);
}

/** An https return URL on an allowlisted origin (no credentials), else null. */
export function checkReturnUrl(raw: string | null, allowed: readonly string[] = SIGN_ORIGINS): URL | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || !isSignOrigin(url.origin, allowed)) return null;
  return url;
}

/** The redirect form, from /sign's fragment. `returnUrl` null: no acceptable place to answer to. */
export function parseRedirectRequest(fragment: string, allowed: readonly string[] = SIGN_ORIGINS): { request: SignRequest | null; returnUrl: URL | null } | null {
  const q = new URLSearchParams(fragment);
  if (!q.has("return_url")) return null; // not a redirect request (the popup form)
  const returnUrl = checkReturnUrl(q.get("return_url"), allowed);
  let text: string | null = null;
  try {
    const t = q.get("text");
    text = t === null ? null : new TextDecoder("utf-8", { fatal: true }).decode(fromBase64Url(t));
  } catch {
    text = null;
  }
  return { request: checkFields(q.get("kind"), text, q.get("nonce"), q.get("wallet")), returnUrl };
}

/** Where the redirect form sends the user back: the return URL with the result in its fragment. */
export function resultUrl(returnUrl: URL, result: SignResult): string {
  const u = new URL(returnUrl.href);
  u.hash = `${RESULT_PARAM}=${toBase64Url(new TextEncoder().encode(JSON.stringify(result)))}`;
  return u.href;
}

/** The nonce to echo when the request itself is unreadable ("" if there is none). */
export function echoNonce(raw: unknown): string {
  return typeof raw === "string" && NONCE.test(raw) ? raw : "";
}
