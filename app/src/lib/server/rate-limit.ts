// Fixed-window rate limits for the relayer and faucet routes.
//
// With UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN (or Vercel's
// KV_REST_API_URL + KV_REST_API_TOKEN) the counters are shared by every server
// instance. Without them they live in this instance's memory: fine for local
// development, best effort on Vercel. The daily caps that cost SOL (rent,
// faucet) do not depend on this: they are enforced on-chain (markers.ts).
import "server-only";

export interface Limit {
  /** Counter name, e.g. "relay:ip". */
  name: string;
  key: string;
  max: number;
  windowSec: number;
}

const memory = new Map<string, { count: number; resetAt: number }>();

/** Upstash (or Vercel KV) REST credentials, if set. Also used by short-store.ts. */
export function redisConfig(): { url: string; token: string } | null {
  const url = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ""), token } : null;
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
  const cfg = redisConfig();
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
