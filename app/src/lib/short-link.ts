// Short links for the two links people pass by hand: an agent's approval
// request (/approve#a=...) and a multi-device request (/cosign#...).
//
//   POST /api/short { link }  ->  { url: "<origin>/a/<id>", expiresAt }
//   GET  /a/<id>              ->  302 to the full link
//
// A short link only stands for the same full link: the page it opens decodes
// and checks the request exactly as before (the agent's signature, the
// passkeys, the expiry), and the program checks it again. Unlike the full
// link, the request is stored on the server (Upstash) until it expires, at
// most SHORT_MAX_TTL_SEC.
import { ApprovalError, decodeProposal } from "./approval.ts";
import { CosignError, decodeCosign } from "./cosign.ts";

export const SHORT_MAX_TTL_SEC = 30 * 60;
export const SHORT_ID_LENGTH = 8;
export const SHORT_ID_RE = /^[A-Za-z0-9]{8}$/;
const FRAGMENT_RE = /^[A-Za-z0-9_-]+$/;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

export type ShortKind = "approve" | "cosign";

export interface ShortTarget {
  kind: ShortKind;
  /** The request as it appears in the full link's fragment (base64url). */
  fragment: string;
}

export class ShortLinkError extends Error {}

/** Path and fragment of the full link a short link redirects to. */
export function fullPath(t: ShortTarget): string {
  return t.kind === "approve" ? `/approve#a=${t.fragment}` : `/cosign#${t.fragment}`;
}

/** Reads a full /approve#a=... or /cosign#... link (any origin: the short link is made on the server's own). */
export function parseFullLink(link: string): ShortTarget {
  let u: URL;
  try {
    u = new URL(link);
  } catch {
    throw new ShortLinkError("not a link");
  }
  const hash = u.hash.replace(/^#/, "");
  let t: ShortTarget;
  if (u.pathname === "/approve") t = { kind: "approve", fragment: new URLSearchParams(hash).get("a") ?? "" };
  else if (u.pathname === "/cosign") t = { kind: "cosign", fragment: hash };
  else throw new ShortLinkError("only approval (/approve) and multi-device (/cosign) links can be shortened");
  if (!FRAGMENT_RE.test(t.fragment)) throw new ShortLinkError("the link carries no request");
  return t;
}

/**
 * Checks the request the way its page will (for an approval: the agent's
 * signature too) and returns how long its short link may live: until the
 * request expires, at most SHORT_MAX_TTL_SEC. Throws ShortLinkError.
 */
export function shortLinkTtl(t: ShortTarget, nowSec: number): number {
  let expiresAt: bigint;
  try {
    expiresAt = t.kind === "approve" ? decodeProposal(t.fragment, nowSec).expiresAt : decodeCosign(t.fragment).expiresAt;
  } catch (e) {
    if (e instanceof ApprovalError || e instanceof CosignError) throw new ShortLinkError(e.message);
    throw e;
  }
  const left = Number(expiresAt - BigInt(nowSec));
  if (left <= 0) throw new ShortLinkError("this request has expired");
  return Math.min(left, SHORT_MAX_TTL_SEC);
}

/** A random 8-character id (base62, about 47 bits). */
export function newShortId(): string {
  let id = "";
  while (id.length < SHORT_ID_LENGTH) {
    for (const b of crypto.getRandomValues(new Uint8Array(16))) {
      // 248 = 4 * 62: no modulo bias.
      if (b < 248 && id.length < SHORT_ID_LENGTH) id += ALPHABET[b % 62];
    }
  }
  return id;
}

/** True for <origin>/a/<id> exactly. */
export function isShortLink(url: string, origin: string): boolean {
  try {
    const u = new URL(url);
    return u.origin === new URL(origin).origin && /^\/a\/[A-Za-z0-9]{8}$/.test(u.pathname) && !u.search && !u.hash;
  } catch {
    return false;
  }
}

/**
 * How long a short-link request may take. Its clock starts when the caller asks, not when the request
 * reaches the network, so on a busy device it also covers the time before the request goes out. W7f:
 * it was 4 s, and a page whose main thread was starved for seconds (the loaded e2e machine; equally a
 * slow phone or a congested mobile network) gave up 463 ms after the request had left, falling back
 * to the full link although the server would have answered.
 */
export const SHORT_LINK_TIMEOUT_MS = 15_000;
/** The browser shows the full link while it waits (share.tsx), so it can wait longer than the connector. */
export const SHORT_LINK_BROWSER_TIMEOUT_MS = 30_000;

/**
 * Asks the app at `origin` for a short link to `fullLink`. Returns null on any
 * failure (no network, rate limited, older server): callers keep the full link.
 */
export async function requestShortLink(
  origin: string,
  fullLink: string,
  opts: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<{ url: string; expiresAt: string } | null> {
  const f = opts.fetch ?? fetch;
  try {
    const res = await f(`${origin.replace(/\/+$/, "")}/api/short`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ link: fullLink }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? SHORT_LINK_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { url?: unknown; expiresAt?: unknown };
    if (typeof body.url !== "string" || !isShortLink(body.url, origin)) return null;
    return { url: body.url, expiresAt: typeof body.expiresAt === "string" ? body.expiresAt : "" };
  } catch {
    return null;
  }
}
