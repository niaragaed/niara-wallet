// A per-key lock shared by every server instance: Upstash SET NX EX, with a short TTL so a request
// that dies cannot hold it for long, and released only by its holder (compare-and-delete in one
// script). Memory is used only where storeConfig() allows it (development, local-validator tests);
// in production without Upstash kv() throws SharedStoreMissing (rate-limit.ts).
import "server-only";
import { processMap } from "./memory.ts";
import { randomBytes } from "node:crypto";
import { kv } from "./kv.ts";

const memory = processMap<string, { token: string; expiresAt: number }>("lock:memory");
const lockKey = (name: string, key: string) => `niara-wallet:lock:${name}:${key}`;
const RELEASE = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

/** A token if the lock was free (now held for `ttlSec`), or null if another request holds it. */
export async function acquireLock(name: string, key: string, ttlSec: number): Promise<string | null> {
  const k = lockKey(name, key);
  const token = randomBytes(16).toString("hex");
  const set = await kv(["SET", k, token, "NX", "EX", String(ttlSec)]);
  if (set) return set.result === "OK" ? token : null;
  const now = Date.now();
  const cur = memory.get(k);
  if (cur && cur.expiresAt > now) return null;
  memory.set(k, { token, expiresAt: now + ttlSec * 1000 });
  return token;
}

/** Releases the lock if `token` still holds it (after the TTL another request may hold it). */
export async function releaseLock(name: string, key: string, token: string): Promise<void> {
  const k = lockKey(name, key);
  const done = await kv(["EVAL", RELEASE, "1", k, token]);
  if (done) return;
  if (memory.get(k)?.token === token) memory.delete(k);
}

const EXTEND = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('expire', KEYS[1], ARGV[2]) else return 0 end";

/**
 * Keeps the lock for `ttlSec` from now if `token` still holds it (true), else false. A holder hands
 * its lock on this way: owner-order.ts gives a refused device the wallet's next turn (owner-turn.ts).
 */
export async function extendLock(name: string, key: string, token: string, ttlSec: number): Promise<boolean> {
  const k = lockKey(name, key);
  const done = await kv(["EVAL", EXTEND, "1", k, token, String(ttlSec)]);
  if (done) return done.result === 1;
  const cur = memory.get(k);
  if (!cur || cur.token !== token || cur.expiresAt <= Date.now()) return false;
  memory.set(k, { token, expiresAt: Date.now() + ttlSec * 1000 });
  return true;
}
