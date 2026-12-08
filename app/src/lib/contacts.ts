// The owner's contacts: wallets they pay, saved by name. Kept like agent names (agent-names.ts): in
// the app's Upstash store keyed by wallet, readable only inside the owner's charges session, and
// signed by the owner (the 12-hour session key with its passkey delegation, or one passkey
// assertion), so the browser shows a contact only when its signature verifies against the
// wallet's on-chain keys. A contact's name is a LABEL SET BY THE OWNER.
//
// A contact is a Solana address, or a payment key (alias) together with the address it resolved to
// when it was saved. Before paying a payment-key contact the app resolves it again: if it now points
// to another address (the alias was released and taken by someone else), payment is blocked
// (contactCheck). The full address is always shown before sending.
//
// The signed message is
//   "niara-wallet:contact:v1" | u32 len | chain tag | wallet (32) | id (16) | u8 op
//   | (op 1, save: u32 len | name | u8 kind | u32 len | target | address (32))
//   | i64 at | nonce (32)
// op 1 saves (or replaces) the contact `id`; op 2 deletes it.
import { PublicKey } from "@solana/web3.js";
import { concat, fromBase64Url, toBase64Url } from "./bytes.ts";
import { ChargeError, parseKey, parseNonce, type WriteProof } from "./charges.ts";
import { parseProof, verifyWriteProof, type AccountReader } from "./charge-verify.ts";
import { DEVNET_CHAIN_TAG, normalizeHandle } from "./niara.ts";

export const CONTACT_DOMAIN = "niara-wallet:contact:v1";
export const MAX_CONTACT_NAME_LEN = 32;
export const MAX_CONTACTS = 200;
export const CONTACT_OPS = { save: 1, delete: 2 } as const;
export type ContactOp = keyof typeof CONTACT_OPS;
export type ContactKind = "address" | "alias";

export interface ContactFields {
  /** 16 random bytes, base64url (22 characters). */
  id: string;
  name: string;
  kind: ContactKind;
  /** The address itself, or the payment key (normalized) as the owner typed it. */
  target: string;
  /** The address: for a payment key, the one it resolved to when the contact was saved. */
  address: string;
}

export interface Contact extends ContactFields {
  wallet: string;
  at: number;
  nonce: string;
  /** The exact signed message (base64url). */
  message: string;
  proof: WriteProof;
}

const enc = new TextEncoder();
const u32 = (n: number) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
};
const str = (s: string) => {
  const b = enc.encode(s);
  return concat(u32(b.length), b);
};
const i64 = (n: number) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigInt64(0, BigInt(n), true);
  return b;
};

export function parseContactId(s: unknown): Uint8Array {
  if (typeof s !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(s)) throw new ChargeError("id: malformed");
  return fromBase64Url(s);
}

/** At most 32 characters, at least one, no control characters, trimmed. Throws ChargeError. */
export function validateContactName(s: unknown): string {
  if (typeof s !== "string") throw new ChargeError("name: missing");
  const name = s.trim();
  if (!name || [...name].length > MAX_CONTACT_NAME_LEN || /[\u0000-\u001f\u007f]/.test(name)) {
    throw new ChargeError(`name: 1 to ${MAX_CONTACT_NAME_LEN} characters, no control characters`);
  }
  // Never a personal document number (CPF, CNPJ, RG: 9 or more digits) as a nickname.
  if (name.replace(/\D/g, "").length >= 9) throw new ChargeError("name: do not use a personal document number");
  return name;
}

/** Checks the fields as stored: an address contact's target is its address; a payment key is normalized. Throws ChargeError. */
export function validateContactFields(f: unknown): ContactFields {
  const o = (f ?? {}) as Record<string, unknown>;
  parseContactId(o.id);
  const name = validateContactName(o.name);
  const address = parseKey(o.address, "address").toBase58();
  if (o.kind === "address") {
    if (o.target !== address) throw new ChargeError("target: an address contact's target is its address");
    return { id: o.id as string, name, kind: "address", target: address, address };
  }
  if (o.kind !== "alias") throw new ChargeError("kind: address or alias");
  let handle: string;
  try {
    handle = normalizeHandle(String(o.target ?? ""));
  } catch {
    throw new ChargeError("target: not a payment key");
  }
  if (handle !== o.target) throw new ChargeError("target: the payment key must be normalized (lowercase)");
  return { id: o.id as string, name, kind: "alias", target: handle, address };
}

