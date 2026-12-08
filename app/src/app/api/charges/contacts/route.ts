// GET  /api/charges/contacts: the session wallet's pre-W7 PLAINTEXT contacts (httpOnly charges
//      session cookie), read only by the owner's device to move them into the end-to-end encrypted
//      vault (/api/charges/contacts-vault), which then deletes them. See docs/contacts-e2e-design.md.
// POST /api/charges/contacts: refused (410). Contacts are written encrypted only.
import { NextResponse } from "next/server";
import { handle, respond, sessionWallet } from "@/lib/server/charges-http";
import { contactsFor } from "@/lib/server/charges-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const wallet = sessionWallet(request);
  if (typeof wallet !== "string") return respond(wallet, request);
  return handle(request, "read", () => contactsFor(wallet));
}

export function POST() {
  return NextResponse.json({ ok: false, code: "gone", error: "Contacts are end-to-end encrypted now; update the app (reload the page)" }, { status: 410, headers: { "Cache-Control": "no-store" } });
}
