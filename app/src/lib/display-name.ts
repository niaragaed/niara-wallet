// What to call the other side of a transaction: the contact's nickname, else its payment key, else
// the short address. One function, so the activity list and the receipt name people the same way.

export type DisplayNameSource = "nickname" | "paymentKey" | "address" | "unknown";

export interface NameBook {
  /** Contacts on this device (and any synced ones loaded): by address, and for a payment-key contact by that key. */
  contacts: readonly { kind: "address" | "alias"; name: string; target: string; address: string }[];
  /** Wallet address -> its payment key (without "@"), when one was found. */
  paymentKeys: ReadonlyMap<string, string>;
}

export const EMPTY_BOOK: NameBook = { contacts: [], paymentKeys: new Map() };

/** `abcd…wxyz`: the first and last `n` characters. */
export function shortAddress(address: string, n = 4): string {
  return address.length > 2 * n + 1 ? `${address.slice(0, n)}…${address.slice(-n)}` : address;
}

/**
 * The name to show for `address`. Order: the contact's nickname (matched by address, or by the
 * payment key the address has), then the payment key written "@key", then the short address.
 * `null` (the sender could not be told) is "unknown", for the caller to word.
 */
export function displayName(address: string | null | undefined, book: NameBook): { text: string; source: DisplayNameSource } {
  if (!address) return { text: "", source: "unknown" };
  const key = book.paymentKeys.get(address);
  const contact = book.contacts.find((c) => c.address === address) ?? (key ? book.contacts.find((c) => c.kind === "alias" && c.target === key) : undefined);
  if (contact) return { text: contact.name, source: "nickname" };
  if (key) return { text: `@${key}`, source: "paymentKey" };
  return { text: shortAddress(address), source: "address" };
}

/** The BCP 47 locale of each app language: the date follows the APP's language, never the browser's. */
export const DATE_LOCALE = { en: "en-US", pt: "pt-BR" } as const;

/**
 * Date and time in the app's language ("Dec 7, 2026, 2:05 PM" / "7 de dez. de 2026 14:05"), in the
 * device's time zone unless `timeZone` is given (tests). Complete, never abbreviated with an ellipsis.
 */
export function formatWhen(unixSec: number | bigint | null, lang: "en" | "pt", timeZone?: string): string {
  if (unixSec === null) return "";
  const ms = Number(unixSec) * 1000;
  try {
    return new Intl.DateTimeFormat(DATE_LOCALE[lang], { dateStyle: "medium", timeStyle: "short", timeZone }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString();
  }
}
