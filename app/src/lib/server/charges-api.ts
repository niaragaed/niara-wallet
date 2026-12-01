// The logic behind /api/charges/*, kept out of the route files so it is tested with a fake chain.
// Charges live on-chain (lib/charges.ts, lib/charge-chain.ts); the store keeps the owner's list
// index and the label and message, listed only once the chain shows the charge with that label's
// hash. Reading the list takes the 12-hour session: the session key registered on-chain by one
// passkey tap proves it holds the key, and the server sets an httpOnly cookie until it expires.
import "server-only";
import { PublicKey, type Connection } from "@solana/web3.js";
import { p256 } from "@noble/curves/nist";
import { ChargeError, isOldCharge, listProofMessage, parseKey, publicView, validateLabel, type ChargeIndex } from "../charges.ts";
import { chargeState, labelMatches, readCharge, stateJson } from "../charge-chain.ts";
import { parseProof, verifyWriteProof, deviceKeys } from "../charge-verify.ts";
import { equalBytes, fromBase64Url, fromHex, toBase64Url } from "../bytes.ts";
import { DEVNET_CHAIN_TAG, PROGRAM_ID, chargeSessionPda, decodeChargeSessionAccount, sha256 } from "../niara.ts";
import { DISC } from "../accounts.ts";
import { consumeNonce, deleteContact, getCharge, insertCharge, issueNonce, listAgentNames, listCharges, listContacts, saveAgentName, saveCharge, saveContact } from "./charge-store.ts";
import { MAX_CONTACTS, contactMessage, parseContactId, validateContactFields, type Contact } from "../contacts.ts";
import { agentNameMessage, validateAgentName, type AgentName } from "../agent-names.ts";
import { CHARGE_CLOCK_SKEW_SEC } from "../charges.ts";

export interface ApiResult {
  status: number;
  body: Record<string, unknown>;
  /** The wallet whose owner just proved control (the route then opens a session). */
  ownerWallet?: string;
  /** When that session ends (default: 12 hours from now). */
  sessionExpiresAt?: number;
}

const ok = (body: Record<string, unknown>, ownerWallet?: string): ApiResult => ({ status: 200, body: { ok: true, ...body }, ownerWallet });
const fail = (status: number, code: string, error: string): ApiResult => ({ status, body: { ok: false, code, error } });

export interface Deps {
  connection: Connection;
  nowSec: number;
}

export async function nonceFor(body: unknown): Promise<ApiResult> {
  const wallet = parseKey((body as { wallet?: unknown })?.wallet, "wallet").toBase58();
  return ok({ nonce: await issueNonce(wallet), chainTag: DEVNET_CHAIN_TAG });
}

/** The signer's time: unix seconds within CHARGE_CLOCK_SKEW_SEC of the server's clock. */
function signedAt(deps: Deps, v: unknown): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v)) throw new ChargeError("at: missing (unix seconds)");
  if (Math.abs(v - deps.nowSec) > CHARGE_CLOCK_SKEW_SEC) throw new ChargeError("at: this device's clock is more than 5 minutes off; set the time automatically and try again");
  return v;
}

/**
 * Lists a charge created on-chain (by the owner's session key, a passkey, or an agent) with its
 * label and message. Needs no signature: the open charge account at ["charge", wallet, reference]
 * IS the authorization, and its label hash must match exactly what is stored.
 */
export async function registerCharge(deps: Deps, body: Record<string, unknown>): Promise<ApiResult> {
  const wallet = parseKey(body.wallet, "wallet");
  const reference = parseKey(body.reference, "reference");
  const { label, message } = validateLabel(body);
  const charge = await readCharge(deps.connection, wallet, reference);
  if (!charge) return fail(409, "not-on-chain", "This charge is not open on-chain (create it first)");
  if (!(await labelMatches(charge.labelHash, label, message))) return fail(409, "label-mismatch", "The label and message do not match the charge created on-chain");
  const entry: ChargeIndex = { v: 3, reference: reference.toBase58(), wallet: wallet.toBase58(), label, message, listedAt: deps.nowSec, deletedAt: null };
  if (!(await insertCharge(entry))) return fail(409, "exists", "This reference is listed under another wallet");
  return ok({ charge: entry });
}

