// POST /api/charges/nonce { wallet } -> { nonce, chainTag }: a single-use nonce (5 minutes) for opening
// the charge list with the session key, or for a contact or agent name write. See lib/charges.ts.
import { handle } from "@/lib/server/charges-http";
import { nonceFor } from "@/lib/server/charges-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return handle(request, "write", (_deps, body) => nonceFor(body));
}
