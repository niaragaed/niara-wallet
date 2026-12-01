// Browser side of the charge registry (lib/charges.ts, /api/charges/*). Every write is signed over
// a server-issued nonce. Opening the owner's 12-hour session takes ONE passkey assertion, which
// also delegates charge creation to a non-extractable session key on this device
// (charge-session-key.ts): creating a charge inside the session needs no passkey prompt. Without a
// valid session, creating a charge asks for that one passkey tap first. Revoking and removing
// always ask for a fresh passkey assertion.
import { PublicKey } from "@solana/web3.js";
import { hex, toBase64Url } from "./bytes.ts";
import { CHARGE_SESSION_TTL_SEC, chargeChallenge, chargeMessage, chargeStatus, delegationMessage, type ChargeAction, type ChargeFields, type ChargeRecord, type PublicCharge, type SessionDelegation } from "./charges.ts";
import { forgetSessionKey, generateSessionKey, loadSessionKey, saveSessionKey, signWithSessionKey, type ChargeSessionKey } from "./charge-session-key.ts";
import { getAssertion } from "./passkey.ts";
import { agentNameMessage, verifiedAgentNames, validateAgentName, type AgentName } from "./agent-names.ts";
import { cachedReader, checkRecord, verifiedStatus, type AccountReader } from "./charge-verify.ts";
import type { Session } from "./session.ts";
import { contactMessage, verifiedContacts, type Contact, type ContactFields, type ContactOp } from "./contacts.ts";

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

const nowSec = () => Math.floor(Date.now() / 1000);
const freshNonce = (session: Session) => call<{ nonce: string; chainTag: string }>("/api/charges/nonce", { method: "POST", body: { wallet: session.wallet.toBase58() } });

async function passkeyOver(session: Session, message: Uint8Array) {
  const a = await getAssertion(session.rpId, await chargeChallenge(message), session.credentialId);
  return {
    kind: "passkey" as const,
    passkey: hex(session.passkeyPubkey),
    authenticatorData: toBase64Url(a.authenticatorData),
    clientDataJSON: toBase64Url(a.clientDataJSON),
    signature: toBase64Url(a.signature),
  };
}

/** Nonce + a fresh passkey assertion for one write (revoke, remove). */
async function ownerProof(session: Session, action: ChargeAction, extra: { fields?: ChargeFields; reference?: string }) {
  const { nonce, chainTag } = await freshNonce(session);
  const at = nowSec();
  const message = chargeMessage({ chainTag, wallet: session.wallet, action, nonce, at, ...extra });
  return { wallet: session.wallet.toBase58(), nonce, at, proof: await passkeyOver(session, message) };
}

/**
 * Opens the owner's 12-hour session with ONE passkey assertion: a new non-extractable key pair on
 * this device, and the passkey's delegation to it (wallet, public key, expiry, domain). The server
 * checks the delegation and sets the list cookie until the same expiry.
 */
export async function openChargesSession(session: Session): Promise<ChargeSessionKey> {
  const wallet = session.wallet.toBase58();
  const { privateKey, publicKey } = await generateSessionKey();
  const { nonce, chainTag } = await freshNonce(session);
  const expiresAt = nowSec() + CHARGE_SESSION_TTL_SEC;
  const message = delegationMessage({ chainTag, wallet: session.wallet, sessionKey: publicKey, expiresAt, nonce });
  const delegation: SessionDelegation = { sessionKey: hex(publicKey), expiresAt, nonce, message: toBase64Url(message), proof: await passkeyOver(session, message) };
  await call("/api/charges/session", { method: "POST", body: { wallet, delegation } });
  const key: ChargeSessionKey = { wallet, privateKey, publicKey: delegation.sessionKey, delegation };
  await saveSessionKey(key);
  return key;
}

/** True when this device holds a valid session key for the wallet (creating a charge needs no passkey). */
export async function hasChargeSession(session: Session): Promise<boolean> {
  return (await loadSessionKey(session.wallet.toBase58(), nowSec())) !== null;
}

/** Registers a charge signed by the session key; opens the session first (one passkey tap) if there is none. */
export async function registerCharge(session: Session, fields: ChargeFields): Promise<ChargeRecord> {
  const wallet = session.wallet.toBase58();
  const key = (await loadSessionKey(wallet, nowSec())) ?? (await openChargesSession(session));
  const { nonce, chainTag } = await freshNonce(session);
  const at = nowSec();
  const message = chargeMessage({ chainTag, wallet: session.wallet, action: "create", fields, nonce, at });
  const proof = { kind: "session" as const, delegation: key.delegation, signature: toBase64Url(await signWithSessionKey(key.privateKey, message)) };
  try {
    return (await call<{ charge: ChargeRecord }>("/api/charges", { method: "POST", body: { wallet, nonce, at, fields, proof } })).charge;
  } catch (e) {
    // A session the server no longer accepts (ended, or this device was removed from the wallet): drop it.
    if (e instanceof ChargesApiError && e.status === 400 && /session|delegation|not a device/.test(e.message)) await forgetSessionKey(wallet);
    throw e;
  }
}

/** The open charges `device` (hex) created on this wallet whose record still verifies: what a removal would strand. */
export async function openChargesOf(session: Session, chain: AccountReader, device: string): Promise<ChargeRecord[]> {
  const wallet = session.wallet.toBase58();
  const reader = cachedReader(chain);
  const mine = (await fetchCharges()).filter((c) => c.wallet === wallet && c.deletedAt === null && c.createdBy.kind === "owner" && c.createdBy.passkey === device);
  const out: ChargeRecord[] = [];
  for (const c of mine) {
    const check = await checkRecord(reader, c);
    if (check.create === "verified" && verifiedStatus(chargeStatus(c), check) === "open") out.push(c);
  }
  return out;
}

