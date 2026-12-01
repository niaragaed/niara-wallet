// POST /api/charges/session { wallet, sessionKey, nonce, signature }: the charges session key that
// one passkey tap registered on-chain (execute OpenChargeSession) signs a fresh nonce; the server
// checks the on-chain session and opens a read session in an httpOnly, signed cookie
// (CHARGES_SESSION_SECRET) until the session's on-chain expiry.
import { handle } from "@/lib/server/charges-http";
import { openSession } from "@/lib/server/charges-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return handle(request, "write", (deps, body) => openSession(deps, body));
}
