// The logic behind /api/charges/contacts-vault (docs/contacts-e2e-design.md), kept out of the route
// so it is tested with a fake chain. The server never sees a key or a contact: it stores the
// owner-signed ciphertext vault and the device enrollments, and checks every write's owner
// signature against the wallet's on-chain device keys, as for any other owner record.
import "server-only";
import { PublicKey } from "@solana/web3.js";
import { toBase64Url } from "../bytes.ts";
import { ChargeError, CHARGE_CLOCK_SKEW_SEC, parseKey } from "../charges.ts";
import { activeDevices, deviceKeys, parseProof, verifyWriteProof } from "../charge-verify.ts";
import { hex } from "../bytes.ts";
import { DEVNET_CHAIN_TAG } from "../niara.ts";
import { ContactsCryptoError, MAX_RECIPIENTS, legacyDeleteMessage, parseRecipient, parseVault, recipientMessage, vaultMessage, type Recipient, type Vault } from "../contacts-crypto.ts";
import { consumeNonce } from "./charge-store.ts";
import { deleteLegacyHash, deleteRecipients, getVaultRaw, legacyCount, listRecipientsRaw, putVaultIf, saveRecipient } from "./contacts-vault-store.ts";
import type { ApiResult, Deps } from "./charges-api.ts";

/** Request body limit of this route: a full vault (200 contacts, base64url) and its proof. */
export const VAULT_BODY_BYTES = 160 * 1024;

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

const seqOf = (raw: string) => {
  try {
    const s = (JSON.parse(raw) as { seq?: unknown }).seq;
    return typeof s === "number" ? s : 0;
  } catch {
    return 0;
  }
};

function storedRecipients(raws: readonly string[]): Recipient[] {
  const out: Recipient[] = [];
  for (const raw of raws) {
    try {
      out.push(parseRecipient(JSON.parse(raw)));
    } catch {
      // skip a malformed record: readers would refuse it anyway
    }
  }
  return out;
}

/** The session wallet's vault (or null), its device enrollments, and how many plaintext records are left. */
export async function vaultFor(wallet: string): Promise<ApiResult> {
  const raw = await getVaultRaw(wallet);
  let vault: Vault | null = null;
  if (raw) {
    try {
      vault = parseVault(JSON.parse(raw));
    } catch {
      vault = null;
    }
  }
  return ok({ vault, recipients: storedRecipients(await listRecipientsRaw(wallet)), legacy: await legacyCount(wallet) });
}

async function ownerProof(deps: Deps, wallet: PublicKey, message: Uint8Array, body: Record<string, unknown>, at: number, allowSession = true) {
  const proof = parseProof(body.proof);
  if (!allowSession && proof.kind !== "passkey") throw new ChargeError("a device key is enrolled with that device's passkey only");
  if (typeof body.nonce !== "string") throw new ChargeError("nonce: missing");
  if (!(await consumeNonce(body.nonce, wallet.toBase58()))) throw new ChargeError("this approval was already used or has expired; try again");
  if (proof.kind === "session" && deps.nowSec > proof.delegation.expiresAt) throw new ChargeError("the 12-hour charges session has ended; approve with your passkey again");
  const signer = await verifyWriteProof(deps.connection, wallet, message, proof, { allowAgent: false, allowSession, activeAt: at });
  return { proof, signer };
}

/**
 * Stores a new vault version: owner-signed over its ciphertext, at exactly the stored `seq + 1`
 * (`prevSeq` must be the stored seq, 0 for the first), never at a lower epoch. Enrollments of
 * devices no longer on the wallet are dropped.
 */
