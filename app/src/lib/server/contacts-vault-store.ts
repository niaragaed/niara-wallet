// The encrypted contacts (docs/contacts-e2e-design.md) in the app's Upstash store, with NO expiry:
//   niara-wallet:contacts-vault:<wallet>        string: Vault JSON (ciphertext and wraps, owner-signed),
//                                               or the owner-signed tombstone of "Delete all contacts"
//   niara-wallet:contacts-recipients:<wallet>   hash: recipient id (SHA-256 of the device's X-Wing
//                                               public key, hex) -> Recipient JSON
//   niara-wallet:contacts:<wallet>              the pre-W7 plaintext hash (charge-store.ts): read for
//                                               migration, then deleted with DEL
// Without Upstash, this instance's memory is used (local development and tests).
import "server-only";
import { processMap } from "./memory.ts";
import { kv } from "./kv.ts";
import { acquireLock, releaseLock } from "./lock.ts";

const vaultKey = (wallet: string) => `niara-wallet:contacts-vault:${wallet}`;
const recipientsKey = (wallet: string) => `niara-wallet:contacts-recipients:${wallet}`;
const legacyKey = (wallet: string) => `niara-wallet:contacts:${wallet}`;

const memVaults = processMap<string, string>("contacts:memVaults");
const memRecipients = processMap<string, Map<string, string>>("contacts:memRecipients");
// The plaintext hash's memory twin lives in charge-store.ts (same process map name).
const memLegacy = processMap<string, Map<string, string>>("charges:memContacts");

/** The stored vault JSON, or null. */
export async function getVaultRaw(wallet: string): Promise<string | null> {
  const got = await kv(["GET", vaultKey(wallet)]);
  if (got) return typeof got.result === "string" ? got.result : null;
  return memVaults.get(wallet) ?? null;
}

export type CasResult = "ok" | "conflict" | "busy";

/**
 * Stores `json` (a vault at `seq`) only if the stored vault is at `prevSeq` (none for 0), under a
 * short lock shared by every server instance. `check` sees the stored JSON and may refuse by
 * throwing.
 */
export async function putVaultIf(wallet: string, prevSeq: number, json: string, readSeq: (raw: string) => number, check: (raw: string | null) => void = () => {}): Promise<CasResult> {
  const token = await acquireLock("contacts-vault", wallet, 10);
  if (!token) return "busy";
  try {
    const raw = await getVaultRaw(wallet);
    const cur = raw === null ? 0 : readSeq(raw);
    if (cur !== prevSeq) return "conflict";
    check(raw);
    const done = await kv(["SET", vaultKey(wallet), json]);
    if (!done) memVaults.set(wallet, json);
    return "ok";
  } finally {
    await releaseLock("contacts-vault", wallet, token);
  }
}

export async function listRecipientsRaw(wallet: string): Promise<string[]> {
  return (await listRecipientEntries(wallet)).map(([, json]) => json);
}

/** Every stored enrollment as [field, JSON] (the field is what deleteRecipients takes). */
export async function listRecipientEntries(wallet: string): Promise<[string, string][]> {
  const all = await kv(["HGETALL", recipientsKey(wallet)]);
  if (all) {
    const flat = Array.isArray(all.result) ? all.result.map(String) : [];
    const out: [string, string][] = [];
    for (let i = 0; i + 1 < flat.length; i += 2) out.push([flat[i]!, flat[i + 1]!]);
    return out;
  }
  return [...(memRecipients.get(wallet)?.entries() ?? [])];
}

/** Stores (or replaces) one device key's enrollment under its recipient id. false when the wallet already has `max` others. */
export async function saveRecipient(wallet: string, pub: string, json: string, max: number): Promise<boolean> {
  const key = recipientsKey(wallet);
  const exists = await kv(["HEXISTS", key, pub]);
  if (exists) {
    if (exists.result !== 1 && Number((await kv(["HLEN", key]))?.result ?? 0) >= max) return false;
    await kv(["HSET", key, pub, json]);
    return true;
  }
  const m = memRecipients.get(wallet) ?? new Map<string, string>();
  if (!m.has(pub) && m.size >= max) return false;
  m.set(pub, json);
  memRecipients.set(wallet, m);
  return true;
}

/** Deletes every enrollment of the wallet: exactly `DEL niara-wallet:contacts-recipients:<wallet>`. */
export async function deleteAllRecipients(wallet: string): Promise<void> {
  if (await kv(["DEL", recipientsKey(wallet)])) return;
  memRecipients.delete(wallet);
}

/** Deletes the enrollments stored under these fields (recipient ids). */
export async function deleteRecipients(wallet: string, pubs: readonly string[]): Promise<void> {
  if (pubs.length === 0) return;
  if (await kv(["HDEL", recipientsKey(wallet), ...pubs])) return;
  const m = memRecipients.get(wallet);
  for (const p of pubs) m?.delete(p);
}

/** How many plaintext (pre-W7) contact records the wallet still has. */
export async function legacyCount(wallet: string): Promise<number> {
  const n = await kv(["HLEN", legacyKey(wallet)]);
  if (n) return Number(n.result ?? 0);
  return memLegacy.get(wallet)?.size ?? 0;
}

/** Deletes the whole plaintext hash: exactly `DEL niara-wallet:contacts:<wallet>`. Returns how many keys were deleted (0 or 1). */
export async function deleteLegacyHash(wallet: string): Promise<number> {
  const done = await kv(["DEL", legacyKey(wallet)]);
  if (done) return Number(done.result ?? 0);
  return memLegacy.delete(wallet) ? 1 : 0;
}
