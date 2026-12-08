// W6 kept contacts in localStorage (`niara:contacts:v1:<wallet>`). That store is gone: the signed,
// synced contacts (lib/contacts.ts) are the only one. This file only reads what W6 left behind so
// the owner can sync it ONCE, explicitly, through the signed flow, and then deletes it. Nothing is
// ever migrated silently.
import { validateContactFields, type ContactFields } from "./contacts.ts";

export interface KeyValueStore {
  getItem(key: string): string | null;
  removeItem(key: string): void;
}

const keyOf = (wallet: string) => `niara:contacts:v1:${wallet}`;

/** The entries W6 stored on this device for `wallet` that still validate (a damaged one is dropped). */
export function loadLegacyContacts(store: KeyValueStore, wallet: string): ContactFields[] {
  let raw: unknown;
  try {
    raw = JSON.parse(store.getItem(keyOf(wallet)) ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const out: ContactFields[] = [];
  for (const o of raw) {
    try {
      out.push(validateContactFields(o));
    } catch {
      // left out
    }
  }
  return out;
}

/** Deletes the device-local store of `wallet`. */
export function clearLegacyContacts(store: KeyValueStore, wallet: string): void {
  store.removeItem(keyOf(wallet));
}

/** This browser's localStorage, or null when unavailable. */
export function browserStore(): KeyValueStore | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** Legacy entries that are not already synced contacts (same payment key or address). */
export function toSync(legacy: readonly ContactFields[], synced: readonly Pick<ContactFields, "kind" | "target" | "address">[]): ContactFields[] {
  return legacy.filter((c) => !synced.some((s) => s.address === c.address || (c.kind === "alias" && s.kind === "alias" && s.target === c.target)));
}
