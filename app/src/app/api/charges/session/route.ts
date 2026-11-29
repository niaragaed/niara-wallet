// POST /api/charges/session { wallet, nonce, proof }: one passkey assertion of the wallet opens a
// 12-hour read session in an httpOnly, signed cookie (CHARGES_SESSION_SECRET).
import { handle } from "@/lib/server/charges-http";
import { openSession } from "@/lib/server/charges-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return handle(request, "write", (deps, body) => openSession(deps, body));
}
