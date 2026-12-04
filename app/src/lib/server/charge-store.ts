// The charge list (see lib/charges.ts) in the app's Upstash store, with NO expiry. Charges
// themselves live on-chain; the store keeps the owner's list index and the label and message:
//   niara-wallet:charges:<wallet>     hash: reference -> ChargeIndex JSON (v3), or an old record (v1, v2)
//   niara-wallet:charge:<reference>   string: wallet (lookup by reference, for links and /api/pay)
//   niara-wallet:charge-nonce:<nonce> string: wallet, 5 minutes, deleted when used (GETDEL)
//   niara-wallet:agent-names:<wallet> hash: agent -> AgentName JSON (owner-signed labels, lib/agent-names.ts)
//   niara-wallet:contacts:<wallet>    hash: id -> Contact JSON (owner-signed, lib/contacts.ts)
// Without Upstash, this instance's memory is used (local development and tests).
import "server-only";
import { processMap } from "./memory.ts";
import { randomBytes } from "node:crypto";
import { CHARGE_NONCE_TTL_SEC, type StoredCharge } from "../charges.ts";
import type { AgentName } from "../agent-names.ts";
import type { Contact } from "../contacts.ts";
import { toBase64Url } from "../bytes.ts";
import { kv } from "./kv.ts";

const listKey = (wallet: string) => `niara-wallet:charges:${wallet}`;
const refKey = (reference: string) => `niara-wallet:charge:${reference}`;
const nonceKey = (nonce: string) => `niara-wallet:charge-nonce:${nonce}`;

const memLists = processMap<string, Map<string, string>>("charges:memLists");
const memRefs = processMap<string, string>("charges:memRefs");
const memNonces = processMap<string, { wallet: string; expiresAt: number }>("charges:memNonces");

function parse(raw: unknown): StoredCharge | null {
  if (typeof raw !== "string") return null;
  try {
    const r = JSON.parse(raw) as StoredCharge;
    return (r?.v === 1 || r?.v === 2 || r?.v === 3) && typeof r.reference === "string" && typeof r.wallet === "string" ? r : null;
  } catch {
    return null;
  }
}

/**
 * Lists a charge under its wallet. false if the reference is already listed under ANOTHER wallet;
 * listing the same reference again for the same wallet replaces the entry (a retried write).
 */
export async function insertCharge(r: StoredCharge): Promise<boolean> {
  const set = await kv(["SET", refKey(r.reference), r.wallet, "NX"]);
  if (set) {
    if (set.result !== "OK") {
      const owner = await kv(["GET", refKey(r.reference)]);
      if (owner?.result !== r.wallet) return false;
    }
    await kv(["HSET", listKey(r.wallet), r.reference, JSON.stringify(r)]);
    return true;
  }
  const owner = memRefs.get(r.reference);
  if (owner && owner !== r.wallet) return false;
  memRefs.set(r.reference, r.wallet);
  const list = memLists.get(r.wallet) ?? new Map<string, string>();
  list.set(r.reference, JSON.stringify(r));
  memLists.set(r.wallet, list);
  return true;
}

/** Replaces an existing entry (removal from the list). */
export async function saveCharge(r: StoredCharge): Promise<void> {
  const done = await kv(["HSET", listKey(r.wallet), r.reference, JSON.stringify(r)]);
  if (done) return;
  memLists.get(r.wallet)?.set(r.reference, JSON.stringify(r));
}

export async function getCharge(reference: string): Promise<StoredCharge | null> {
  const w = await kv(["GET", refKey(reference)]);
  if (w) {
    if (typeof w.result !== "string") return null;
    return parse((await kv(["HGET", listKey(w.result), reference]))?.result);
  }
  const wallet = memRefs.get(reference);
  return wallet ? parse(memLists.get(wallet)?.get(reference)) : null;
}

const listedAt = (r: StoredCharge) => (r.v === 3 ? r.listedAt : r.createdAt);

/** Every entry of `wallet`, newest first (removed ones included: callers filter). */
export async function listCharges(wallet: string): Promise<StoredCharge[]> {
  const all = await kv(["HGETALL", listKey(wallet)]);
  let raws: unknown[];
  if (all) {
    const flat = Array.isArray(all.result) ? all.result : [];
    raws = flat.filter((_, i) => i % 2 === 1);
  } else {
    raws = [...(memLists.get(wallet)?.values() ?? [])];
  }
  return raws.map(parse).filter((r): r is StoredCharge => r !== null).sort((a, b) => listedAt(b) - listedAt(a));
}

