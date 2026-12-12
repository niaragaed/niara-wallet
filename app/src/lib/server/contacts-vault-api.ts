// The logic behind /api/charges/contacts-vault (docs/contacts-e2e-design.md), kept out of the route
// so it is tested with a fake chain. The server never sees a key or a contact: it stores the
// owner-signed ciphertext vault and the device enrollments, and checks every write's owner
// signature against the wallet's on-chain device keys, as for any other owner record.
//
// W7c: only vault v2 (X-Wing wraps, algorithm ids) and v3 enrollments (X-Wing public keys) are
// accepted. W7d: a local (non-PRF) device enrolls X-Wing + P-256 (MLKEM768-X25519+ECDH-P256) and is
// wrapped for with XWING768+ECDHP256-HKDF256-A256GCM; a W7c local X-Wing-only enrollment is refused
// and pruned like the W7 ones. A stored W7 vault (v1) is still served so a device can upgrade it, and the vault that
// replaces it must move to a higher epoch (a new data key). W7 enrollments (P-256) are pruned.
import "server-only";
import { PublicKey } from "@solana/web3.js";
import { toBase64Url } from "../bytes.ts";
import { ChargeError, CHARGE_CLOCK_SKEW_SEC, parseKey } from "../charges.ts";
import { activeDevices, parseProof, verifyWriteProof } from "../charge-verify.ts";
import { hex } from "../bytes.ts";
import { DEVNET_CHAIN_TAG } from "../niara.ts";
import {
  ContactsCryptoError,
  MAX_RECIPIENTS,
  deleteAllMessage,
  legacyDeleteMessage,
  parseLegacyVault,
  parseRecipient,
  parseTombstone,
  parseVault,
  passkeySigned,
  recipientKeyFrom,
  recipientKeyId,
  recipientMessage,
  vaultMessage,
  type LegacyVault,
  type Recipient,
  type Tombstone,
  type Vault,
} from "../contacts-crypto.ts";
import { consumeNonce } from "./charge-store.ts";
import { deleteAllRecipients, deleteLegacyHash, deleteRecipients, getVaultRaw, legacyCount, listRecipientEntries, putVaultIf, saveRecipient } from "./contacts-vault-store.ts";
import type { ApiResult, Deps } from "./charges-api.ts";
import { countOwnerWrite } from "./limits.ts";

/** Request body limit of this route: a full vault (200 contacts, base64url, 32 X-Wing wraps) and its proof. */
export const VAULT_BODY_BYTES = 256 * 1024;

const ok = (body: Record<string, unknown>, ownerWallet?: string): ApiResult => ({ status: 200, body: { ok: true, ...body }, ownerWallet });
const fail = (status: number, code: string, error: string): ApiResult => ({ status, body: { ok: false, code, error } });

function signedAt(deps: Deps, v: unknown): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v)) throw new ChargeError("at: missing (unix seconds)");
  if (Math.abs(v - deps.nowSec) > CHARGE_CLOCK_SKEW_SEC) throw new ChargeError("at: this device's clock is more than 5 minutes off; set the time automatically and try again");
  return v;
}

const asCharge = <T>(fn: () => T): T => {
  try {
    return fn();
  } catch (e) {
    if (e instanceof ContactsCryptoError) throw new ChargeError(e.message);
    throw e;
  }
};

/** The version and epoch of what is stored (a v2 vault, a W7 vault or a tombstone). */
const head = (raw: string): { v: unknown; seq: number; epoch: number } => {
  try {
    const o = JSON.parse(raw) as { v?: unknown; seq?: unknown; epoch?: unknown };
    return { v: o.v, seq: typeof o.seq === "number" ? o.seq : 0, epoch: typeof o.epoch === "number" ? o.epoch : 0 };
  } catch {
    return { v: null, seq: 0, epoch: 0 };
  }
};
const seqOf = (raw: string) => head(raw).seq;

