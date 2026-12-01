// GET  /api/charges/<reference>: what anyone holding the charge link may read (label, message) and
//      its state read from the chain (open, paid, revoked; null for an old charge).
// POST /api/charges/<reference> { action: "remove" }: the owner (list session cookie) hides a paid,
//      revoked or old charge from the list. Revoking happens on-chain.
import { handle, respond, sessionWallet } from "@/lib/server/charges-http";
import { publicCharge, removeCharge } from "@/lib/server/charges-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ reference: string }> };

export async function GET(request: Request, { params }: Ctx) {
  const { reference } = await params;
  return handle(request, "read", (deps) => publicCharge(deps, reference));
}

export async function POST(request: Request, { params }: Ctx) {
  const { reference } = await params;
  const wallet = sessionWallet(request);
  if (typeof wallet !== "string") return respond(wallet, request);
  return handle(request, "write", async (deps, body) =>
    body.action === "remove" ? removeCharge(deps, wallet, reference) : { status: 400, body: { ok: false, code: "bad-request", error: "action must be remove" } },
  );
}