/** A fresh single-use nonce for a write by (or for) `wallet`. */
export async function issueNonce(wallet: string): Promise<string> {
  const nonce = toBase64Url(new Uint8Array(randomBytes(32)));
  const set = await kv(["SET", nonceKey(nonce), wallet, "EX", String(CHARGE_NONCE_TTL_SEC)]);
  if (!set) {
    const now = Date.now();
    memNonces.set(nonce, { wallet, expiresAt: now + CHARGE_NONCE_TTL_SEC * 1000 });
    if (memNonces.size > 10_000) for (const [k, v] of memNonces) if (v.expiresAt <= now) memNonces.delete(k);
  }
  return nonce;
}

/** True once for a nonce issued for `wallet` and not expired; it can never be used again. */
export async function consumeNonce(nonce: string, wallet: string): Promise<boolean> {
  const got = await kv(["GETDEL", nonceKey(nonce)]);
  if (got) return got.result === wallet;
  const cur = memNonces.get(nonce);
  memNonces.delete(nonce);
  return !!cur && cur.wallet === wallet && cur.expiresAt > Date.now();
}

const namesKey = (wallet: string) => `niara-wallet:agent-names:${wallet}`;
const memNames = processMap<string, Map<string, string>>("charges:memNames");

/** Stores (or replaces) the owner's signed name for one agent. */
export async function saveAgentName(n: AgentName): Promise<void> {
  const done = await kv(["HSET", namesKey(n.wallet), n.agent, JSON.stringify(n)]);
  if (done) return;
  const m = memNames.get(n.wallet) ?? new Map<string, string>();
  m.set(n.agent, JSON.stringify(n));
  memNames.set(n.wallet, m);
}

/** Every stored name of `wallet`'s agents, as stored (readers verify them). */
export async function listAgentNames(wallet: string): Promise<AgentName[]> {
  const all = await kv(["HGETALL", namesKey(wallet)]);
  const raws: unknown[] = all ? (Array.isArray(all.result) ? all.result.filter((_, i) => i % 2 === 1) : []) : [...(memNames.get(wallet)?.values() ?? [])];
  const out: AgentName[] = [];
  for (const raw of raws) {
    try {
      const n = JSON.parse(String(raw)) as AgentName;
      if (typeof n?.agent === "string" && typeof n.name === "string") out.push(n);
    } catch {
      // skip
    }
  }
  return out;
}

// ---------------------------------------------------------------- contacts (lib/contacts.ts)
//   niara-wallet:contacts:<wallet>   hash: contact id -> Contact JSON (owner-signed; readers verify)

const contactsKey = (wallet: string) => `niara-wallet:contacts:${wallet}`;
const memContacts = processMap<string, Map<string, string>>("charges:memContacts");

/** Stores (or replaces) one signed contact. false when the wallet already has MAX contacts and this is a new one. */
export async function saveContact(c: Contact, max: number): Promise<boolean> {
  const key = contactsKey(c.wallet);
  const exists = await kv(["HEXISTS", key, c.id]);
  if (exists) {
    if (exists.result !== 1 && Number((await kv(["HLEN", key]))?.result ?? 0) >= max) return false;
    await kv(["HSET", key, c.id, JSON.stringify(c)]);
    return true;
  }
  const m = memContacts.get(c.wallet) ?? new Map<string, string>();
  if (!m.has(c.id) && m.size >= max) return false;
  m.set(c.id, JSON.stringify(c));
  memContacts.set(c.wallet, m);
  return true;
}

export async function deleteContact(wallet: string, id: string): Promise<void> {
  if (await kv(["HDEL", contactsKey(wallet), id])) return;
  memContacts.get(wallet)?.delete(id);
}

/** Every stored contact of `wallet`, as stored (the owner's browser shows only those whose signature verifies). */
export async function listContacts(wallet: string): Promise<Contact[]> {
  const all = await kv(["HGETALL", contactsKey(wallet)]);
  const raws: unknown[] = all ? (Array.isArray(all.result) ? all.result.filter((_, i) => i % 2 === 1) : []) : [...(memContacts.get(wallet)?.values() ?? [])];
  const out: Contact[] = [];
  for (const raw of raws) {
    try {
      const c = JSON.parse(String(raw)) as Contact;
      if (typeof c?.id === "string" && typeof c.name === "string" && typeof c.address === "string") out.push(c);
    } catch {
      // skip
    }
  }
  return out;
}