/** `seq` follows the stored version by one; with nothing stored (prevSeq 0) any version from 1 (a device restoring its copy continues after what it saw). */
function checkSeq(seq: number, prevSeq: unknown): number {
  if (typeof prevSeq !== "number" || !Number.isSafeInteger(prevSeq) || prevSeq < 0) throw new ChargeError("prevSeq: the stored version");
  if (prevSeq === 0 ? seq < 1 : seq !== prevSeq + 1) throw new ChargeError("seq: the vault must be the stored version plus one");
  return prevSeq;
}

/** Enrollments that parse as v3 and belong to a device on the wallet now. */
async function currentRecipients(wallet: string): Promise<{ keep: Recipient[]; drop: string[] }> {
  const keep: Recipient[] = [];
  const drop: string[] = [];
  for (const [field, raw] of await listRecipientEntries(wallet)) {
    try {
      keep.push(parseRecipient(JSON.parse(raw)));
    } catch {
      drop.push(field); // a W7 (P-256) or malformed record: readers refuse it anyway
    }
  }
  return { keep, drop };
}

/** The session wallet's vault (v2), or the W7 vault still to upgrade, or the deletion marker; its device enrollments; how many plaintext records are left. */
export async function vaultFor(wallet: string): Promise<ApiResult> {
  const raw = await getVaultRaw(wallet);
  let vault: Vault | null = null;
  let v1: LegacyVault | null = null;
  let deleted: Tombstone | null = null;
  let refusedDeletion: { seq: number; epoch: number } | null = null;
  if (raw) {
    const v = head(raw).v;
    try {
      const o = JSON.parse(raw) as unknown;
      if (v === 2) vault = parseVault(o);
      else if (v === 1) v1 = parseLegacyVault(o);
      else if (v === "deleted") {
        const t = parseTombstone(o);
        // W7e: a deletion counts only when a device's passkey signed it. A W7c tombstone signed by the
        // charges session key is not served as one: only where the next vault goes (no proof, no
        // nonce). Devices then keep and write back their list after it (contacts-engine.ts).
        if (passkeySigned(t)) deleted = t;
        else refusedDeletion = { seq: t.seq, epoch: t.epoch };
      }
    } catch {
      // unreadable: served as nothing (a device then writes its own copy back, contacts-engine.ts)
    }
  }
  return ok({ vault, v1, deleted, refusedDeletion, recipients: (await currentRecipients(wallet)).keep, legacy: await legacyCount(wallet) });
}

/**
 * The owner's proof over `message`. `passkeyOnly`: the reason a WebAuthn assertion of a device's
 * passkey is required (the charges session key is refused), for enrollments and "Delete all".
 */
async function ownerProof(deps: Deps, wallet: PublicKey, message: Uint8Array, body: Record<string, unknown>, at: number, passkeyOnly?: string) {
  const allowSession = passkeyOnly === undefined;
  const proof = parseProof(body.proof);
  if (!allowSession && proof.kind !== "passkey") throw new ChargeError(passkeyOnly);
  if (typeof body.nonce !== "string") throw new ChargeError("nonce: missing");
  if (!(await consumeNonce(body.nonce, wallet.toBase58()))) throw new ChargeError("this approval was already used or has expired; try again");
  if (proof.kind === "session" && deps.nowSec > proof.delegation.expiresAt) throw new ChargeError("the 12-hour charges session has ended; approve with your passkey again");
  const signer = await verifyWriteProof(deps.connection, wallet, message, proof, { allowAgent: false, allowSession, activeAt: at });
  // The wallet's budget (the main limit, W7e) counts only writes its owner signed.
  await countOwnerWrite(wallet.toBase58());
  return { proof, signer };
}

/** Drops enrollments of devices no longer on the wallet, and any that is not v3. */
async function pruneRecipients(deps: Deps, wallet: PublicKey): Promise<void> {
  const active = new Set((await activeDevices(deps.connection, wallet)).map((k) => hex(k.pubkey)));
  const { keep, drop } = await currentRecipients(wallet.toBase58());
  const gone = await Promise.all(keep.filter((r) => !active.has(r.device)).map((r) => recipientKeyId(recipientKeyFrom(r))));
  await deleteRecipients(wallet.toBase58(), [...drop, ...gone]);
}

