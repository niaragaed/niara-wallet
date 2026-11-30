// GET  /api/charges/<reference>: what anyone holding the charge link may read to pay it, and its
//      status (open, paid, revoked, paid after revocation).
// POST /api/charges/<reference> { action: "revoke" | "delete", wallet, nonce, proof }: the owner
//      revokes an open charge, or hides a paid or revoked one from the list (one passkey).
// POST /api/charges/<reference> { action: "reissue", wallet, nonce, at, proof }: the owner signs an
//      open charge again with the current device (passkey or session key), before removing the
//      device that created it.
import { handle } from "@/lib/server/charges-http";
import { changeCharge, publicCharge } from "@/lib/server/charges-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ reference: string }> };

export async function GET(request: Request, { params }: Ctx) {
  const { reference } = await params;
  return handle(request, "read", () => publicCharge(reference));
}

export async function POST(request: Request, { params }: Ctx) {
  const { reference } = await params;
  return handle(request, "write", (deps, body) => changeCharge(deps, reference, body));
}
