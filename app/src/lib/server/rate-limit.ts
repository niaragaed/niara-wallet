// Fixed-window rate limits for the relayer, faucet, pay, RPC proxy, short-link and charges routes.
//
// With UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN (or Vercel's
// KV_REST_API_URL + KV_REST_API_TOKEN) the counters, and the stores in kv.ts and
// short-store.ts, are shared by every server instance.
//
// Fails closed: in production (NODE_ENV=production) a missing store is an error,
// never a fallback to one instance's memory, and every rate-limited route answers
// 503. Only development (next dev, unit tests) and the end-to-end setup on a local
// validator (NIARA_ALLOW_LOCAL_VALIDATOR=1 with a 127.0.0.1 RPC, env.ts) use memory.
// The daily caps that cost SOL (rent, faucet) are also enforced on-chain (markers.ts).
import "server-only";
import { processMap } from "./memory.ts";
import { localValidatorAllowed } from "./env.ts";

export interface Limit {
  /** Counter name, e.g. "relay:ip". */
  name: string;
  key: string;
  max: number;
  windowSec: number;
}

const memory = processMap<string, { count: number; resetAt: number }>("rate-limit:memory");

/** Upstash (or Vercel KV) REST credentials, if set. */
export function redisConfig(): { url: string; token: string } | null {
  const url = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ""), token } : null;
}

export const STORE_MISSING_MESSAGE = "This server is not configured with its shared store, so it refuses the request; try again later";

/** Thrown in production when the shared store is not configured (routes answer 503). */
export class SharedStoreMissing extends Error {
  constructor() {
    super(STORE_MISSING_MESSAGE);
  }
}

/** True when this server must not fall back to its own memory: production, except the local-validator test setup. */
export function sharedStoreRequired(): boolean {
  return process.env.NODE_ENV === "production" && !localValidatorAllowed();
}

/** True when a rate-limited route must answer 503: the store is required and not configured. */
export function sharedStoreMissing(): boolean {
  return sharedStoreRequired() && redisConfig() === null;
}

/**
 * The store to use: Upstash, or null for this instance's memory (development and tests only).
 * Throws SharedStoreMissing in production without Upstash. kv.ts and short-store.ts use it too.
 */
export function storeConfig(): { url: string; token: string } | null {
  const cfg = redisConfig();
  if (!cfg && sharedStoreRequired()) throw new SharedStoreMissing();
  return cfg;
}

async function incrRedis(cfg: { url: string; token: string }, key: string, windowSec: number): Promise<number> {
  const res = await fetch(`${cfg.url}/pipeline`, {
    method: "POST",
    headers: { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json" },
    body: JSON.stringify([
      ["INCR", key],
      ["EXPIRE", key, String(windowSec)],
    ]),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`rate limit store: HTTP ${res.status}`);
  const out = (await res.json()) as { result?: unknown }[];
  return Number(out[0]?.result);
}

function incrMemory(key: string, windowSec: number, now: number): number {
  const cur = memory.get(key);
  if (!cur || cur.resetAt <= now) {
    memory.set(key, { count: 1, resetAt: now + windowSec * 1000 });
    if (memory.size > 50_000) {
      for (const [k, v] of memory) if (v.resetAt <= now) memory.delete(k);
    }
    return 1;
  }
  cur.count++;
  return cur.count;
}

/** Counts one hit against every limit; returns the first limit that is exceeded, if any. */
export async function hit(limits: Limit[]): Promise<Limit | null> {
  const cfg = storeConfig();
  const now = Date.now();
  for (const l of limits) {
    const window = Math.floor(now / (l.windowSec * 1000));
    const key = `niara-wallet:${l.name}:${l.key}:${window}`;
    const count = cfg ? await incrRedis(cfg, key, l.windowSec) : incrMemory(key, l.windowSec, now);
    if (count > l.max) return l;
  }
  return null;
}

export function sharedStore(): boolean {
  return redisConfig() !== null;
}