/**
 * Stores a new vault version: v2 only (unknown algorithm ids refused), owner-signed over its
 * ciphertext, at exactly the stored `seq + 1` (`prevSeq` must be the stored seq, 0 for none), never
 * at a lower epoch; replacing a W7 vault or a deletion needs a higher epoch (a new data key).
 * Enrollments of devices no longer on the wallet, and W7 enrollments, are dropped.
 */
export async function writeVault(deps: Deps, body: Record<string, unknown>): Promise<ApiResult> {
  const wallet = parseKey(body.wallet, "wallet");
  const vault = asCharge(() => parseVault(body.vault));
  if (vault.wallet !== wallet.toBase58()) throw new ChargeError("the vault names another wallet");
  const prevSeq = checkSeq(vault.seq, body.prevSeq);
  const at = signedAt(deps, vault.at);
  const message = await vaultMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, epoch: vault.epoch, seq: vault.seq, wraps: vault.wraps, box: vault.box, at, nonce: vault.nonce });
  if (vault.message !== toBase64Url(message)) throw new ChargeError("the vault does not match what was signed");
  const { proof } = await ownerProof(deps, wallet, message, { proof: vault.proof, nonce: vault.nonce }, at);
  const result = await putVaultIf(wallet.toBase58(), prevSeq, JSON.stringify(vault), seqOf, (raw) => {
    if (!raw) return;
    const cur = head(raw);
    if (vault.epoch < cur.epoch) throw new ChargeError("epoch: a vault never goes back to an older data key");
    if (cur.v !== 2 && vault.epoch <= cur.epoch) throw new ChargeError("epoch: the vault after a W7 vault or a deletion uses a new data key");
  });
  if (result === "busy") return fail(409, "busy", "Another write is in progress; try again");
  if (result === "conflict") return fail(409, "conflict", "The contacts changed on another device; try again");
  await pruneRecipients(deps, wallet);
  return ok({ seq: vault.seq }, proof.kind === "passkey" ? wallet.toBase58() : undefined);
}

/**
 * A device enrolls its own contacts key (the binding, W7b; v3 in W7c): a WebAuthn assertion of that
 * device's passkey (no session key) over its X-Wing public key and the passkey's credential id hash,
 * both matching a device on the wallet now. Readers check the same again before wrapping
 * (contacts-crypto.ts recipientValid): this check only keeps junk out of the store, it is not what
 * the security rests on.
 */
export async function writeRecipient(deps: Deps, body: Record<string, unknown>): Promise<ApiResult> {
  const wallet = parseKey(body.wallet, "wallet");
  const r = asCharge(() => parseRecipient(body.recipient));
  const at = signedAt(deps, r.at);
  const message = asCharge(() => recipientMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, device: r.device, cred: r.cred, alg: r.alg, pub: r.pub, ec: r.ec, kind: r.kind, at, nonce: r.nonce }));
  if (r.message !== toBase64Url(message)) throw new ChargeError("the enrollment does not match what was signed");
  const { proof, signer } = await ownerProof(deps, wallet, message, { proof: r.proof, nonce: r.nonce }, at, "a device key is enrolled with that device's passkey only");
  if (signer.kind !== "owner" || signer.passkey !== r.device) throw new ChargeError("a device enrolls only its own key");
  const device = (await activeDevices(deps.connection, wallet)).find((k) => hex(k.pubkey) === r.device);
  if (!device) throw new ChargeError("this device is not on the wallet");
  if (hex(device.credentialIdHash) !== r.cred) throw new ChargeError("the credential does not match this device's passkey on-chain");
  await pruneRecipients(deps, wallet);
  const id = await recipientKeyId(recipientKeyFrom(r));
  if (!(await saveRecipient(wallet.toBase58(), id, JSON.stringify(r), MAX_RECIPIENTS))) return fail(409, "too-many", `At most ${MAX_RECIPIENTS} device keys`);
  return ok({ recipient: id }, proof.kind === "passkey" ? wallet.toBase58() : undefined);
}

