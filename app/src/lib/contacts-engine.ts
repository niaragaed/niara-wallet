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
//   upgrade  (W7c) a W7 vault (v1, P-256 wraps) is opened ONCE by a device that still holds its W7
//            key and written again as v2: a NEW data key at epoch + 1, wrapped with X-Wing only for
//            the devices whose v3 binding verifies, in a single write. The W7 key is then forgotten
//            locally. Nothing on the server stays decryptable from a v1 wrap, and the v1 data key
//            opens nothing written after it.
//   rekey    (W7d) a local (non-PRF) device still holding its W7c X-Wing-only key gets, at its next
//            unlock, a NEW key pair: X-Wing and a non-extractable P-256 ECDH key, enrolled with one
//            passkey assertion. It opens the vault once more with the old key (kept as `previous`
//            until then) and writes it under a NEW data key at epoch + 1 wrapped for the valid
//            keys: the old key, and the data key it could open, open nothing written after. Other
//            devices refuse W7c local enrollments, so they rotate such a device out until it rekeys
//            and is granted again.
//   unlock   give this browser a device key (from the passkey's PRF output, else a random one),
//            enroll it (one passkey assertion), then sync.
//   mutate   apply one change to the list and write it (retried on a concurrent write).
//   delete   "Delete all contacts": a tombstone signed by this device's passkey (never the session
//            key, W7d) replaces the vault, and the server
//            drops every device enrollment and any plaintext record. Other devices verify the
//            tombstone and clear their cached copy.
import type { PublicKey } from "@solana/web3.js";
import { toBase64Url } from "./bytes.ts";
import type { WriteProof } from "./charges.ts";
import { activeDevices, type AccountReader, type ActiveDevice } from "./charge-verify.ts";
import { MAX_CONTACTS, verifiedContacts, type Contact } from "./contacts.ts";
import {
  ContactsCryptoError,
  LOCAL_KEM_ALG,
  deleteAllMessage,
  deviceKeyFromPrf,
  legacyDeleteMessage,
  legacyDeviceKeyFromPrf,
  newDataKey,
  newLocalDeviceKey,
  openBox,
  openLegacyVault,
  outdatedDeviceKey,
  parseLegacyVault,
  parseRecipient,
  parseTombstone,
  passkeySigned,
  parseVault,
  recipientKeyFrom,
  recipientKeyId,
  recipientKeyOf,
  recipientMessage,
  recipientValid,
  sealVaultBody,
  unwrapKey,
  vaultMessage,
  verifyLegacyVault,
  verifyTombstone,
  verifyVault,
  type ContactEntry,
  type DeviceKey,
  type LegacyDeviceKey,
  type LegacyVault,
  type Recipient,
  type RecipientKey,
  type Tombstone,
  type Vault,
} from "./contacts-crypto.ts";

/** What the server returns. The engine parses every part again (a reader never trusts the server's shapes). */
export interface VaultSnapshot {
  vault: Vault | null;
  /** A W7 vault (P-256 wraps) still to upgrade. */
  v1?: LegacyVault | null;
  /** The owner-signed marker of "Delete all contacts", when that is what is stored. */
  deleted?: Tombstone | null;
  /**
   * A stored deletion the server does not count (W7e: not signed by a passkey, i.e. a W7c
   * session-signed tombstone): only where the next vault goes. Devices do not clear anything for it.
   */
  refusedDeletion?: { seq: number; epoch: number } | null;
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
  /** Replaces the vault at `prevSeq` with the tombstone and drops every enrollment. Throws VaultConflict like writeVault. */
  deleteAll(t: Tombstone, prevSeq: number): Promise<void>;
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
  /** Always a WebAuthn assertion of this device's passkey (one prompt): the device-key binding and "Delete all contacts". */
  assert(message: Uint8Array): Promise<WriteProof>;
}

/** What this browser keeps: its device key, and the last opened list (encrypted at rest by the implementation). */
export interface CachedState {
  epoch: number;
  seq: number;
  /** Empty after a deletion. */
  dk: Uint8Array;
  contacts: ContactEntry[];
}

