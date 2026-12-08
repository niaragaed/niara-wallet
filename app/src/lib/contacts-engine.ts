// End-to-end encrypted contacts: what a device does with the vault (docs/contacts-e2e-design.md).
// Storage, network, chain and signing are injected (contacts-client.ts wires the browser ones; the
// unit tests pass fakes), so every path here is tested without a browser.
//
//   sync     read the vault, check its signature and that it is not older than what this browser
//            saw, open it with this device's key; then keep it healthy: rotate the data key when a
//            wrap is addressed to a device no longer on the wallet (a removal), wrap it for devices
//            that enrolled and wait (a new device), and move the old plaintext records in. A key is
//            wrapped for only when its binding verifies (contacts-crypto.ts recipientValid: its own
//            passkey's assertion, a device active on-chain with that credential id hash); grants
//            are automatic for those, never for a removed device or a key the server substituted.
//   unlock   give this browser a device key (from the passkey's PRF output, else a random
//            non-extractable one), enroll it (one passkey assertion), then sync.
//   mutate   apply one change to the list and write it (retried on a concurrent write).
import type { PublicKey } from "@solana/web3.js";
import { hex, toBase64Url } from "./bytes.ts";
import type { WriteProof } from "./charges.ts";
import { activeDevices, type AccountReader, type ActiveDevice } from "./charge-verify.ts";
import { MAX_CONTACTS, verifiedContacts, type Contact } from "./contacts.ts";
import {
  ContactsCryptoError,
  deviceKeyFromPrf,
  legacyDeleteMessage,
  newDataKey,
  newLocalDeviceKey,
  openBox,
  recipientMessage,
  recipientValid,
  sealVaultBody,
  unwrapKey,
  vaultMessage,
  verifyVault,
  type ContactEntry,
  type DeviceKey,
  type Recipient,
  type Vault,
} from "./contacts-crypto.ts";

export interface VaultSnapshot {
  vault: Vault | null;
  recipients: Recipient[];
  /** How many plaintext records (the pre-W7 store) are still on the server. */
  legacy: number;
}

/** The server, as the device sees it (contacts-client.ts: /api/charges/contacts-vault). */
export interface ContactsApi {
  /** Throws ContactsNeedSession when the charges session is not open. */
  read(): Promise<VaultSnapshot>;
  /** Throws VaultConflict when the stored vault is no longer at `prevSeq` (another device wrote). */
  writeVault(v: Vault, prevSeq: number): Promise<void>;
  writeRecipient(r: Recipient): Promise<void>;
  /** The old plaintext records, as stored. */
  legacy(): Promise<Contact[]>;
  /** Deletes the old plaintext hash; the server checks the proof and that the vault reached `seq`. */
  deleteLegacy(p: { seq: number; at: number; nonce: string; proof: WriteProof }): Promise<void>;
  /** A fresh single-use server nonce. */
  nonce(): Promise<string>;
}

/** This device's owner signature (the charges session key, or one passkey assertion). */
export interface Signer {
  /** This device's passkey, compressed, hex. */
  device: string;
  /** SHA-256 of this device's passkey credential id, hex (as on-chain). */
  cred: string;
  prove(message: Uint8Array): Promise<WriteProof>;
  /** Always a WebAuthn assertion of this device's passkey (one prompt): the device-key binding. */
  assert(message: Uint8Array): Promise<WriteProof>;
}

/** What this browser keeps: its device key, and the last opened list (encrypted at rest by the implementation). */
export interface CachedState {
  epoch: number;
  seq: number;
  dk: Uint8Array;
  contacts: ContactEntry[];
}

export interface LocalStore {
  device(): Promise<DeviceKey | null>;
  /** false when the key could not be persisted (kept for this page only). */
  saveDevice(k: DeviceKey): Promise<boolean>;
  cache(): Promise<CachedState | null>;
  saveCache(s: CachedState): Promise<void>;
}

export interface EngineDeps {
  wallet: PublicKey;
  chainTag: string;
  chain: AccountReader;
  api: ContactsApi;
  signer: Signer;
  local: LocalStore;
  /** Unix seconds. */
  now(): number;
}

