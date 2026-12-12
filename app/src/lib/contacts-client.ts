// The browser's encrypted contacts (docs/contacts-e2e-design.md): wires the engine
// (contacts-engine.ts) to this browser's IndexedDB (contacts-local.ts), the server
// (/api/charges/contacts-vault through charges-client.ts), the chain and this device's passkey.
import { connection } from "./chain.ts";
import { hex } from "./bytes.ts";
import { cachedReader } from "./charge-verify.ts";
import { contactsApi, openChargesSession, ownerProof, passkeyAssertion, resumeListSession } from "./charges-client.ts";
import { prfSalt, type ContactEntry } from "./contacts-crypto.ts";
import { ContactsNeedSession, cachedContacts, deleteAll, mutate, sync, unlock, type EngineDeps, type SyncOptions, type SyncResult } from "./contacts-engine.ts";
import { browserLocalStore, indexedDbUsable } from "./contacts-local.ts";
import { DEVNET_CHAIN_TAG } from "./niara.ts";
import { evaluatePrf, prfMaybeSupported } from "./passkey.ts";
import type { Session } from "./session.ts";

/** Why contacts cannot work in this browser (payments always do). */
export type ContactsBlocker = "webcrypto" | "indexeddb" | "webauthn";

/** null when this browser has everything contacts need. Never throws. */
export async function contactsBlocker(): Promise<ContactsBlocker | null> {
  try {
    if (typeof window === "undefined" || !window.isSecureContext || !globalThis.crypto?.subtle) return "webcrypto";
    if (!window.PublicKeyCredential || !navigator.credentials) return "webauthn";
    if (!(await indexedDbUsable())) return "indexeddb";
    return null;
  } catch {
    return "webcrypto";
  }
}

async function deps(session: Session): Promise<EngineDeps> {
  const wallet = session.wallet.toBase58();
  const cred = hex(new Uint8Array(await crypto.subtle.digest("SHA-256", session.credentialId as BufferSource)));
  return {
    wallet: session.wallet,
    chainTag: DEVNET_CHAIN_TAG,
    // Fresh per operation: a removal must be seen as soon as it is confirmed.
    chain: cachedReader(connection()),
    api: contactsApi(session),
    signer: { device: hex(session.passkeyPubkey), cred, prove: (m) => ownerProof(session, m), assert: (m) => passkeyAssertion(session, m) },
    local: browserLocalStore(wallet),
    now: () => Math.floor(Date.now() / 1000),
  };
}

/**
 * Reads, checks and opens the vault (rotating, granting and migrating when due). Throws
 * ContactsNeedSession without a charges session. `interactive`: a passkey prompt is allowed (to
 * sign this device's key binding); without it a binding to sign gives "locked".
 */
export async function syncContacts(session: Session, opts: SyncOptions = {}): Promise<SyncResult> {
  return sync(await deps(session), opts);
}

/**
 * Gives this browser its contacts key. Without a charges session, ONE passkey prompt opens the
 * session and asks the passkey for its PRF output; with a session, one prompt asks for PRF only
 * (skipped when the browser says it has no PRF). No PRF output: a random key kept in IndexedDB.
 * Then one more prompt signs the key's binding (the key comes from the first prompt's PRF output,
 * so the two cannot be one).
 */
export async function unlockContacts(session: Session): Promise<SyncResult> {
  // This browser already holds a key (its binding must be signed again, e.g. after the v2 binding):
  // keep that key (a new random one would not open the list), only sign its binding.
  if (await browserLocalStore(session.wallet.toBase58()).device()) {
    if (!(await resumeListSession(session))) await openChargesSession(session);
    return syncContacts(session, { interactive: true });
  }
  const salt = await prfSalt(session.wallet);
  let prf: Uint8Array | null = null;
  if (!(await resumeListSession(session))) {
    await openChargesSession(session, { salt, onResult: (r) => (prf = r) });
  } else if (await prfMaybeSupported()) {
    prf = await evaluatePrf(session.rpId, session.credentialId, salt);
  }
  return unlock(await deps(session), prf);
}

/** Applies one change and writes it (signed by the session key, or one passkey prompt). */
export async function changeContacts(session: Session, change: (list: ContactEntry[]) => ContactEntry[]): Promise<ContactEntry[]> {
  return mutate(await deps(session), change);
}

/** The list this browser last opened (no network, no session): names in Activity and receipts. */
export function localContacts(session: Session): Promise<ContactEntry[] | null> {
  return cachedContacts(browserLocalStore(session.wallet.toBase58())).catch(() => null);
}

/**
 * Makes sure this device can write contacts now: opens the charges session if needed and gives
 * this browser its key if it has none (one passkey prompt for both when possible). Returns the
 * sync result ("pending" when another device must grant this one first).
 */
export async function readyContacts(session: Session): Promise<SyncResult> {
  let r: SyncResult;
  try {
    r = await syncContacts(session);
  } catch (e) {
    if (!(e instanceof ContactsNeedSession)) throw e;
    if (!(await browserLocalStore(session.wallet.toBase58()).device())) return unlockContacts(session);
    // The session key this device still holds re-opens the list cookie without a prompt.
    if (!(await resumeListSession(session))) await openChargesSession(session);
    r = await syncContacts(session);
  }
  return r.status === "locked" ? unlockContacts(session) : r;
}

/**
 * "Delete all contacts" (after the user confirmed): an owner-signed deletion replaces the vault and
 * the server drops every device enrollment and plaintext record; this browser's copy is cleared.
 * Signed by this device's passkey (one prompt; the server refuses the charges session key for it).
 * Reading the vault needs the charges session cookie: without one, the session is opened first
 * (one more prompt, or none when this device's session key can resume it).
 */
export async function deleteAllContacts(session: Session): Promise<void> {
  try {
    await deleteAll(await deps(session));
  } catch (e) {
    if (!(e instanceof ContactsNeedSession)) throw e;
    if (!(await resumeListSession(session))) await openChargesSession(session);
    await deleteAll(await deps(session));
  }
}

/**
 * After a device removal is confirmed (Settings, D3): re-encrypt the contacts with a new data key
 * wrapped only for the devices still on the wallet. Never prompts: it uses the charges session this
 * device already has. "deferred": not possible now (no session, offline, or this browser holds no
 * key); the next device that opens contacts rotates first (contacts-engine.ts sync).
 */
export async function rotateAfterRemoval(session: Session): Promise<"rotated" | "deferred" | "none"> {
  try {
    if (!(await browserLocalStore(session.wallet.toBase58()).device())) return "deferred";
    let r: SyncResult;
    try {
      r = await syncContacts(session);
    } catch (e) {
      if (!(e instanceof ContactsNeedSession) || !(await resumeListSession(session))) return "deferred";
      r = await syncContacts(session);
    }
    if (r.status !== "ready") return "deferred";
    return r.notes.some((n) => n.kind === "rotated") ? "rotated" : "none";
  } catch {
    return "deferred";
  }
}