/**
 * Before `device` (hex) is removed from the wallet: signs every open charge it created again with
 * THIS device, so payers can still verify them. One passkey assertion at most (it opens the 12-hour
 * session when there is none); every charge is then signed by the session key. Each message is
 * built from the record this browser checked, so the server cannot make it sign other fields.
 * Throws on the first failure: the caller must not remove the device then.
 */
export async function reissueChargesOf(session: Session, chain: AccountReader, device: string): Promise<number> {
  if (device === hex(session.passkeyPubkey)) throw new Error("the charges of this device can only be signed again from another device");
  const wallet = session.wallet.toBase58();
  // A session key delegated by the device being removed would be refused once it is gone: open a new one.
  let key = await loadSessionKey(wallet, nowSec());
  if (!key || key.delegation.proof.passkey === device) key = await openChargesSession(session);
  let todo: ChargeRecord[];
  try {
    todo = await openChargesOf(session, chain, device);
  } catch (e) {
    if (e instanceof ChargesApiError && e.status === 503 && e.code === "not-configured") return 0; // no charges service: nothing to keep
    if (!(e instanceof ChargesApiError && e.status === 401)) throw e;
    key = await openChargesSession(session); // the list cookie was gone: the same single passkey tap opens both
    todo = await openChargesOf(session, chain, device);
  }
  for (const c of todo) {
    const { nonce, chainTag } = await freshNonce(session);
    const at = nowSec();
    const message = chargeMessage({ chainTag, wallet: session.wallet, action: "reissue", fields: c, createdAt: c.createdAt, nonce, at });
    const proof = { kind: "session" as const, delegation: key.delegation, signature: toBase64Url(await signWithSessionKey(key.privateKey, message)) };
    await call(`/api/charges/${c.reference}`, { method: "POST", body: { action: "reissue", wallet, nonce, at, proof } });
  }
  return todo.length;
}

export async function changeCharge(session: Session, reference: string, action: "revoke" | "delete"): Promise<ChargeRecord> {
  const proved = await ownerProof(session, action, { reference });
  return (await call<{ charge: ChargeRecord }>(`/api/charges/${reference}`, { method: "POST", body: { ...proved, action } })).charge;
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

/**
 * Names one agent (a label set by the owner, at most 32 characters; "" clears it). Signed by the
 * session key when one is valid on this device, otherwise by one passkey assertion.
 */
export async function setAgentName(session: Session, agent: string, name: string): Promise<AgentName> {
  const wallet = session.wallet.toBase58();
  const clean = validateAgentName(name);
  const key = await loadSessionKey(wallet, nowSec());
  const { nonce, chainTag } = await freshNonce(session);
  const at = nowSec();
  const message = agentNameMessage({ chainTag, wallet: session.wallet, agent: new PublicKey(agent), name: clean, nonce, at });
  const proof = key
    ? { kind: "session" as const, delegation: key.delegation, signature: toBase64Url(await signWithSessionKey(key.privateKey, message)) }
    : await passkeyOver(session, message);
  return (await call<{ name: AgentName }>("/api/charges/agent-names", { method: "POST", body: { wallet, agent, name: clean, nonce, at, proof } })).name;
}

/**
 * The owner's agent names whose signature verifies against the wallet's on-chain keys, by agent
 * key. Empty when no list session is open (the short key is shown instead).
 */
export async function fetchAgentNames(session: Session, chain: AccountReader): Promise<Map<string, string>> {
  let names: AgentName[];
  try {
    names = (await call<{ names: AgentName[] }>("/api/charges/agent-names")).names;
  } catch (e) {
    if (e instanceof ChargesApiError && e.status === 401) return new Map();
    throw e;
  }
  return verifiedAgentNames(chain, session.wallet.toBase58(), names);
}

// ---------------------------------------------------------------- contacts (lib/contacts.ts)

/** Saves (or replaces) a contact, or deletes it. Signed by the session key when one is valid, otherwise one passkey assertion. */
async function writeContact(session: Session, op: ContactOp, id: string, fields?: ContactFields): Promise<Contact | null> {
  const wallet = session.wallet.toBase58();
  const key = await loadSessionKey(wallet, nowSec());
  const { nonce, chainTag } = await freshNonce(session);
  const at = nowSec();
  const message = contactMessage({ chainTag, wallet: session.wallet, op, id, fields, at, nonce });
  const proof = key
    ? { kind: "session" as const, delegation: key.delegation, signature: toBase64Url(await signWithSessionKey(key.privateKey, message)) }
    : await passkeyOver(session, message);
  const body = { wallet, op, id, ...(fields ? { fields } : {}), nonce, at, proof };
  const out = await call<{ contact?: Contact }>("/api/charges/contacts", { method: "POST", body });
  return out.contact ?? null;
}

export async function saveContact(session: Session, fields: ContactFields): Promise<Contact> {
  return (await writeContact(session, "save", fields.id, fields))!;
}

export async function deleteContact(session: Session, id: string): Promise<void> {
  await writeContact(session, "delete", id);
}

/** The owner's contacts whose signature verifies. Throws ChargesApiError 401 when no charges session is open. */
export async function fetchContacts(session: Session, chain: AccountReader): Promise<Contact[]> {
  const list = (await call<{ contacts: Contact[] }>("/api/charges/contacts")).contacts;
  return verifiedContacts(cachedReader(chain), session.wallet.toBase58(), list);
}