/**
 * Opens the owner's list session: the session key registered on-chain for `wallet`
 * (ChargeSession, not expired, opened by a device still on the wallet) signs a fresh server nonce.
 * The cookie lasts until the session's on-chain expiry.
 */
export async function openSession(deps: Deps, body: Record<string, unknown>): Promise<ApiResult> {
  const wallet = parseKey(body.wallet, "wallet");
  if (typeof body.sessionKey !== "string" || !/^0[23][0-9a-f]{64}$/.test(body.sessionKey)) throw new ChargeError("sessionKey: a compressed P-256 key (hex)");
  if (typeof body.signature !== "string" || !/^[A-Za-z0-9_-]{86}$/.test(body.signature)) throw new ChargeError("signature: 64 bytes, base64url");
  if (typeof body.nonce !== "string") throw new ChargeError("nonce: missing");
  const key = fromHex(body.sessionKey);
  const message = listProofMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, nonce: body.nonce });
  if (!(await consumeNonce(body.nonce, wallet.toBase58()))) throw new ChargeError("this approval was already used or has expired; try again");
  let valid = false;
  try {
    valid = p256.verify(fromBase64Url(body.signature), await sha256(message), key, { prehash: false, lowS: false });
  } catch {
    valid = false;
  }
  if (!valid) throw new ChargeError("the session key's signature is not valid");
  const info = await deps.connection.getAccountInfo(await chargeSessionPda(wallet, key), "confirmed");
  if (!info || !info.owner.equals(PROGRAM_ID) || !equalBytes(info.data.subarray(0, 8), DISC.chargeSession)) {
    throw new ChargeError("this session key is not registered on-chain for the wallet; approve with your passkey again");
  }
  const s = decodeChargeSessionAccount(info.data);
  if (!s.wallet.equals(wallet) || !equalBytes(s.sessionKey, key)) throw new ChargeError("this session belongs to another wallet");
  if (s.expiresAt <= deps.nowSec) throw new ChargeError("the 12-hour charges session has ended; approve with your passkey again");
  if (!(await deviceKeys(deps.connection, wallet)).some((k) => equalBytes(k, s.passkey))) {
    throw new ChargeError("the device that opened this session is no longer on the wallet; approve with your passkey again");
  }
  return { ...ok({ wallet: wallet.toBase58(), expiresAt: s.expiresAt }, wallet.toBase58()), sessionExpiresAt: s.expiresAt };
}

/** Every entry of the session wallet, removed ones included (the browser hides them). */
export async function listFor(wallet: string): Promise<ApiResult> {
  return ok({ charges: await listCharges(wallet) });
}

/**
 * What anyone holding the link may read: the label and message, and for a current charge the
 * state the server read from the chain (readers that act on it read the chain again themselves).
 */
export async function publicCharge(deps: Deps, reference: string): Promise<ApiResult> {
  const ref = parseKey(reference, "reference");
  const r = await getCharge(reference);
  if (!r) return fail(404, "not-found", "No such charge");
  if (isOldCharge(r)) return ok({ charge: publicView(r), state: null });
  const state = await chargeState(deps.connection, new PublicKey(r.wallet), ref);
  return ok({ charge: publicView(r), state: stateJson(state) });
}

/** The owner hides a closed (paid or revoked) charge, or an old one, from the list. Open charges are revoked first. */
export async function removeCharge(deps: Deps, wallet: string, reference: string): Promise<ApiResult> {
  const ref = parseKey(reference, "reference");
  const r = await getCharge(reference);
  if (!r) return fail(404, "not-found", "No such charge");
  if (r.wallet !== wallet) return fail(403, "not-yours", "This charge belongs to another wallet");
  if (!isOldCharge(r)) {
    const state = await chargeState(deps.connection, new PublicKey(r.wallet), ref);
    if (state.state === "open") return fail(409, "still-open", "Revoke an open charge before removing it");
  }
  r.deletedAt = deps.nowSec;
  await saveCharge(r);
  return ok({ charge: r });
}

