// The charge registry (see lib/charges.ts) in the app's Upstash store, with NO expiry:
//   niara-wallet:charges:<wallet>     hash: reference -> ChargeRecord JSON (the owner's list)
//   niara-wallet:charge:<reference>   string: wallet (lookup by reference, for links and /api/pay)
//   niara-wallet:charge-nonce:<nonce> string: wallet, 5 minutes, deleted when used (GETDEL)
// Without Upstash, this instance's memory is used (local development and tests).
import "server-only";
import { randomBytes } from "node:crypto";
import { CHARGE_NONCE_TTL_SEC, type ChargeRecord } from "../charges.ts";
import { toBase64Url } from "../bytes.ts";
import { kv } from "./kv.ts";

const listKey = (wallet: string) => `niara-wallet:charges:${wallet}`;
const refKey = (reference: string) => `niara-wallet:charge:${reference}`;
const nonceKey = (nonce: string) => `niara-wallet:charge-nonce:${nonce}`;

const memLists = new Map<string, Map<string, string>>();
const memRefs = new Map<string, string>();
const memNonces = new Map<string, { wallet: string; expiresAt: number }>();

function parse(raw: unknown): ChargeRecord | null {
  if (typeof raw !== "string") return null;
  try {
    const r = JSON.parse(raw) as ChargeRecord;
    return (r?.v === 1 || r?.v === 2) && typeof r.reference === "string" ? r : null;
  } catch {
    return null;
  }
}

/** Stores a new charge. false if the reference is already registered (to any wallet). */
export async function insertCharge(r: ChargeRecord): Promise<boolean> {
  const set = await kv(["SET", refKey(r.reference), r.wallet, "NX"]);
  if (set) {
    if (set.result !== "OK") return false;
    await kv(["HSET", listKey(r.wallet), r.reference, JSON.stringify(r)]);
    return true;
  }
  if (memRefs.has(r.reference)) return false;
  memRefs.set(r.reference, r.wallet);
  const list = memLists.get(r.wallet) ?? new Map<string, string>();
  list.set(r.reference, JSON.stringify(r));
  memLists.set(r.wallet, list);
  return true;
}

/** Replaces an existing charge record (revoke, delete, final state). */
export async function saveCharge(r: ChargeRecord): Promise<void> {
  const done = await kv(["HSET", listKey(r.wallet), r.reference, JSON.stringify(r)]);
  if (done) return;
  memLists.get(r.wallet)?.set(r.reference, JSON.stringify(r));
}

export async function getCharge(reference: string): Promise<ChargeRecord | null> {
  const w = await kv(["GET", refKey(reference)]);
  if (w) {
    if (typeof w.result !== "string") return null;
    return parse((await kv(["HGET", listKey(w.result), reference]))?.result);
  }
  const wallet = memRefs.get(reference);
  return wallet ? parse(memLists.get(wallet)?.get(reference)) : null;
}

/** Every charge of `wallet`, newest first (deleted ones included: callers filter). */
export async function listCharges(wallet: string): Promise<ChargeRecord[]> {
  const all = await kv(["HGETALL", listKey(wallet)]);
  let raws: unknown[];
  if (all) {
    const flat = Array.isArray(all.result) ? all.result : [];
    raws = flat.filter((_, i) => i % 2 === 1);
  } else {
    raws = [...(memLists.get(wallet)?.values() ?? [])];
  }
  return raws.map(parse).filter((r): r is ChargeRecord => r !== null).sort((a, b) => b.createdAt - a.createdAt);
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
