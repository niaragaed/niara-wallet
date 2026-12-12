// Read access to a wallet's charge list: one passkey assertion (the session-key delegation, or a
// revoke or remove) opens a session in an httpOnly, HMAC-signed cookie valid for up to 12 hours. The key is CHARGES_SESSION_SECRET (server only, at
// least 32 characters). Without it the list cannot be opened, except on a local validator
// (NIARA_ALLOW_LOCAL_VALIDATOR=1, the e2e setup), where a random per-process key is used.
import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { CHARGE_SESSION_TTL_SEC } from "../charges.ts";
import { fromBase64Url, toBase64Url } from "../bytes.ts";

export const SESSION_COOKIE = "niara_charges";
let localKey: Buffer | null = null;

export function sessionKey(env: NodeJS.ProcessEnv = process.env): Buffer | null {
  const s = env.CHARGES_SESSION_SECRET?.trim();
  if (s && s.length >= 32) return Buffer.from(s, "utf8");
  if (env.NIARA_ALLOW_LOCAL_VALIDATOR === "1") return (localKey ??= randomBytes(32));
  return null;
}

const mac = (key: Buffer, payload: string) => toBase64Url(new Uint8Array(createHmac("sha256", key).update(payload).digest()));

export function signSession(key: Buffer, wallet: string, nowSec: number, expiresAt: number = nowSec + CHARGE_SESSION_TTL_SEC): string {
  const payload = toBase64Url(new TextEncoder().encode(JSON.stringify({ w: wallet, exp: Math.min(expiresAt, nowSec + CHARGE_SESSION_TTL_SEC) })));
  return `${payload}.${mac(key, payload)}`;
}

/** The wallet of a valid, unexpired session cookie, or null. */
export function verifySession(key: Buffer, cookie: string | undefined, nowSec: number): string | null {
  if (!cookie) return null;
  const [payload, sig] = cookie.split(".");
  if (!payload || !sig) return null;
  const want = Buffer.from(mac(key, payload));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const o = JSON.parse(new TextDecoder().decode(fromBase64Url(payload))) as { w?: unknown; exp?: unknown };
    return typeof o.w === "string" && typeof o.exp === "number" && o.exp > nowSec ? o.w : null;
  } catch {
    return null;
  }
}

export function readCookie(header: string | null, name = SESSION_COOKIE): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return undefined;
}

export function sessionCookie(value: string, requestUrl: string): string {
  const u = new URL(requestUrl);
  // Secure on HTTPS, and on http://localhost for development: Chromium and Firefox treat
  // http://localhost as a secure context and keep a Secure cookie it sets, WebKit (Safari) does not
  // and drops it (so in WebKit the list session does not survive on http://localhost; the WebKit
  // e2e copies it into the jar itself, e2e/README.md). Any other http:// origin gets no Secure flag.
  const secure = u.protocol === "https:" || u.hostname === "localhost" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${value}; Path=/api/charges; HttpOnly; SameSite=Strict; Max-Age=${CHARGE_SESSION_TTL_SEC}${secure}`;
}
