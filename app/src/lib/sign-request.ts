// The /sign round trip with niaraglobal.com (E4b task A; exchange decisions W1, W2). TESTNET ONLY.
//
// Popup (preferred): the site opens https://wallet.niaraglobal.com/sign with window.open. The page
// posts READY to its opener with targetOrigin = each allowlisted origin in turn (the browser
// delivers it only to the one the opener really is). The site answers with a REQUEST; the page
// accepts a message only from window.opener and only from an exact allowlisted origin, and replies
// with postMessage(targetOrigin = that exact origin), never "*".
//
// Redirect (fallback when popups are blocked): the site navigates to
//   /sign#kind=intent|cancel&text=<base64url of the UTF-8 text>&nonce=<nonce>&return_url=<url>
// return_url must be https on an allowlisted origin. The result comes back in its fragment:
//   <return_url>#niara_sign=<base64url of the JSON result>
// (a fragment is never sent to a server). Every parameter is in /sign's fragment for the same reason.
import { fromBase64Url, toBase64Url } from "./bytes.ts";
import type { SignKind, WebauthnWireSignature } from "./exchange-sign.ts";

/**
 * Origins allowed to ask for a signature (founder decision W2). Checked 2026-12-06:
 * https://niaraglobal.com serves the site (200); https://www.niaraglobal.com answers 308 to it,
 * so in practice only the first opens /sign. Exact match: no subdomain, no port, no http.
 */
export const SIGN_ORIGINS: readonly string[] = Object.freeze(["https://niaraglobal.com", "https://www.niaraglobal.com"]);

export const READY_TYPE = "niara-sign:ready";
export const REQUEST_TYPE = "niara-sign:request";
export const RESULT_TYPE = "niara-sign:result";
export const RESULT_PARAM = "niara_sign";
/** The protocol version in READY; a site checks it before sending. */
export const SIGN_PROTOCOL_VERSION = 1;

export function isSignOrigin(origin: string, allowed: readonly string[] = SIGN_ORIGINS): boolean {
  return allowed.includes(origin);
}

export interface SignRequest {
  kind: SignKind;
  text: string;
  /** The site's own nonce, echoed in the result (ties the answer to its request). */
  nonce: string;
}

export type SignError = "invalid_request" | "invalid_text" | "wrong_wallet" | "no_wallet" | "device_removed" | "cancelled" | "failed";

export type SignResult =
  | { type: typeof RESULT_TYPE; nonce: string; ok: true; kind: SignKind; wallet: string; signature: WebauthnWireSignature }
  | { type: typeof RESULT_TYPE; nonce: string; ok: false; error: SignError };

const NONCE = /^[A-Za-z0-9_-]{8,128}$/;

function checkFields(kind: unknown, text: unknown, nonce: unknown): SignRequest | null {
  if (kind !== "intent" && kind !== "cancel") return null;
  if (typeof text !== "string" || text.length === 0 || text.length > 4096) return null;
  if (typeof nonce !== "string" || !NONCE.test(nonce)) return null;
  return { kind, text, nonce };
}

/** A REQUEST message's data, exactly `{ type, kind, text, nonce }`; anything else is null. */
export function parseRequestMessage(data: unknown): SignRequest | null {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const o = data as Record<string, unknown>;
  const keys = Object.keys(o).sort().join(",");
  if (keys !== "kind,nonce,text,type" || o.type !== REQUEST_TYPE) return null;
  return checkFields(o.kind, o.text, o.nonce);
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
  return { request: checkFields(q.get("kind"), text, q.get("nonce")), returnUrl };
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
