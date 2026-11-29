// GET  /api/charges: the session wallet's charges (httpOnly session cookie, see /api/charges/session).
// POST /api/charges { wallet, fields, nonce, proof }: registers a charge, proved by one passkey of
//      the wallet or by an active agent of the wallet. No expiry. See lib/charges.ts.
import { handle, respond, sessionWallet } from "@/lib/server/charges-http";
import { createCharge, listFor } from "@/lib/server/charges-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const wallet = sessionWallet(request);
  if (typeof wallet !== "string") return respond(wallet, request);
  return handle(request, "read", () => listFor(wallet));
}

export function POST(request: Request) {
  return handle(request, "write", (deps, body) => createCharge(deps, body));
}