export class ContactsNeedSession extends Error {
  constructor() {
    super("Open your charges session to sync contacts");
    this.name = "ContactsNeedSession";
  }
}

export class VaultConflict extends Error {
  constructor() {
    super("The contacts changed on another device; try again");
    this.name = "VaultConflict";
  }
}

export class ContactsUnavailable extends Error {
  readonly reason: "storage";
  constructor(reason: "storage", message: string) {
    super(message);
    this.name = "ContactsUnavailable";
    this.reason = reason;
  }
}

/** What happened during a sync, for the screen (never contact data). */
export type SyncNote = { kind: "rotated" } | { kind: "granted"; count: number } | { kind: "migrated"; count: number } | { kind: "legacy-kept"; error: string };

export type SyncResult =
  /**
   * `soleLocalDevice`: this is the wallet's only device and its key lives in this browser's
   * IndexedDB (no PRF): clearing the browser would lose the contacts (no recovery code, W7b).
   */
  | { status: "ready"; contacts: ContactEntry[]; notes: SyncNote[]; soleLocalDevice: boolean }
  /** Enrolled; waiting for a device that holds the key to wrap it for this one. */
  | { status: "pending"; notes: SyncNote[] }
  /** This browser has no device key yet, or its key's binding must be signed again: unlock first. */
  | { status: "locked"; notes: SyncNote[] };

/** `interactive`: a passkey prompt is allowed now (the user clicked), to sign this device's key binding. */
export interface SyncOptions {
  interactive?: boolean;
}

interface Open {
  dk: Uint8Array;
  epoch: number;
  seq: number;
  contacts: ContactEntry[];
  /** Recipient public keys (hex) the current vault is wrapped for. */
  wrapped: string[];
}

const fromHexPub = (h: string) => Uint8Array.from(h.match(/../g)!.map((x) => parseInt(x, 16)));

/** Enrolls this device's public key: the binding, a WebAuthn assertion of this device's passkey. */
async function enroll(d: EngineDeps, key: DeviceKey): Promise<Recipient> {
  const nonce = await d.api.nonce();
  const at = d.now();
  const base = { device: d.signer.device, cred: d.signer.cred, pub: hex(key.pub), kind: key.kind, at, nonce };
  const message = recipientMessage({ chainTag: d.chainTag, wallet: d.wallet, ...base });
  const r: Recipient = { ...base, message: toBase64Url(message), proof: await d.signer.assert(message) };
  await d.api.writeRecipient(r);
  return r;
}

/** Seals and writes the list at `prev.seq + 1`, wrapped for `pubs`. Returns the new open state. */
async function commit(d: EngineDeps, dk: Uint8Array, epoch: number, prevSeq: number, contacts: ContactEntry[], pubs: readonly string[]): Promise<Open> {
  const seq = prevSeq + 1;
  const { wraps, box } = await sealVaultBody(dk, contacts, pubs.map(fromHexPub), { chainTag: d.chainTag, wallet: d.wallet, epoch, seq });
  const nonce = await d.api.nonce();
  const at = d.now();
  const message = await vaultMessage({ chainTag: d.chainTag, wallet: d.wallet, epoch, seq, wraps, box, at, nonce });
  const vault: Vault = { v: 1, wallet: d.wallet.toBase58(), epoch, seq, wraps, box, at, nonce, message: toBase64Url(message), proof: await d.signer.prove(message) };
  await d.api.writeVault(vault, prevSeq);
  return { dk, epoch, seq, contacts, wrapped: wraps.map((w) => w.to) };
}

/** Opens a verified vault with this device's key. Throws "no-wrap" when nothing is wrapped for it. */
async function openVault(d: EngineDeps, v: Vault, key: DeviceKey): Promise<Open> {
  const dk = await unwrapKey(v.wraps, key, { chainTag: d.chainTag, wallet: d.wallet, epoch: v.epoch });
  const contacts = await openBox(dk, v.box, { chainTag: d.chainTag, wallet: d.wallet, epoch: v.epoch, seq: v.seq });
  return { dk, epoch: v.epoch, seq: v.seq, contacts, wrapped: v.wraps.map((w) => w.to) };
}

