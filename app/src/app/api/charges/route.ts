// GET  /api/charges: the session wallet's charge list (httpOnly session cookie, see /api/charges/session).
// POST /api/charges { wallet, reference, label, message }: lists a charge already open on-chain.
//      No signature: the charge account is the authorization, and its label hash must match. See
//      lib/charges.ts.
import { handle, respond, sessionWallet } from "@/lib/server/charges-http";
import { listFor, registerCharge } from "@/lib/server/charges-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const wallet = sessionWallet(request);
  if (typeof wallet !== "string") return respond(wallet, request);
  return handle(request, "read", () => listFor(wallet));
}

export function POST(request: Request) {
  return handle(request, "write", (deps, body) => registerCharge(deps, body));
}
