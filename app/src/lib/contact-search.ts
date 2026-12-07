// Pay's contact search: filters the contacts while the user types, by nickname, payment key and the
// start of the address, without regard to case or accents ("jose" finds "José", "MARIA" finds
// "maria.silva"). Pure functions: the combobox (components/ContactSearch.tsx) only renders them.
import { normalizeHandle } from "./niara.ts";
import type { ContactFields } from "./contacts.ts";

/** Lowercase, accents removed, compatibility forms folded ("José" -> "jose", "ﬁ" -> "fi"). */
export function foldText(s: string): string {
  return s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

/** How a contact matched; lower is better. Used to order the list. */
type Rank = 0 | 1 | 2 | 3 | 4 | 5;

function rankOf(c: ContactFields, q: string): Rank | null {
  const name = foldText(c.name);
  const key = c.kind === "alias" ? foldText(c.target) : "";
  if (name.startsWith(q)) return 0;
  if (name.split(/[\s._-]+/).some((w) => w.startsWith(q))) return 1;
  if (key.startsWith(q)) return 2;
  if (name.includes(q)) return 3;
  if (key.includes(q)) return 4;
  // The address by its beginning only: a stray substring of a base58 string means nothing.
  if (foldText(c.address).startsWith(q)) return 5;
  return null;
}

/**
 * The contacts that match `query`, best first and then by nickname. An empty query lists them all (by
 * nickname). A leading "@" is ignored. At most `limit` are returned.
 */
export function filterContacts<T extends ContactFields>(list: readonly T[], query: string, limit = 8): T[] {
  const q = foldText(query.replace(/^\s*@/, ""));
  const ranked = list.flatMap((c) => {
    const r = q ? rankOf(c, q) : 0;
    return r === null ? [] : [{ c, r }];
  });
  ranked.sort((a, b) => a.r - b.r || foldText(a.c.name).localeCompare(foldText(b.c.name)) || a.c.id.localeCompare(b.c.id));
  return ranked.slice(0, limit).map((x) => x.c);
}

/**
 * The payment key the text spells out in full (3 to 32 characters of the allowed set, optional "@"), or null.
 * Whether it is a contact is for the caller to decide.
 */
export function completePaymentKey(text: string): string | null {
  const s = text.trim().replace(/^@/, "");
  if (!s) return null;
  try {
    return normalizeHandle(s);
  } catch {
    return null;
  }
}

/** The payment key to resolve on-chain and offer: complete, and not already a contact's. */
export function keyToResolve(list: readonly ContactFields[], text: string): string | null {
  const handle = completePaymentKey(text);
  if (!handle) return null;
  return list.some((c) => c.kind === "alias" && c.target === handle) ? null : handle;
}