/** Signature and rollback checks on a vault the server returned. */
async function checkVault(d: EngineDeps, v: Vault, cached: CachedState | null): Promise<void> {
  if (v.wallet !== d.wallet.toBase58()) throw new ContactsCryptoError("bad-signature", "the vault belongs to another wallet");
  await verifyVault(d.chain, v, d.chainTag);
  if (cached && (v.seq < cached.seq || v.epoch < cached.epoch)) {
    throw new ContactsCryptoError("rollback", "the server returned an older contact list than this device already saw");
  }
}

/** The recipients that may hold the key: bound by their own passkey, a device on the wallet now. */
async function validRecipients(d: EngineDeps, recipients: readonly Recipient[], active: readonly ActiveDevice[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const r of recipients) if (await recipientValid(d.chain, d.wallet, r, active, d.chainTag)) out.add(r.pub);
  return out;
}

/**
 * The old plaintext records into the vault: merge, write, read back and decrypt, check every one is
 * there, and only then ask the server to delete the plaintext hash. Any failure leaves the
 * plaintext in place (the next sync tries again) and is reported as a note.
 */
async function migrate(d: EngineDeps, key: DeviceKey, st: Open): Promise<{ st: Open; note: SyncNote | null }> {
  // The newest state known to be on the server: a write is trusted only once it was read back.
  let known = st;
  try {
    const legacy = await verifiedContacts(d.chain, d.wallet.toBase58(), await d.api.legacy());
    const have = new Set(st.contacts.map((c) => c.id));
    const add: ContactEntry[] = legacy
      .filter((c) => !have.has(c.id))
      .map((c) => ({ id: c.id, name: c.name, kind: c.kind, target: c.target, address: c.address, fav: false, at: c.at }));
    if (st.contacts.length + add.length > MAX_CONTACTS) throw new Error(`more than ${MAX_CONTACTS} contacts after the migration`);
    if (add.length > 0) await commit(d, st.dk, st.epoch, st.seq, [...st.contacts, ...add], st.wrapped);
    // Read back what the server now holds and check it opens and holds every migrated contact.
    const back = (await d.api.read()).vault;
    if (!back) throw new Error("the vault could not be read back");
    await checkVault(d, back, null);
    const opened = await openVault(d, back, key);
    for (const c of legacy) {
      const got = opened.contacts.find((x) => x.id === c.id);
      if (!got || got.name !== c.name || got.kind !== c.kind || got.target !== c.target || got.address !== c.address) {
        throw new Error("a migrated contact is missing from the vault read back");
      }
    }
    known = opened;
    const nonce = await d.api.nonce();
    const at = d.now();
    const message = legacyDeleteMessage({ chainTag: d.chainTag, wallet: d.wallet, seq: opened.seq, at, nonce });
    await d.api.deleteLegacy({ seq: opened.seq, at, nonce, proof: await d.signer.prove(message) });
    return { st: opened, note: { kind: "migrated", count: add.length } };
  } catch (e) {
    if (e instanceof ContactsNeedSession) throw e;
    return { st: known, note: { kind: "legacy-kept", error: e instanceof Error ? e.message : "migration failed" } };
  }
}

/** See the file header. */
export async function sync(d: EngineDeps, opts: SyncOptions = {}): Promise<SyncResult> {
  return (await syncOpen(d, opts)).result;
}

