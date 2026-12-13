// A positive signal for the per-IP limits of the routes that have no owner signature (W7f task C):
// wallet creation, the faucet, /api/pay, short links, the /api/rpc read proxy and external-wallet
// sends. Mobile carriers put many people behind one IP, so these per-IP limits can refuse someone
// who did nothing wrong. A browser that passes Vercel BotID Basic gets a higher per-IP ceiling; a
// request without a pass is never blocked for lacking one: it keeps the per-IP limit it had before.
//
// Why a cookie and not BotID on the routes themselves: BotID's client patches fetch for the paths
// it protects, and for those paths it loads a challenge script and waits for its answer BEFORE the
// request is sent. If that script cannot load (an old engine, a content blocker, a console browser,
// Tor in a strict mode, a network that drops it) the request fails or never leaves (read in the
// package source, botid 1.5.15, client/core). So BotID protects only POST /api/botid, which the
// page calls in the background with a timeout; on a pass the server sets this cookie, and the
// limited routes read it. No payment, read or wallet creation ever waits for BotID.
//
// The cookie: v1.<exp>.<HMAC-SHA256(key, "v1|exp|ip")>, 30 minutes, HttpOnly, SameSite=Strict, Path=/api.
// Bound to the client IP (env.ts clientIp): copied to another address it is worth nothing, and on
// its own address it only lifts that address to the verified ceiling, which is still a limit. The
// key is derived from CHARGES_SESSION_SECRET with its own label, so it can sign nothing else.
import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { readCookie, sessionKey } from "./charge-session.ts";
import { clientIp } from "./env.ts";

export const BOTID_PASS_COOKIE = "niara_bp";
export const BOTID_PASS_TTL_SEC = 30 * 60;

/** The cookie's HMAC key, or null when the server has no session secret (then nobody is verified). */
export function passKey(env: NodeJS.ProcessEnv = process.env): Buffer | null {
  const secret = sessionKey(env);
  return secret ? createHmac("sha256", secret).update("niara-wallet:botid-pass:v1").digest() : null;
}

const mac = (key: Buffer, exp: number, ip: string) => createHmac("sha256", key).update(`v1|${exp}|${ip}`).digest("base64url");

export function signPass(key: Buffer, ip: string, nowSec: number): string {
  const exp = nowSec + BOTID_PASS_TTL_SEC;
  return `v1.${exp}.${mac(key, exp, ip)}`;
}

/** True for an unexpired pass signed for `ip`. */
export function verifyPass(key: Buffer, cookie: string | undefined, ip: string, nowSec: number): boolean {
  if (!cookie) return false;
  const [v, expText, sig] = cookie.split(".");
  if (v !== "v1" || !expText || !sig || !/^\d{1,12}$/.test(expText)) return false;
  const exp = Number(expText);
  if (exp <= nowSec || exp > nowSec + BOTID_PASS_TTL_SEC) return false;
  const want = Buffer.from(mac(key, exp, ip));
  const got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got);
}

/** The Set-Cookie value for a pass (Secure on HTTPS and on http://localhost, as charge-session.ts). */
export function passCookie(value: string, requestUrl: string): string {
  const u = new URL(requestUrl);
  const secure = u.protocol === "https:" || u.hostname === "localhost" ? "; Secure" : "";
  return `${BOTID_PASS_COOKIE}=${value}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${BOTID_PASS_TTL_SEC}${secure}`;
}

/** True when this request carries a valid pass for its own client IP. Never throws. */
export function verifiedRequest(request: Request, nowSec = Math.floor(Date.now() / 1000)): boolean {
  try {
    const key = passKey();
    if (!key) return false;
    return verifyPass(key, readCookie(request.headers.get("cookie"), BOTID_PASS_COOKIE), clientIp(request.headers), nowSec);
  } catch {
    return false;
  }
}

/**
 * The page's own fetch, as Vercel's "verify on page load" pattern requires
 * (https://vercel.com/docs/botid/verify-on-page-load): the Origin header equals this URL's origin.
 * A request with no Origin, or another one, gets no pass (it is not refused anything else).
 */
export function sameOrigin(request: Request): boolean {
  try {
    return request.headers.get("origin") === new URL(request.url).origin;
  } catch {
    return false;
  }
}

/** What BotID's checkBotId() answers (botid/server). */
export interface BotIdVerdict {
  isHuman: boolean;
  isBot: boolean;
  isVerifiedBot: boolean;
  bypassed: boolean;
}

/**
 * A pass is a real Basic verdict of "human" on Vercel. Not a pass: a bot, a verified bot (crawlers do
 * not need the higher ceiling), a bypass (development answers HUMAN with bypassed: true), off Vercel
 * (checkBotId throws without Vercel's OIDC token), or any error.
 */
export async function botIdPass(check: () => Promise<BotIdVerdict>, onVercel = process.env.VERCEL === "1"): Promise<boolean> {
  if (!onVercel) return false;
  try {
    const v = await check();
    return v.isHuman === true && v.isBot === false && v.isVerifiedBot !== true && v.bypassed !== true;
  } catch (e) {
    console.error("botid: check failed; this request keeps the standard limits", e instanceof Error ? e.message : "error");
    return false;
  }
}
