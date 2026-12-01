// GET  /api/charges/contacts: the session wallet's contacts (httpOnly charges session cookie).
// POST /api/charges/contacts { wallet, op: "save" | "delete", id, fields?, at, nonce, proof }: the
//      owner saves or deletes one contact, signed by its session key or a passkey. See lib/contacts.ts.
import { handle, respond, sessionWallet } from "@/lib/server/charges-http";
import { contactsFor, setContact } from "@/lib/server/charges-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const wallet = sessionWallet(request);
  if (typeof wallet !== "string") return respond(wallet, request);
  return handle(request, "read", () => contactsFor(wallet));
}

export function POST(request: Request) {
  return handle(request, "write", (deps, body) => setContact(deps, body));
}