async function syncOpen(d: EngineDeps, opts: SyncOptions = {}): Promise<{ result: SyncResult; st?: Open }> {
  const notes: SyncNote[] = [];
  const key = await d.local.device();
  if (!key) return { result: { status: "locked", notes } };
  const snap = await d.api.read();
  const active = await activeDevices(d.chain, d.wallet);
  const cached = await d.local.cache();
  const mine = hex(key.pub);

  // This device's enrollment must be on the server and valid (re-enrolled if it was dropped).
  let recipients = snap.recipients;
  const own = recipients.find((r) => r.pub === mine);
  if (!own || !(await recipientValid(d.chain, d.wallet, own, active, d.chainTag))) {
    // Signing the binding needs a passkey prompt: only when the user asked (the unlock button, a change).
    if (!opts.interactive) return { result: { status: "locked", notes } };
    const r = await enroll(d, key);
    recipients = [...recipients.filter((x) => x.pub !== mine), r];
  }
  // Every key wrapped for below passed recipientValid (this device's own key included: it was
  // just checked or enrolled), so a key the server substituted or a removed device never gets DK.
  const valid = await validRecipients(d, recipients, active);
  valid.add(mine);

  let st: Open;
  if (!snap.vault) {
    // The first vault of this wallet: a new data key, wrapped for every valid device key.
    st = await commit(d, newDataKey(), 1, 0, [], [...valid]);
  } else {
    await checkVault(d, snap.vault, cached);
    try {
      st = await openVault(d, snap.vault, key);
    } catch (e) {
      if (e instanceof ContactsCryptoError && e.code === "no-wrap") return { result: { status: "pending", notes } };
      throw e;
    }
    const stale = st.wrapped.filter((p) => !valid.has(p));
    const missing = [...valid].filter((p) => !st.wrapped.includes(p));
    if (stale.length > 0) {
      // A wrap is addressed to a device no longer on the wallet (or never validly enrolled): new
      // data key, new epoch, wrapped for the valid devices only.
      st = await commit(d, newDataKey(), st.epoch + 1, st.seq, st.contacts, [...valid]);
      notes.push({ kind: "rotated" });
    } else if (missing.length > 0) {
      st = await commit(d, st.dk, st.epoch, st.seq, st.contacts, [...st.wrapped, ...missing]);
      notes.push({ kind: "granted", count: missing.length });
    }
  }

  if (snap.legacy > 0) {
    const m = await migrate(d, key, st);
    st = m.st;
    if (m.note) notes.push(m.note);
  }
  await d.local.saveCache({ epoch: st.epoch, seq: st.seq, dk: st.dk, contacts: st.contacts });
  return { result: { status: "ready", contacts: st.contacts, notes, soleLocalDevice: active.length === 1 && key.kind === "local" }, st };
}

/**
 * Gives this browser a device key, then syncs. `prf`: the passkey's PRF output for this wallet's
 * salt (contacts-crypto.ts prfSalt), or null when the authenticator returned none.
 */
export async function unlock(d: EngineDeps, prf: Uint8Array | null): Promise<SyncResult> {
  const key = prf ? await deviceKeyFromPrf(prf, d.wallet) : await newLocalDeviceKey();
  const persisted = await d.local.saveDevice(key);
  // A random key that cannot be kept would be lost at the next visit (and its enrollment with it).
  if (!persisted && key.kind === "local") throw new ContactsUnavailable("storage", "This browser cannot keep the contacts key (private window or blocked storage)");
  return sync(d, { interactive: true });
}

/**
 * Applies `change` to the current list and writes it. Retries on a concurrent write (the change is
 * applied again to the newer list). Throws when this device cannot open the list.
 */
export async function mutate(d: EngineDeps, change: (list: ContactEntry[]) => ContactEntry[], attempts = 3): Promise<ContactEntry[]> {
  for (let i = 0; ; i++) {
    const { st: cur } = await syncOpen(d, { interactive: true });
    if (!cur) throw new ContactsCryptoError("no-wrap", "this device cannot open the contacts yet");
    const next = change(cur.contacts.map((c) => ({ ...c })));
    try {
      const st = await commit(d, cur.dk, cur.epoch, cur.seq, next, cur.wrapped);
      await d.local.saveCache({ epoch: st.epoch, seq: st.seq, dk: st.dk, contacts: st.contacts });
      return st.contacts;
    } catch (e) {
      if (!(e instanceof VaultConflict) || i + 1 >= attempts) throw e;
    }
  }
}

/** The list this browser last opened, without the network or the charges session (names in Activity and receipts). */
export async function cachedContacts(local: LocalStore): Promise<ContactEntry[] | null> {
  return (await local.cache())?.contacts ?? null;
}
