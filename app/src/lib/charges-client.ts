// Browser side of the charge registry (lib/charges.ts, /api/charges/*). Every write is approved
// with ONE passkey of this wallet over a server-issued nonce; opening the list does the same and
// the server answers with a 12-hour httpOnly session cookie.
import type { PublicKey } from "@solana/web3.js";
import { hex, toBase64Url } from "./bytes.ts";
import { chargeChallenge, chargeMessage, type ChargeAction, type ChargeFields, type ChargeRecord, type PublicCharge } from "./charges.ts";
import { getAssertion } from "./passkey.ts";
import type { Session } from "./session.ts";

export class ChargesApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function call<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(path, {
    method: init?.method ?? "GET",
    headers: init?.body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    credentials: "same-origin",
    cache: "no-store",
  });
  const json = (await res.json().catch(() => ({}))) as { ok?: boolean; code?: string; error?: string };
  if (!res.ok || json.ok === false) throw new ChargesApiError(res.status, json.code ?? "error", json.error ?? `HTTP ${res.status}`);
  return json as T;
}

/** Nonce + passkey assertion for one write. */
async function ownerProof(session: Session, action: ChargeAction, extra: { fields?: ChargeFields; reference?: string }) {
  const { nonce, chainTag } = await call<{ nonce: string; chainTag: string }>("/api/charges/nonce", { method: "POST", body: { wallet: session.wallet.toBase58() } });
  const at = Math.floor(Date.now() / 1000);
  const message = chargeMessage({ chainTag, wallet: session.wallet, action, nonce, at, ...extra });
  const a = await getAssertion(session.rpId, await chargeChallenge(message), session.credentialId);
  return {
    wallet: session.wallet.toBase58(),
    nonce,
    at,
    proof: {
      kind: "passkey",
      passkey: hex(session.passkeyPubkey),
      authenticatorData: toBase64Url(a.authenticatorData),
      clientDataJSON: toBase64Url(a.clientDataJSON),
      signature: toBase64Url(a.signature),
    },
  };
}

export async function registerCharge(session: Session, fields: ChargeFields): Promise<ChargeRecord> {
  const proved = await ownerProof(session, "create", { fields });
  return (await call<{ charge: ChargeRecord }>("/api/charges", { method: "POST", body: { ...proved, fields } })).charge;
}

export async function changeCharge(session: Session, reference: string, action: "revoke" | "delete"): Promise<ChargeRecord> {
  const proved = await ownerProof(session, action, { reference });
  return (await call<{ charge: ChargeRecord }>(`/api/charges/${reference}`, { method: "POST", body: { ...proved, action } })).charge;
}

export async function openChargesSession(session: Session): Promise<void> {
  await call("/api/charges/session", { method: "POST", body: await ownerProof(session, "session", {}) });
}

/** Throws ChargesApiError 401 when no session is open. */
export async function fetchCharges(): Promise<ChargeRecord[]> {
  return (await call<{ charges: ChargeRecord[] }>("/api/charges")).charges;
}

export interface CheckResult {
  reference: string;
  charge: ChargeRecord;
  verdict: "unpaid" | "paid" | "invalid";
  invalid: string[];
  payments: number;
}

/** Asks the server to verify (and cache) these charges; it checks the chain itself. */
export async function checkChargesOnServer(references: string[]): Promise<CheckResult[]> {
  return (await call<{ results: CheckResult[] }>("/api/charges/check", { method: "POST", body: { references } })).results;
}

/** The registry's public view of a charge, or null when the reference is not registered. */
export async function fetchPublicCharge(reference: PublicKey | string): Promise<PublicCharge | null> {
  try {
    return (await call<{ charge: PublicCharge }>(`/api/charges/${typeof reference === "string" ? reference : reference.toBase58()}`)).charge;
  } catch (e) {
    if (e instanceof ChargesApiError && e.status === 404) return null;
    throw e;
  }
}
