// GET  /api/charges/contacts-vault: the session wallet's end-to-end encrypted contacts: the
//      owner-signed vault (ciphertext and per-device wraps), the device enrollments, and how many
//      plaintext records are still to migrate (httpOnly charges session cookie).
// POST /api/charges/contacts-vault { action: "vault" | "recipient" | "delete-legacy", ... }: owner-
//      signed writes. See docs/contacts-e2e-design.md and lib/server/contacts-vault-api.ts.
import { handle, respond, sessionWallet } from "@/lib/server/charges-http";
import { VAULT_BODY_BYTES, vaultAction, vaultFor } from "@/lib/server/contacts-vault-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const wallet = sessionWallet(request);
  if (typeof wallet !== "string") return respond(wallet, request);
  return handle(request, "read", () => vaultFor(wallet));
}

export function POST(request: Request) {
  return handle(request, "write", (deps, body) => vaultAction(deps, body), VAULT_BODY_BYTES);
}
