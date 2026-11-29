// The logic behind /api/charges/*, kept out of the route files so it is tested with a fake chain.
// See lib/charges.ts for the rules: no expiry, writes proved by the wallet's own keys (and stored
// with their proof, so readers can check them: lib/charge-verify.ts), reading through a 12-hour
// session opened by one passkey.
import "server-only";
import { PublicKey, type Connection } from "@solana/web3.js";
import {
  CHARGE_CLOCK_SKEW_SEC,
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
import { checkRecord, parseProof, verifiedStatus, verifyWriteProof } from "../charge-verify.ts";
import { toBase64Url } from "../bytes.ts";
import { DEVNET_CHAIN_TAG } from "../niara.ts";
import { verifyPayment, type PaymentVerdict } from "../payment-proof.ts";
import { consumeNonce, getCharge, insertCharge, issueNonce, listCharges, saveCharge } from "./charge-store.ts";
import { tokenProgramOf } from "./payment.ts";

export interface ApiResult {
  status: number;
  body: Record<string, unknown>;
  /** The wallet whose owner just proved control with a passkey (the route then opens a session). */
  ownerWallet?: string;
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
  extra: { fields?: ReturnType<typeof validateFields>; reference?: string },
  allowAgent: boolean,
) {
  const wallet = parseKey(body.wallet, "wallet");
  const proof = parseProof(body.proof);
  if (typeof body.nonce !== "string") throw new ChargeError("nonce: missing");
  const at = signedAt(deps, body.at);
  const message = chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, action, nonce: body.nonce, at, ...extra });
  if (!(await consumeNonce(body.nonce, wallet.toBase58()))) throw new ChargeError("this approval was already used or has expired; try again");
  const by = await verifyWriteProof(deps.connection, wallet, message, proof, { allowAgent, activeAt: deps.nowSec });
  const signed: SignedWrite = { message: toBase64Url(message), nonce: body.nonce, at, proof };
  return { wallet, by, signed };
}

export async function createCharge(deps: Deps, body: Record<string, unknown>): Promise<ApiResult> {
  const fields = validateFields(body.fields);
  const { wallet, by, signed } = await prove(deps, body, "create", { fields }, true);
  const record: ChargeRecord = {
    v: 2,
    ...fields,
    wallet: wallet.toBase58(),
    createdAt: signed.at,
    createdBy: by,
    created: signed,
    revokedAt: null,
    revocation: null,
    deletedAt: null,
    deletion: null,
    final: null,
  };
  if (!(await insertCharge(record))) return fail(409, "exists", "A charge with this reference already exists");
  return ok({ charge: record }, by.kind === "owner" ? record.wallet : undefined);
}

export async function changeCharge(deps: Deps, reference: string, body: Record<string, unknown>): Promise<ApiResult> {
  parseKey(reference, "reference");
  const action = body.action;
  if (action !== "revoke" && action !== "delete") return fail(400, "bad-request", "action must be revoke or delete");
  const record = await getCharge(reference);
  if (!record) return fail(404, "not-found", "No such charge");
  const { wallet, by, signed } = await prove(deps, body, action, { reference }, false);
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

export async function openSession(deps: Deps, body: Record<string, unknown>): Promise<ApiResult> {
  const { wallet } = await prove(deps, body, "session", {}, false);
  return ok({ wallet: wallet.toBase58() }, wallet.toBase58());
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

/** Maps a ChargeError to 400; anything else is rethrown. */
export async function guard(fn: () => Promise<ApiResult>): Promise<ApiResult> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ChargeError) return fail(400, "refused", e.message);
    throw e;
  }
}