/**
 * The owner names one agent (lib/agent-names.ts): signed by a passkey, or by the session key inside
 * its delegation. An agent can never name itself. An empty name clears it.
 */
export async function setAgentName(deps: Deps, body: Record<string, unknown>): Promise<ApiResult> {
  const wallet = parseKey(body.wallet, "wallet");
  const agent = parseKey(body.agent, "agent");
  const name = validateAgentName(body.name);
  const proof = parseProof(body.proof);
  if (typeof body.nonce !== "string") throw new ChargeError("nonce: missing");
  const at = signedAt(deps, body.at);
  const message = agentNameMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, agent, name, at, nonce: body.nonce });
  if (!(await consumeNonce(body.nonce, wallet.toBase58()))) throw new ChargeError("this approval was already used or has expired; try again");
  if (proof.kind === "session" && deps.nowSec > proof.delegation.expiresAt) throw new ChargeError("the 12-hour charges session has ended; approve with your passkey again");
  await verifyWriteProof(deps.connection, wallet, message, proof, { allowAgent: false, allowSession: true, activeAt: at });
  const record: AgentName = { wallet: wallet.toBase58(), agent: agent.toBase58(), name, at, nonce: body.nonce, message: toBase64Url(message), proof };
  await saveAgentName(record);
  return ok({ name: record }, proof.kind === "passkey" ? record.wallet : undefined);
}

/** The session wallet's agent names, as stored: the owner's browser shows only those whose signature verifies. */
export async function agentNamesFor(wallet: string): Promise<ApiResult> {
  return ok({ names: await listAgentNames(wallet) });
}

/**
 * The owner saves or deletes one contact (lib/contacts.ts): signed by a passkey, or by the session
 * key inside its delegation. An agent can never write contacts. `op` is "save" or "delete".
 */
export async function setContact(deps: Deps, body: Record<string, unknown>): Promise<ApiResult> {
  const wallet = parseKey(body.wallet, "wallet");
  const op = body.op;
  if (op !== "save" && op !== "delete") return fail(400, "bad-request", "op must be save or delete");
  const id = body.id;
  parseContactId(id);
  const fields = op === "save" ? validateContactFields({ ...(body.fields as object), id }) : undefined;
  const proof = parseProof(body.proof);
  if (typeof body.nonce !== "string") throw new ChargeError("nonce: missing");
  const at = signedAt(deps, body.at);
  const message = contactMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, op, id: id as string, fields, at, nonce: body.nonce });
  if (!(await consumeNonce(body.nonce, wallet.toBase58()))) throw new ChargeError("this approval was already used or has expired; try again");
  if (proof.kind === "session" && deps.nowSec > proof.delegation.expiresAt) throw new ChargeError("the 12-hour charges session has ended; approve with your passkey again");
  await verifyWriteProof(deps.connection, wallet, message, proof, { allowAgent: false, allowSession: true, activeAt: at });
  if (op === "delete") {
    await deleteContact(wallet.toBase58(), id as string);
    return ok({ deleted: id }, proof.kind === "passkey" ? wallet.toBase58() : undefined);
  }
  const record: Contact = { ...fields!, wallet: wallet.toBase58(), at, nonce: body.nonce, message: toBase64Url(message), proof };
  if (!(await saveContact(record, MAX_CONTACTS))) return fail(409, "too-many", `At most ${MAX_CONTACTS} contacts`);
  return ok({ contact: record }, proof.kind === "passkey" ? record.wallet : undefined);
}

/** The session wallet's contacts, as stored: the owner's browser shows only those whose signature verifies. */
export async function contactsFor(wallet: string): Promise<ApiResult> {
  return ok({ contacts: await listContacts(wallet) });
}

/** Maps a ChargeError to 400; anything else is rethrown. */
export async function guard(fn: () => Promise<ApiResult>): Promise<ApiResult> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ChargeError) return fail(400, "refused", e.message);
    throw e;
  }
}