export async function writeVault(deps: Deps, body: Record<string, unknown>): Promise<ApiResult> {
  const wallet = parseKey(body.wallet, "wallet");
  const vault = asCharge(() => parseVault(body.vault));
  if (vault.wallet !== wallet.toBase58()) throw new ChargeError("the vault names another wallet");
  const prevSeq = body.prevSeq;
  if (typeof prevSeq !== "number" || !Number.isSafeInteger(prevSeq) || prevSeq < 0 || vault.seq !== prevSeq + 1) throw new ChargeError("seq: the vault must be the stored version plus one");
  const at = signedAt(deps, vault.at);
  const message = await vaultMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, epoch: vault.epoch, seq: vault.seq, wraps: vault.wraps, box: vault.box, at, nonce: vault.nonce });
  if (vault.message !== toBase64Url(message)) throw new ChargeError("the vault does not match what was signed");
  const { proof } = await ownerProof(deps, wallet, message, { proof: vault.proof, nonce: vault.nonce }, at);
  const result = await putVaultIf(wallet.toBase58(), prevSeq, JSON.stringify(vault), seqOf, (raw) => {
    const cur = raw ? (JSON.parse(raw) as { epoch?: number }).epoch ?? 0 : 0;
    if (vault.epoch < cur) throw new ChargeError("epoch: a vault never goes back to an older data key");
  });
  if (result === "busy") return fail(409, "busy", "Another write is in progress; try again");
  if (result === "conflict") return fail(409, "conflict", "The contacts changed on another device; try again");
  // Device keys of devices removed from the wallet are dropped (their wraps went with the rotation).
  const active = new Set((await deviceKeys(deps.connection, wallet)).map(hex));
  const gone = storedRecipients(await listRecipientsRaw(wallet.toBase58())).filter((r) => !active.has(r.device));
  await deleteRecipients(wallet.toBase58(), gone.map((r) => r.pub));
  return ok({ seq: vault.seq }, proof.kind === "passkey" ? wallet.toBase58() : undefined);
}

/**
 * A device enrolls its own contacts key (the binding, W7b): a WebAuthn assertion of that device's
 * passkey (no session key) over the key and the passkey's credential id hash, both matching a device
 * on the wallet now. Readers check the same again before wrapping (contacts-crypto.ts recipientValid):
 * this check only keeps junk out of the store, it is not what the security rests on.
 */
export async function writeRecipient(deps: Deps, body: Record<string, unknown>): Promise<ApiResult> {
  const wallet = parseKey(body.wallet, "wallet");
  const r = asCharge(() => parseRecipient(body.recipient));
  const at = signedAt(deps, r.at);
  const message = asCharge(() => recipientMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, device: r.device, cred: r.cred, pub: r.pub, kind: r.kind, at, nonce: r.nonce }));
  if (r.message !== toBase64Url(message)) throw new ChargeError("the enrollment does not match what was signed");
  const { proof, signer } = await ownerProof(deps, wallet, message, { proof: r.proof, nonce: r.nonce }, at, false);
  if (signer.kind !== "owner" || signer.passkey !== r.device) throw new ChargeError("a device enrolls only its own key");
  const device = (await activeDevices(deps.connection, wallet)).find((k) => hex(k.pubkey) === r.device);
  if (!device) throw new ChargeError("this device is not on the wallet");
  if (hex(device.credentialIdHash) !== r.cred) throw new ChargeError("the credential does not match this device's passkey on-chain");
  if (!(await saveRecipient(wallet.toBase58(), r.pub, JSON.stringify(r), MAX_RECIPIENTS))) return fail(409, "too-many", `At most ${MAX_RECIPIENTS} device keys`);
  return ok({ recipient: r.pub }, proof.kind === "passkey" ? wallet.toBase58() : undefined);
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
  if (!raw || seqOf(raw) < seq) return fail(409, "no-vault", "The encrypted contacts are not stored yet; the plaintext ones are kept");
  const { proof } = await ownerProof(deps, wallet, message, body, at);
  const deleted = await deleteLegacyHash(wallet.toBase58());
  return ok({ deleted }, proof.kind === "passkey" ? wallet.toBase58() : undefined);
}

/** POST /api/charges/contacts-vault { action: "vault" | "recipient" | "delete-legacy", ... }. */
export function vaultAction(deps: Deps, body: Record<string, unknown>): Promise<ApiResult> {
  if (body.action === "vault") return writeVault(deps, body);
  if (body.action === "recipient") return writeRecipient(deps, body);
  if (body.action === "delete-legacy") return deleteLegacy(deps, body);
  return Promise.resolve(fail(400, "bad-request", "action must be vault, recipient or delete-legacy"));
}
