// The logic behind /api/charges/*, kept out of the route files so it is tested with a fake chain.
// See lib/charges.ts for the rules: no expiry, writes proved by the wallet's own keys (and stored
// with their proof, so readers can check them: lib/charge-verify.ts), reading through a 12-hour
// session opened by one passkey.
import "server-only";
import { PublicKey, type Connection } from "@solana/web3.js";
import {
  CHARGE_CLOCK_SKEW_SEC,
  CHARGE_SESSION_TTL_SEC,
  ChargeError,
  chargeMessage,
  chargeStatus,
  finalFor,
  parseKey,
  publicView,
  validateFields,
  type ChargeAction,
  type ChargeRecord,
  type SignedWrite,
} from "../charges.ts";
import { checkRecord, parseDelegation, parseProof, verifiedStatus, verifyDelegation, verifyWriteProof } from "../charge-verify.ts";
import { toBase64Url } from "../bytes.ts";
import { DEVNET_CHAIN_TAG } from "../niara.ts";
import { verifyPayment, type PaymentVerdict } from "../payment-proof.ts";
import { consumeNonce, deleteContact, getCharge, insertCharge, issueNonce, listAgentNames, listCharges, listContacts, saveAgentName, saveCharge, saveContact } from "./charge-store.ts";
import { MAX_CONTACTS, contactMessage, parseContactId, validateContactFields, type Contact } from "../contacts.ts";
import { agentNameMessage, validateAgentName, type AgentName } from "../agent-names.ts";
import { tokenProgramOf } from "./payment.ts";

export interface ApiResult {
  status: number;
  body: Record<string, unknown>;
  /** The wallet whose owner just proved control with a passkey (the route then opens a session). */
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

/** Checks nonce and proof for `action` on `wallet`, and returns the write as it is stored. Throws ChargeError. */
async function prove(
  deps: Deps,
  body: Record<string, unknown>,
  action: ChargeAction,
  extra: { fields?: ReturnType<typeof validateFields>; reference?: string; createdAt?: number },
  allow: { agent: boolean; session: boolean },
) {
  const wallet = parseKey(body.wallet, "wallet");
  const proof = parseProof(body.proof);
  if (typeof body.nonce !== "string") throw new ChargeError("nonce: missing");
  const at = signedAt(deps, body.at);
  const message = chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, action, nonce: body.nonce, at, ...extra });
  if (!(await consumeNonce(body.nonce, wallet.toBase58()))) throw new ChargeError("this approval was already used or has expired; try again");
  // An agent must be active now; a session key's delegation must cover the signed time AND now.
  if (proof.kind === "session" && deps.nowSec > proof.delegation.expiresAt) throw new ChargeError("the 12-hour charges session has ended; approve with your passkey again");
  const by = await verifyWriteProof(deps.connection, wallet, message, proof, { allowAgent: allow.agent, allowSession: allow.session, activeAt: proof.kind === "session" ? at : deps.nowSec });
  const signed: SignedWrite = { message: toBase64Url(message), nonce: body.nonce, at, proof };
  return { wallet, by, signed };
}

export async function createCharge(deps: Deps, body: Record<string, unknown>): Promise<ApiResult> {
  const fields = validateFields(body.fields);
  const { wallet, by, signed } = await prove(deps, body, "create", { fields }, { agent: true, session: true });
  const record: ChargeRecord = {
    v: 2,
    ...fields,
    wallet: wallet.toBase58(),
    createdAt: signed.at,
    createdBy: by,
    created: signed,
    revokedAt: null,
    revocation: null,
    resignedAt: null,
    deletedAt: null,
    deletion: null,
    final: null,
  };
  if (!(await insertCharge(record))) return fail(409, "exists", "A charge with this reference already exists");
  // Only a direct passkey assertion opens (or extends) the list session; a session key does not outlive its delegation.
  return ok({ charge: record }, signed.proof.kind === "passkey" ? record.wallet : undefined);
}

export async function changeCharge(deps: Deps, reference: string, body: Record<string, unknown>): Promise<ApiResult> {
  parseKey(reference, "reference");
  const action = body.action;
  if (action === "reissue") return reissueCharge(deps, reference, body);
  if (action !== "revoke" && action !== "delete") return fail(400, "bad-request", "action must be revoke, delete or reissue");
  const record = await getCharge(reference);
  if (!record) return fail(404, "not-found", "No such charge");
  const { wallet, by, signed } = await prove(deps, body, action, { reference }, { agent: false, session: false });
  if (record.wallet !== wallet.toBase58()) return fail(403, "not-yours", "This charge belongs to another wallet");
  // A revocation stored without a valid proof (written into the store) is ignored, so the owner can revoke again.
  const status = verifiedStatus(chargeStatus(record), await checkRecord(deps.connection, record));
  if (action === "revoke") {
    if (status !== "open") return fail(409, "not-open", "Only an open charge can be revoked");
    record.revokedAt = signed.at;
    record.revocation = signed;
  } else {
    if (status === "open") return fail(409, "still-open", "Revoke an open charge before deleting it");
    record.deletedAt = signed.at;
    record.deletion = signed;
  }
  await saveCharge(record);
  return ok({ charge: record }, by.kind === "owner" ? record.wallet : undefined);
}