export function contactMessage(p: { chainTag: string; wallet: PublicKey; op: ContactOp; id: string; fields?: ContactFields; at: number; nonce: string }): Uint8Array {
  if (!Number.isSafeInteger(p.at) || p.at < 0) throw new ChargeError("at: unix seconds");
  let body: Uint8Array = new Uint8Array(0);
  if (p.op === "save") {
    if (!p.fields || p.fields.id !== p.id) throw new ChargeError("save needs the contact's fields");
    const f = p.fields;
    body = concat(str(f.name), new Uint8Array([f.kind === "address" ? 0 : 1]), str(f.target), parseKey(f.address, "address").toBytes());
  } else if (p.op !== "delete") {
    throw new ChargeError("op: save or delete");
  }
  return concat(enc.encode(CONTACT_DOMAIN), str(p.chainTag), p.wallet.toBytes(), parseContactId(p.id), new Uint8Array([CONTACT_OPS[p.op]]), body, i64(p.at), parseNonce(p.nonce));
}

/**
 * Throws ChargeError when the contact's signature does not verify (an RPC failure is rethrown as
 * is). Only the owner signs contacts: a passkey, or the session key inside its delegation.
 */
export async function verifyContact(chain: AccountReader, c: Contact, chainTag: string = DEVNET_CHAIN_TAG): Promise<void> {
  const wallet = parseKey(c.wallet, "wallet");
  const fields = validateContactFields(c);
  const expected = contactMessage({ chainTag, wallet, op: "save", id: fields.id, fields, at: c.at, nonce: c.nonce });
  if (c.message !== toBase64Url(expected)) throw new ChargeError("the contact does not match what was signed");
  await verifyWriteProof(chain, wallet, expected, parseProof(c.proof), { allowAgent: false, allowSession: true, activeAt: c.at });
}

/** The contacts of `wallet` whose signature verifies, by name; one that does not verify is left out. */
export async function verifiedContacts(chain: AccountReader, wallet: string, list: readonly Contact[]): Promise<Contact[]> {
  const out: Contact[] = [];
  for (const c of list) {
    if (c.wallet !== wallet) continue;
    try {
      await verifyContact(chain, c);
      out.push(c);
    } catch (e) {
      if (!(e instanceof ChargeError)) throw e;
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Whether a contact may be paid now. `resolved` is what its payment key resolves to right now
 * (null: no wallet uses it any more); for an address contact it is ignored.
 *   "ok"            pay `contact.address`;
 *   "alias-gone"    the payment key no longer exists: block;
 *   "alias-changed" the payment key now points to another address than when it was saved: block
 *                   (it may have been released and taken by someone else).
 */
export function contactCheck(c: Pick<ContactFields, "kind" | "address">, resolved: PublicKey | null): "ok" | "alias-gone" | "alias-changed" {
  if (c.kind === "address") return "ok";
  if (!resolved) return "alias-gone";
  return resolved.toBase58() === c.address ? "ok" : "alias-changed";
}

/** A new random contact id. */
export function newContactId(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(16)));
}

/** Address or payment key, as typed: which one it is. Throws ChargeError when it is neither. */
export function parseContactTarget(input: string): { kind: "address"; address: PublicKey } | { kind: "alias"; handle: string } {
  const s = input.trim().replace(/^@/, "");
  try {
    const k = new PublicKey(s);
    if (k.toBase58() === s && s.length >= 32) return { kind: "address", address: k };
  } catch {
    // not an address
  }
  try {
    return { kind: "alias", handle: normalizeHandle(s) };
  } catch {
    throw new ChargeError("target: a Solana address or a payment key");
  }
}

/** Is this recipient already a contact? By address, or by payment key (case-insensitively). */
export function findContact<T extends Pick<ContactFields, "kind" | "target" | "address">>(list: readonly T[], who: { address?: string; handle?: string }): T | undefined {
  const handle = who.handle?.trim().replace(/^@/, "").toLowerCase();
  return list.find((c) => (who.address !== undefined && c.address === who.address) || (handle !== undefined && c.kind === "alias" && c.target === handle));
}

/**
 * The contacts list order in Pay: favourites first, then the rest, each alphabetical in the user's
 * language, ignoring case and accents ("Álvaro" next to "alvaro", before "Bruno"), numbers in
 * numeric order ("Loja 2" before "Loja 10"). Ties keep a stable order by id.
 */
export function sortContacts<T extends { name: string; id: string; fav?: boolean }>(list: readonly T[], lang: "en" | "pt"): T[] {
  const collator = new Intl.Collator(lang === "pt" ? "pt-BR" : "en", { sensitivity: "base", numeric: true });
  return [...list].sort((a, b) => Number(!!b.fav) - Number(!!a.fav) || collator.compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
