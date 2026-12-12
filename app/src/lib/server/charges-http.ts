// HTTP plumbing shared by the /api/charges/* routes: body size, the per-IP ceiling (the per-wallet
// limit is counted once the owner's signature verified: limits.ts), the devnet check, and the
// session cookie.
import "server-only";
import { NextResponse } from "next/server";
import { clientIp, ensureDevnet, serverConnection } from "./env.ts";
import { STORE_MISSING_MESSAGE, hit, sharedStoreMissing } from "./rate-limit.ts";
import { NOT_DEVNET_MESSAGE, NotDevnetError } from "./cluster.ts";
import { readCookie, sessionCookie, sessionKey, signSession, verifySession } from "./charge-session.ts";
import { guard, type ApiResult, type Deps } from "./charges-api.ts";
import { IP_CEILING } from "./limits.ts";

const MAX_BODY_BYTES = 8192;

export function respond(r: ApiResult, request: Request): NextResponse {
  const res = NextResponse.json(r.body, { status: r.status, headers: { "Cache-Control": "no-store" } });
  const key = sessionKey();
  if (r.ownerWallet && key) res.headers.append("Set-Cookie", sessionCookie(signSession(key, r.ownerWallet, Math.floor(Date.now() / 1000), r.sessionExpiresAt), request.url));
  return res;
}

const failure = (status: number, code: string, error: string): ApiResult => ({ status, body: { ok: false, code, error } });

/** The wallet of this request's session cookie, or an error result. */
export function sessionWallet(request: Request): string | ApiResult {
  const key = sessionKey();
  if (!key) return failure(503, "not-configured", "The charges list is not configured on this server");
  const wallet = verifySession(key, readCookie(request.headers.get("cookie")), Math.floor(Date.now() / 1000));
  return wallet ?? failure(401, "no-session", "Open your charges with your passkey first");
}

/**
 * Runs `fn` with the parsed JSON body after the per-IP ceiling. `kind` picks the ceiling: writes
 * (nonce, create, change, session) or reads. The per-wallet limit, the main one, is counted inside
 * `fn` once the owner's signature verified (countOwnerWrite), never on a wallet the body only names.
 */
export async function handle(
  request: Request,
  kind: "write" | "read",
  fn: (deps: Deps, body: Record<string, unknown>) => Promise<ApiResult>,
  maxBodyBytes: number = MAX_BODY_BYTES,
): Promise<NextResponse> {
  // Production without the shared store: refuse, never fall back to one instance's memory.
  if (sharedStoreMissing()) return respond(failure(503, "store-missing", STORE_MISSING_MESSAGE), request);
  const ip = clientIp(request.headers);
  const ipLimit = kind === "write" ? { name: "charges:ip", key: ip, ...IP_CEILING.chargesWrite } : { name: "charges-read:ip", key: ip, ...IP_CEILING.chargesRead };
  if (await hit([ipLimit])) return respond(failure(429, "rate-limited", "Too many requests; wait a few minutes"), request);

  let body: Record<string, unknown> = {};
  if (request.method === "POST") {
    const text = await request.text();
    if (text.length > maxBodyBytes) return respond(failure(413, "too-large", "Request body too large"), request);
    try {
      const parsed = JSON.parse(text) as unknown;
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error();
      body = parsed as Record<string, unknown>;
    } catch {
      return respond(failure(400, "bad-request", "Body must be a JSON object"), request);
    }
  }

  try {
    await ensureDevnet();
    return respond(await guard(() => fn({ connection: serverConnection(), nowSec: Math.floor(Date.now() / 1000) }, body)), request);
  } catch (e) {
    if (e instanceof NotDevnetError) return respond(failure(503, "not-devnet", NOT_DEVNET_MESSAGE), request);
    console.error("charges error", e);
    return respond(failure(503, "busy", "The charges service could not answer; try again"), request);
  }
}