/**
 * The owner signs an open charge again with the current device (a passkey, or the session key it
 * delegated to), before removing the device that created it. The signed message is the create
 * message over the STORED fields, so nothing but the proof, the signer and createdAt changes. Only
 * an open charge created by one of the owner's devices, whose creation still verifies, qualifies.
 */
async function reissueCharge(deps: Deps, reference: string, body: Record<string, unknown>): Promise<ApiResult> {
  const record = await getCharge(reference);
  if (!record) return fail(404, "not-found", "No such charge");
  const fields = validateFields(record);
  const { wallet, by, signed } = await prove(deps, body, "reissue", { fields, createdAt: record.createdAt }, { agent: false, session: true });
  if (record.wallet !== wallet.toBase58()) return fail(403, "not-yours", "This charge belongs to another wallet");
  if (record.createdBy.kind !== "owner") return fail(409, "not-owner-charge", "Only a charge created by one of your devices can be signed again");
  const check = await checkRecord(deps.connection, record);
  if (check.create !== "verified") return fail(409, "not-verified", "This charge's record does not verify; create it again instead");
  if (verifiedStatus(chargeStatus(record), check) !== "open") return fail(409, "not-open", "Only an open charge can be signed again");
  record.created = signed;
  record.resignedAt = signed.at;
  record.createdBy = by;
  await saveCharge(record);
  return ok({ charge: record });
}

/**
 * Opens the owner's 12-hour charges session: `delegation` is one passkey assertion over a
 * session key the browser generated (lib/charges.ts, SessionDelegation), on a fresh server nonce.
 * The cookie lasts until the delegation's expiry.
 */
export async function openSession(deps: Deps, body: Record<string, unknown>): Promise<ApiResult> {
  const wallet = parseKey(body.wallet, "wallet");
  const d = parseDelegation(body.delegation);
  if (d.expiresAt <= deps.nowSec || d.expiresAt > deps.nowSec + CHARGE_SESSION_TTL_SEC + CHARGE_CLOCK_SKEW_SEC) throw new ChargeError("expiresAt: at most 12 hours from now");
  if (!(await consumeNonce(d.nonce, wallet.toBase58()))) throw new ChargeError("this approval was already used or has expired; try again");
  await verifyDelegation(deps.connection, wallet, d);
  return { ...ok({ wallet: wallet.toBase58(), expiresAt: d.expiresAt }, wallet.toBase58()), sessionExpiresAt: d.expiresAt };
}

/**
 * Every charge of the session wallet, removed ones included: the owner's browser hides a removed
 * charge only once the removal's proof verifies (a removal written into the store is ignored).
 */
export async function listFor(wallet: string): Promise<ApiResult> {
  return ok({ charges: await listCharges(wallet) });
}

export async function publicCharge(reference: string): Promise<ApiResult> {
  parseKey(reference, "reference");
  const r = await getCharge(reference);
  return r ? ok({ charge: publicView(r) }) : fail(404, "not-found", "No such charge");
}

/** The shared paid rule for one registered charge, on the server's own RPC. */
export async function verifyCharge(connection: Connection, r: ChargeRecord): Promise<PaymentVerdict> {
  const recipient = new PublicKey(r.wallet);
  const asset = r.mint === null ? ({ kind: "sol" } as const) : { kind: "token" as const, mint: new PublicKey(r.mint), tokenProgram: await tokenProgramOf(connection, new PublicKey(r.mint)) };
  return verifyPayment(connection, { reference: new PublicKey(r.reference), recipient, asset, amount: BigInt(r.amount) });
}

/**
 * Re-checks the session wallet's charges that are not final yet (at most 10 per call) and caches
 * a final state (paid, paid after revocation) so it is never queried again. Invalid payments are
 * reported but change nothing: the charge stays open.
 */
export async function checkCharges(deps: Deps, wallet: string, body: Record<string, unknown>): Promise<ApiResult> {
  const refs = Array.isArray(body.references) ? body.references.filter((r): r is string => typeof r === "string").slice(0, 10) : [];
  const results: Record<string, unknown>[] = [];
  for (const ref of refs) {
    const r = await getCharge(ref);
    if (!r || r.wallet !== wallet || r.final) continue;
    const v = await verifyCharge(deps.connection, r);
    if (v.state === "paid") {
      r.final = finalFor(r, v.payments[0]!, v.payments.length, deps.nowSec);
      await saveCharge(r);
    }
    results.push({ reference: ref, charge: r, verdict: v.state, invalid: v.state === "unpaid" ? [] : v.invalid, payments: v.state === "paid" ? v.payments.length : 0 });
  }
  return ok({ results });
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