/**
 * Deletes the pre-W7 plaintext hash, once the owner's device has written the vault, read it back and
 * found every contact in it: owner-signed, and only when the stored vault reached `seq`. Runs
 * exactly `DEL niara-wallet:contacts:<wallet>`.
 */
export async function deleteLegacy(deps: Deps, body: Record<string, unknown>): Promise<ApiResult> {
  const wallet = parseKey(body.wallet, "wallet");
  const seq = body.seq;
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 1) throw new ChargeError("seq: the vault version holding the contacts");
  const at = signedAt(deps, body.at);
  if (typeof body.nonce !== "string") throw new ChargeError("nonce: missing");
  const message = legacyDeleteMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, seq, at, nonce: body.nonce });
  const raw = await getVaultRaw(wallet.toBase58());
  if (!raw || head(raw).v !== 2 || seqOf(raw) < seq) return fail(409, "no-vault", "The encrypted contacts are not stored yet; the plaintext ones are kept");
  const { proof } = await ownerProof(deps, wallet, message, body, at);
  const deleted = await deleteLegacyHash(wallet.toBase58());
  return ok({ deleted }, proof.kind === "passkey" ? wallet.toBase58() : undefined);
}

/**
 * "Delete all contacts": an owner-signed tombstone replaces the stored vault (at the stored seq + 1,
 * never at a lower epoch), then every enrollment (`DEL niara-wallet:contacts-recipients:<wallet>`)
 * and any plaintext record (`DEL niara-wallet:contacts:<wallet>`) are deleted. What stays is the
 * tombstone: wallet, version, epoch, time, nonce and the signature, no ciphertext and no key.
 * W7d: signed by a device's passkey only. The 12-hour charges session key (a key in IndexedDB that
 * signs without a prompt) is refused, so whoever holds it cannot wipe every contact.
 */
export async function deleteAll(deps: Deps, body: Record<string, unknown>): Promise<ApiResult> {
  const wallet = parseKey(body.wallet, "wallet");
  const t = asCharge(() => parseTombstone(body.tombstone));
  if (t.wallet !== wallet.toBase58()) throw new ChargeError("the deletion names another wallet");
  const prevSeq = checkSeq(t.seq, body.prevSeq);
  const at = signedAt(deps, t.at);
  const message = deleteAllMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, seq: t.seq, epoch: t.epoch, at, nonce: t.nonce });
  if (t.message !== toBase64Url(message)) throw new ChargeError("the deletion does not match what was signed");
  const { proof, signer } = await ownerProof(deps, wallet, message, { proof: t.proof, nonce: t.nonce }, at, "deleting all contacts needs this device's passkey");
  if (signer.kind !== "owner") throw new ChargeError("only the wallet's owner can delete the contacts");
  const result = await putVaultIf(wallet.toBase58(), prevSeq, JSON.stringify(t), seqOf, (raw) => {
    if (raw && t.epoch < head(raw).epoch) throw new ChargeError("epoch: the deletion names an older data key than the stored one");
  });
  if (result === "busy") return fail(409, "busy", "Another write is in progress; try again");
  if (result === "conflict") return fail(409, "conflict", "The contacts changed on another device; try again");
  await deleteAllRecipients(wallet.toBase58());
  const legacy = await deleteLegacyHash(wallet.toBase58());
  return ok({ seq: t.seq, legacy }, proof.kind === "passkey" ? wallet.toBase58() : undefined);
}

/** POST /api/charges/contacts-vault { action: "vault" | "recipient" | "delete-legacy" | "delete-all", ... }. */
export function vaultAction(deps: Deps, body: Record<string, unknown>): Promise<ApiResult> {
  if (body.action === "vault") return writeVault(deps, body);
  if (body.action === "recipient") return writeRecipient(deps, body);
  if (body.action === "delete-legacy") return deleteLegacy(deps, body);
  if (body.action === "delete-all") return deleteAll(deps, body);
  return Promise.resolve(fail(400, "bad-request", "action must be vault, recipient, delete-legacy or delete-all"));
}
