// POST /api/charges/check { references }: re-checks the session wallet's charges that are not final
// yet with the shared paid rule and caches a final state, so it is never queried again.
import { handle, respond, sessionWallet } from "@/lib/server/charges-http";
import { checkCharges } from "@/lib/server/charges-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const wallet = sessionWallet(request);
  if (typeof wallet !== "string") return respond(wallet, request);
  return handle(request, "read", (deps, body) => checkCharges(deps, wallet, body));
}
