// Storage for short links (see lib/short-link.ts). Upstash when configured
// (shared by every server instance), else this instance's memory: fine for
// local development and the e2e tests, not for production on Vercel.
import "server-only";
import { redisConfig } from "./rate-limit";
import type { ShortTarget } from "../short-link";

const memory = new Map<string, { value: string; expiresAt: number }>();
const key = (id: string) => `niara-wallet:short:${id}`;

async function redis(cfg: { url: string; token: string }, command: string[]): Promise<unknown> {
  const res = await fetch(cfg.url, {
    method: "POST",
    headers: { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(command),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`short link store: HTTP ${res.status}`);
  return ((await res.json()) as { result?: unknown }).result;
}

/** Stores `t` under `id` for `ttlSec`; false if the id is taken. */
export async function putShort(id: string, t: ShortTarget, ttlSec: number): Promise<boolean> {
  const value = JSON.stringify({ k: t.kind, f: t.fragment });
  const cfg = redisConfig();
  if (cfg) return (await redis(cfg, ["SET", key(id), value, "NX", "EX", String(ttlSec)])) === "OK";
  const now = Date.now();
  const cur = memory.get(id);
  if (cur && cur.expiresAt > now) return false;
  memory.set(id, { value, expiresAt: now + ttlSec * 1000 });
  if (memory.size > 10_000) for (const [k, v] of memory) if (v.expiresAt <= now) memory.delete(k);
  return true;
}

export async function getShort(id: string): Promise<ShortTarget | null> {
  const cfg = redisConfig();
  let raw: unknown;
  if (cfg) raw = await redis(cfg, ["GET", key(id)]);
  else {
    const cur = memory.get(id);
    raw = cur && cur.expiresAt > Date.now() ? cur.value : null;
  }
  if (typeof raw !== "string") return null;
  try {
    const v = JSON.parse(raw) as { k?: unknown; f?: unknown };
    if ((v.k === "approve" || v.k === "cosign") && typeof v.f === "string" && /^[A-Za-z0-9_-]+$/.test(v.f)) {
      return { kind: v.k, fragment: v.f };
    }
  } catch {
    // fall through
  }
  return null;
}