export interface LocalStore {
  /** This browser's X-Wing device key (null: none yet, even if a W7 key is still kept). */
  device(): Promise<DeviceKey | null>;
  /**
   * false when the key could not be persisted (kept for this page only). Keeps a W7 key already
   * stored. `previous`: the key being replaced (W7d rekey), kept until dropPrevious.
   */
  saveDevice(k: DeviceKey, opts?: { previous?: DeviceKey }): Promise<boolean>;
  /** The key this browser had before a rekey (W7d), until the vault was rewritten without it. */
  previousDevice(): Promise<DeviceKey | null>;
  dropPrevious(): Promise<void>;
  /** The W7 P-256 key this browser kept, until the v1 vault is upgraded. */
  legacyDevice(): Promise<LegacyDeviceKey | null>;
  dropLegacy(): Promise<void>;
  cache(): Promise<CachedState | null>;
  saveCache(s: CachedState): Promise<void>;
  /**
   * Whether a native WebCrypto KEM key survives this store (absent: yes). Chromium 159 has the
   * native algorithm but gives its keys back as null from IndexedDB; there the key is kept in JS.
   */
  nativeKeysPersist?(): Promise<boolean>;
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
export type SyncNote =
  | { kind: "rotated" }
  | { kind: "granted"; count: number }
  | { kind: "migrated"; count: number }
  | { kind: "legacy-kept"; error: string }
  /** The W7 vault was written again with X-Wing wraps under a new data key (W7c). */
  | { kind: "upgraded" }
  /** This local device replaced its X-Wing-only key with X-Wing + a non-extractable P-256 key, and the list was re-keyed (W7d). */
  | { kind: "rekeyed" }
  /** The owner deleted all contacts (here or on another device): this browser's copy was cleared. */
  | { kind: "cleared" }
  /** The server had no vault and no deletion marker: this browser's last list was written back. */
  | { kind: "restored"; count: number };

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

export interface SyncOptions {
  /** A passkey prompt is allowed now (the user clicked), to sign this device's key binding. */
  interactive?: boolean;
  /** The W7 key derived from this unlock's PRF output (a new browser on a PRF passkey can upgrade a v1 vault). */
  legacy?: LegacyDeviceKey | null;
}

interface Open {
  dk: Uint8Array;
  epoch: number;
  seq: number;
  contacts: ContactEntry[];
  /** Recipient ids the current vault is wrapped for. */
  wrapped: string[];
}

/** Recipient id -> public key(s), of the keys allowed to hold the data key. */
type Keys = Map<string, RecipientKey>;

/** Enrolls this device's public key: the binding, a WebAuthn assertion of this device's passkey. */
async function enroll(d: EngineDeps, key: DeviceKey): Promise<Recipient> {
  const nonce = await d.api.nonce();
  const at = d.now();
  const local = key.alg === LOCAL_KEM_ALG && key.ec;
  const base = { alg: key.alg, device: d.signer.device, cred: d.signer.cred, pub: toBase64Url(key.pub), ...(local ? { ec: toBase64Url(key.ec!.pub) } : {}), kind: key.kind, at, nonce };
  const message = recipientMessage({ chainTag: d.chainTag, wallet: d.wallet, ...base });
  const r: Recipient = { ...base, message: toBase64Url(message), proof: await d.signer.assert(message) };
  await d.api.writeRecipient(r);
  return r;
}

/** Seals and writes the list at `seq` (default `prevSeq + 1`), wrapped for `keys`. Returns the new open state. */
async function commit(d: EngineDeps, dk: Uint8Array, epoch: number, prevSeq: number, contacts: ContactEntry[], keys: Keys, seq = prevSeq + 1): Promise<Open> {
  const { wraps, box } = await sealVaultBody(dk, contacts, [...keys.values()], { chainTag: d.chainTag, wallet: d.wallet, epoch, seq });
  const nonce = await d.api.nonce();
  const at = d.now();
  const message = await vaultMessage({ chainTag: d.chainTag, wallet: d.wallet, epoch, seq, wraps, box, at, nonce });
  const vault: Vault = { v: 2, wallet: d.wallet.toBase58(), epoch, seq, wraps, box, at, nonce, message: toBase64Url(message), proof: await d.signer.prove(message) };
  await d.api.writeVault(vault, prevSeq);
  return { dk, epoch, seq, contacts, wrapped: wraps.map((w) => w.to) };
}

/** Opens a verified vault with this device's key. Throws "no-wrap" when nothing is wrapped for it. */
async function openVault(d: EngineDeps, v: Vault, key: DeviceKey): Promise<Open> {
  const dk = await unwrapKey(v.wraps, key, { chainTag: d.chainTag, wallet: d.wallet, epoch: v.epoch });
  const contacts = await openBox(dk, v.box, { chainTag: d.chainTag, wallet: d.wallet, epoch: v.epoch, seq: v.seq });
  return { dk, epoch: v.epoch, seq: v.seq, contacts, wrapped: v.wraps.map((w) => w.to) };
}

const rollback = () => new ContactsCryptoError("rollback", "the server returned an older contact list than this device already saw");

/** Signature and rollback checks on a vault the server returned. */
async function checkVault(d: EngineDeps, v: Vault, cached: CachedState | null): Promise<void> {
  if (v.wallet !== d.wallet.toBase58()) throw new ContactsCryptoError("bad-signature", "the vault belongs to another wallet");
  await verifyVault(d.chain, v, d.chainTag);
  if (cached && (v.seq < cached.seq || v.epoch < cached.epoch)) throw rollback();
}

/**
 * What the server stores, parsed and verified: a v2 vault, a W7 vault, a deletion, a deletion this
 * device refuses (not passkey-signed, W7e: it clears nothing; the next vault goes after it), or nothing.
 */
type Stored =
  | { kind: "vault"; vault: Vault }
  | { kind: "v1"; vault: LegacyVault }
  | { kind: "deleted"; t: Tombstone }
  | { kind: "refused"; seq: number; epoch: number }
  | { kind: "none" };

/** A deletion this device does not obey: never before what it already saw (that is a rollback). */
function refusedDeletion(seq: number, epoch: number, cached: CachedState | null): Stored {
  if (!Number.isSafeInteger(seq) || !Number.isSafeInteger(epoch) || seq < 1 || epoch < 0) throw new ContactsCryptoError("malformed", "refusedDeletion: seq and epoch");
  if (cached && seq < cached.seq) throw rollback();
  return { kind: "refused", seq, epoch };
}

async function stored(d: EngineDeps, snap: VaultSnapshot, cached: CachedState | null): Promise<Stored> {
  if (snap.vault) {
    const vault = parseVault(snap.vault);
    await checkVault(d, vault, cached);
    return { kind: "vault", vault };
  }
  if (snap.v1) {
    const vault = parseLegacyVault(snap.v1);
    if (vault.wallet !== d.wallet.toBase58()) throw new ContactsCryptoError("bad-signature", "the vault belongs to another wallet");
    await verifyLegacyVault(d.chain, vault, d.chainTag);
    if (cached && (vault.seq < cached.seq || vault.epoch < cached.epoch)) throw rollback();
    return { kind: "v1", vault };
  }
  if (snap.deleted) {
    const t = parseTombstone(snap.deleted);
    if (t.wallet !== d.wallet.toBase58()) throw new ContactsCryptoError("bad-signature", "the deletion belongs to another wallet");
    // W7e: a deletion not signed by a passkey (the charges session key, W7c) is refused even when a
    // server serves it as one: this device keeps and restores its list (sync, below).
    if (!passkeySigned(t)) return refusedDeletion(t.seq, t.epoch, cached);
    await verifyTombstone(d.chain, t, d.chainTag);
    if (cached && t.seq < cached.seq) throw rollback();
    return { kind: "deleted", t };
  }
  if (snap.refusedDeletion) return refusedDeletion(snap.refusedDeletion.seq, snap.refusedDeletion.epoch, cached);
  return { kind: "none" };
}

/** The enrollments the server listed, parsed (a junk or older-format record is skipped) with their ids. */
async function parsedRecipients(raws: readonly unknown[]): Promise<{ r: Recipient; id: string; key: RecipientKey }[]> {
  const out: { r: Recipient; id: string; key: RecipientKey }[] = [];
  for (const raw of raws) {
    try {
      const r = parseRecipient(raw);
      const key = recipientKeyFrom(r);
      out.push({ r, id: await recipientKeyId(key), key });
    } catch {
      // refused: an unknown algorithm or a malformed record never receives the key
    }
  }
  return out;
}

/** The recipients that may hold the key: bound by their own passkey, a device on the wallet now. */
async function validRecipients(d: EngineDeps, recipients: readonly { r: Recipient; id: string; key: RecipientKey }[], active: readonly ActiveDevice[]): Promise<Keys> {
  const out: Keys = new Map();
  for (const x of recipients) if (await recipientValid(d.chain, d.wallet, x.r, active, d.chainTag)) out.set(x.id, x.key);
  return out;
}

/**
 * The old plaintext records into the vault: merge, write, read back and decrypt, check every one is
 * there, and only then ask the server to delete the plaintext hash. Any failure leaves the
 * plaintext in place (the next sync tries again) and is reported as a note.
 */
async function migrate(d: EngineDeps, key: DeviceKey, st: Open, keys: Keys): Promise<{ st: Open; note: SyncNote | null }> {
  // The newest state known to be on the server: a write is trusted only once it was read back.
  let known = st;
  try {
    const legacy = await verifiedContacts(d.chain, d.wallet.toBase58(), await d.api.legacy());
    const have = new Set(st.contacts.map((c) => c.id));
    const add: ContactEntry[] = legacy
      .filter((c) => !have.has(c.id))
      .map((c) => ({ id: c.id, name: c.name, kind: c.kind, target: c.target, address: c.address, fav: false, at: c.at }));
    if (st.contacts.length + add.length > MAX_CONTACTS) throw new Error(`more than ${MAX_CONTACTS} contacts after the migration`);
    if (add.length > 0) await commit(d, st.dk, st.epoch, st.seq, [...st.contacts, ...add], keys);
    // Read back what the server now holds and check it opens and holds every migrated contact.
    const snap = await d.api.read();
    if (!snap.vault) throw new Error("the vault could not be read back");
    const back = parseVault(snap.vault);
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

/**
 * See the file header. A write this sync makes (an upgrade, a rotation, a grant) can lose a race
 * with another device's write (VaultConflict, the server's 409): the sync then starts again from
 * what the server now holds, up to `attempts` times. Nothing is lost: the list written is always
 * the one just read, and the winner's vault is opened (or waited for) on the next round.
 */
export async function sync(d: EngineDeps, opts: SyncOptions = {}, attempts = 3): Promise<SyncResult> {
  for (let i = 0; ; i++) {
    try {
      return (await syncOpen(d, opts)).result;
    } catch (e) {
      if (!(e instanceof VaultConflict) || i + 1 >= attempts) throw e;
    }
  }
}

async function syncOpen(d: EngineDeps, opts: SyncOptions = {}): Promise<{ result: SyncResult; st?: Open; keys?: Keys }> {
  const notes: SyncNote[] = [];
  let key = await d.local.device();
  if (!key) return { result: { status: "locked", notes } };
  let rekeyed = false;
  if (outdatedDeviceKey(key)) {
    // W7c local key (an X-Wing seed a script could copy): replaced on the next user action. Others no
    // longer wrap for it, so without a prompt this device is locked until the user unlocks.
    if (!opts.interactive) return { result: { status: "locked", notes } };
    const native = d.local.nativeKeysPersist ? await d.local.nativeKeysPersist() : true;
    const next = await newLocalDeviceKey({ native });
    if (!(await d.local.saveDevice(next, { previous: key }))) throw new ContactsUnavailable("storage", "This browser cannot keep the contacts key (private window or blocked storage)");
    key = next;
    rekeyed = true;
  }
  const snap = await d.api.read();
  const active = await activeDevices(d.chain, d.wallet);
  let cached = await d.local.cache();
  const now = await stored(d, snap, cached);

  // A verified deletion clears this browser's copy at once (no prompt needed for that).
  if (now.kind === "deleted" && (!cached || cached.seq < now.t.seq || cached.contacts.length > 0)) {
    cached = { epoch: now.t.epoch, seq: now.t.seq, dk: new Uint8Array(0), contacts: [] };
    await d.local.saveCache(cached);
    notes.push({ kind: "cleared" });
  }

  // This device's enrollment must be on the server and valid (re-enrolled if it was dropped).
  const mine = await recipientKeyId(key);
  let recipients = await parsedRecipients(snap.recipients ?? []);
  const own = recipients.find((x) => x.id === mine);
  if (!own || !(await recipientValid(d.chain, d.wallet, own.r, active, d.chainTag))) {
    // Signing the binding needs a passkey prompt: only when the user asked (the unlock button, a change).
    if (!opts.interactive) return { result: { status: "locked", notes } };
    const r = await enroll(d, key);
    recipients = [...recipients.filter((x) => x.id !== mine), { r, id: mine, key: recipientKeyOf(key) }];
  }
  // Every key wrapped for below passed recipientValid (this device's own key included: it was
  // just checked or enrolled), so a key the server substituted or a removed device never gets DK.
  const keys = await validRecipients(d, recipients, active);
  keys.set(mine, recipientKeyOf(key));

  let st: Open;
  if (now.kind === "vault") {
    try {
      st = await openVault(d, now.vault, key);
    } catch (e) {
      if (!(e instanceof ContactsCryptoError && e.code === "no-wrap")) throw e;
      // After a rekey (W7d) the vault is still wrapped for the key being replaced: open it with that
      // one. Its id is not among `keys` (W7c local enrollments are refused), so the rotation below
      // always follows: a new data key the old key never held.
      const previous = await d.local.previousDevice();
      if (!previous) return { result: { status: "pending", notes } };
      try {
        st = await openVault(d, now.vault, previous);
      } catch (e2) {
        if (e2 instanceof ContactsCryptoError && e2.code === "no-wrap") return { result: { status: "pending", notes } };
        throw e2;
      }
    }
    const stale = st.wrapped.filter((id) => !keys.has(id));
    const missing = [...keys.keys()].filter((id) => !st.wrapped.includes(id));
    if (stale.length > 0) {
      // A wrap is addressed to a device no longer on the wallet (or never validly enrolled): new
      // data key, new epoch, wrapped for the valid devices only.
      st = await commit(d, newDataKey(), st.epoch + 1, st.seq, st.contacts, keys);
      notes.push({ kind: rekeyed || (await d.local.previousDevice()) ? "rekeyed" : "rotated" });
    } else if (missing.length > 0) {
      st = await commit(d, st.dk, st.epoch, st.seq, st.contacts, keys);
      notes.push({ kind: "granted", count: missing.length });
    }
  } else if (now.kind === "v1") {
    // The W7 vault: only a device that still holds its W7 key can open it; the others wait for it.
    const legacy = opts.legacy ?? (await d.local.legacyDevice());
    if (!legacy) return { result: { status: "pending", notes } };
    let old: { dk: Uint8Array; contacts: ContactEntry[] };
    try {
      old = await openLegacyVault(now.vault, legacy, d.chainTag);
    } catch (e) {
      if (e instanceof ContactsCryptoError && e.code === "no-wrap") return { result: { status: "pending", notes } };
      throw e;
    }
    // Re-wrapped with X-Wing AND rotated in one write: the v1 data key opens nothing from here on.
    st = await commit(d, newDataKey(), now.vault.epoch + 1, now.vault.seq, old.contacts, keys);
    old.dk.fill(0);
    await d.local.dropLegacy();
    notes.push({ kind: "upgraded" });
  } else if (now.kind === "deleted") {
    // The first vault after a deletion: a new data key at a higher epoch, the empty list.
    st = await commit(d, newDataKey(), now.t.epoch + 1, now.t.seq, [], keys);
  } else if (now.kind === "refused") {
    // A deletion this device does not obey (W7e: not passkey-signed): like a lost vault, this
    // browser's last list is written back, right after the refused tombstone (the server's next
    // version) under a new data key above both epochs.
    const contacts = cached?.contacts ?? [];
    st = await commit(d, newDataKey(), Math.max(now.epoch, cached?.epoch ?? 0) + 1, now.seq, contacts, keys);
    if (contacts.length > 0) notes.push({ kind: "restored", count: contacts.length });
  } else {
    // Nothing stored and no deletion marker. A first vault, or the server lost the vault: then this
    // browser's last list is written back (never silently replaced by an empty one), after the
    // version it last saw so no device takes it for a rollback.
    const contacts = cached?.contacts ?? [];
    st = await commit(d, newDataKey(), (cached?.epoch ?? 0) + 1, 0, contacts, keys, (cached?.seq ?? 0) + 1);
    if (contacts.length > 0) notes.push({ kind: "restored", count: contacts.length });
  }

  if (snap.legacy > 0) {
    const m = await migrate(d, key, st, keys);
    st = m.st;
    if (m.note) notes.push(m.note);
  }
  await d.local.saveCache({ epoch: st.epoch, seq: st.seq, dk: st.dk, contacts: st.contacts });
  // The vault on the server is wrapped only for `keys` now: the replaced key opens nothing current.
  await d.local.dropPrevious();
  // The server holds a v2 vault (read or just written), which replaced the v1 one: the W7 key has
  // nothing left to open. A device that lost the upgrade race (another device wrote first) drops it
  // here too, not only the one that upgraded.
  await d.local.dropLegacy();
  return { result: { status: "ready", contacts: st.contacts, notes, soleLocalDevice: active.length === 1 && key.kind === "local" }, st, keys };
}

/**
 * Gives this browser a device key, then syncs. `prf`: the passkey's PRF output for this wallet's
 * salt (contacts-crypto.ts prfSalt), or null when the authenticator returned none. From a PRF
 * output, the W7 key is derived too (in memory only), so a v1 vault can be upgraded from here.
 */
export async function unlock(d: EngineDeps, prf: Uint8Array | null): Promise<SyncResult> {
  const legacy = prf ? await legacyDeviceKeyFromPrf(prf.slice(), d.wallet) : null;
  const native = d.local.nativeKeysPersist ? await d.local.nativeKeysPersist() : true;
  const key = prf ? await deviceKeyFromPrf(prf, d.wallet, { native }) : await newLocalDeviceKey({ native });
  const persisted = await d.local.saveDevice(key);
  // A random key that cannot be kept would be lost at the next visit (and its enrollment with it).
  if (!persisted && key.kind === "local") throw new ContactsUnavailable("storage", "This browser cannot keep the contacts key (private window or blocked storage)");
  return sync(d, { interactive: true, legacy });
}

/**
 * Applies `change` to the current list and writes it. Retries on a concurrent write (the change is
 * applied again to the newer list). Throws when this device cannot open the list.
 */
export async function mutate(d: EngineDeps, change: (list: ContactEntry[]) => ContactEntry[], attempts = 3): Promise<ContactEntry[]> {
  for (let i = 0; ; i++) {
    const { st: cur, keys } = await syncOpen(d, { interactive: true });
    if (!cur || !keys) throw new ContactsCryptoError("no-wrap", "this device cannot open the contacts yet");
    const next = change(cur.contacts.map((c) => ({ ...c })));
    try {
      const st = await commit(d, cur.dk, cur.epoch, cur.seq, next, keys);
      await d.local.saveCache({ epoch: st.epoch, seq: st.seq, dk: st.dk, contacts: st.contacts });
      return st.contacts;
    } catch (e) {
      if (!(e instanceof VaultConflict) || i + 1 >= attempts) throw e;
    }
  }
}

/**
 * "Delete all contacts": the owner signs a deletion at the next version, the server replaces the
 * vault with it and drops every device enrollment and any plaintext record; this browser's copy
 * and W7 key are cleared. Needs no device key (a browser that never opened the list can delete it).
 */
export async function deleteAll(d: EngineDeps, attempts = 3): Promise<void> {
  for (let i = 0; ; i++) {
    const snap = await d.api.read();
    const cached = await d.local.cache();
    const now = await stored(d, snap, cached);
    const prevSeq = now.kind === "vault" || now.kind === "v1" ? now.vault.seq : now.kind === "deleted" ? now.t.seq : now.kind === "refused" ? now.seq : 0;
    const prevEpoch = now.kind === "vault" || now.kind === "v1" ? now.vault.epoch : now.kind === "deleted" ? now.t.epoch : now.kind === "refused" ? now.epoch : 0;
    const seq = Math.max(prevSeq, cached?.seq ?? 0) + 1;
    const epoch = Math.max(prevEpoch, cached?.epoch ?? 0);
    const nonce = await d.api.nonce();
    const at = d.now();
    const message = deleteAllMessage({ chainTag: d.chainTag, wallet: d.wallet, seq, epoch, at, nonce });
    // Always a passkey assertion (one prompt): the server refuses the charges session key here (W7d).
    const t: Tombstone = { v: "deleted", wallet: d.wallet.toBase58(), seq, epoch, at, nonce, message: toBase64Url(message), proof: await d.signer.assert(message) };
    try {
      await d.api.deleteAll(t, prevSeq);
    } catch (e) {
      if (!(e instanceof VaultConflict) || i + 1 >= attempts) throw e;
      continue;
    }
    await d.local.saveCache({ epoch, seq, dk: new Uint8Array(0), contacts: [] });
    await d.local.dropLegacy();
    await d.local.dropPrevious();
    return;
  }
}

/** The list this browser last opened, without the network or the charges session (names in Activity and receipts). */
export async function cachedContacts(local: LocalStore): Promise<ContactEntry[] | null> {
  return (await local.cache())?.contacts ?? null;
}
