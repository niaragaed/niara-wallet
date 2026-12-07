// Contacts kept ON THIS DEVICE (localStorage, per wallet): a nickname plus a payment key or a Solana
// address. They are the owner's own labels, never sent anywhere, and need no passkey prompt: Pay
// saves one when the "Add to contacts" box is ticked, and the search and the activity list read them.
// The signed, synced contacts of /contacts (lib/contacts.ts) are a separate store.
//
// Only a nickname and a payment key or Solana address are stored, never a CPF, a date of birth or a
// postal address of anyone: a nickname that looks like a tax or ID number is refused. A payment-key
// contact keeps the address the key resolved to when it was saved; Pay resolves it again before
// paying and blocks the payment if it moved (contactCheck, lib/contacts.ts).
import { PublicKey } from "@solana/web3.js";
import { ChargeError } from "./charges.ts";
import { MAX_CONTACTS, newContactId, validateContactFields, validateContactName, type ContactFields } from "./contacts.ts";

export interface LocalContact extends ContactFields {
  /** Unix seconds when it was saved on this device. */
  savedAt: number;
}

/** The part of the Web Storage API used here (so tests can pass a plain object). */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const LOCAL_CONTACTS_KEY = "niara:contacts:v1";
const keyOf = (wallet: string) => `${LOCAL_CONTACTS_KEY}:${wallet}`;

/** A nickname is 1 to 32 characters and is not a document number (CPF, CNPJ, RG: 9 or more digits). Throws ChargeError. */
export function validateNickname(s: unknown): string {
  const name = validateContactName(s);
  if (/\d/.test(name) && name.replace(/\D/g, "").length >= 9) {
    throw new ChargeError("name: do not use a personal document number");
  }
  return name;
}

/** The contacts saved on this device for `wallet`; an entry that does not validate is dropped. */
export function loadLocalContacts(store: KeyValueStore, wallet: string): LocalContact[] {
  let raw: unknown;
  try {
    raw = JSON.parse(store.getItem(keyOf(wallet)) ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const out: LocalContact[] = [];
  for (const o of raw.slice(0, MAX_CONTACTS)) {
    try {
      const f = validateContactFields(o);
      const savedAt = Number((o as { savedAt?: unknown }).savedAt);
      out.push({ ...f, savedAt: Number.isSafeInteger(savedAt) && savedAt >= 0 ? savedAt : 0 });
    } catch {
      // a damaged or foreign entry is left out
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function write(store: KeyValueStore, wallet: string, list: readonly LocalContact[]) {
  store.setItem(keyOf(wallet), JSON.stringify(list.map(({ id, name, kind, target, address, savedAt }) => ({ id, name, kind, target, address, savedAt }))));
}

/** Is this recipient already a contact? By address, or by payment key (case-insensitively). */
export function findContact(list: readonly ContactFields[], who: { address?: string; handle?: string }): ContactFields | undefined {
  const handle = who.handle?.trim().replace(/^@/, "").toLowerCase();
  return list.find((c) => (who.address !== undefined && c.address === who.address) || (handle !== undefined && c.kind === "alias" && c.target === handle));
}

/**
 * Saves a contact on this device unless the recipient already is one. `nickname` defaults to the
 * payment key (the display name falls back to it anyway). Returns the saved contact, the one that
 * already existed, or null when nothing was stored (storage full or unavailable, 200 contacts).
 * Throws ChargeError for a nickname that is not allowed.
 */
export function addLocalContact(
  store: KeyValueStore,
  wallet: string,
  who: { kind: "address"; address: PublicKey; nickname: string } | { kind: "alias"; handle: string; address: PublicKey; nickname?: string },
  nowSec: number,
): LocalContact | null {
  const list = loadLocalContacts(store, wallet);
  const existing = findContact(list, { address: who.address.toBase58(), handle: who.kind === "alias" ? who.handle : undefined });
  if (existing) return list.find((c) => c.id === existing.id) ?? null;
  if (list.length >= MAX_CONTACTS) return null;
  const address = who.address.toBase58();
  const fields = validateContactFields(
    who.kind === "alias"
      ? { id: newContactId(), name: who.nickname?.trim() ? validateNickname(who.nickname) : validateContactName(who.handle), kind: "alias", target: who.handle.toLowerCase(), address }
      : { id: newContactId(), name: validateNickname(who.nickname), kind: "address", target: address, address },
  );
  const saved: LocalContact = { ...fields, savedAt: nowSec };
  try {
    write(store, wallet, [...list, saved]);
  } catch {
    return null;
  }
  return saved;
}

/** Removes a contact from this device. */
export function removeLocalContact(store: KeyValueStore, wallet: string, id: string): void {
  write(store, wallet, loadLocalContacts(store, wallet).filter((c) => c.id !== id));
}

/** This browser's localStorage, or null when it is unavailable (private mode, blocked). */
export function browserStore(): KeyValueStore | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}
