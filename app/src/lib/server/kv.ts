// One Upstash REST command, or null when Upstash is not configured (the callers then use this
// instance's memory: fine for local development and the e2e tests, not for production on Vercel).
import "server-only";
import { redisConfig } from "./rate-limit.ts";

export async function kv(command: string[]): Promise<{ result: unknown } | null> {
  const cfg = redisConfig();
  if (!cfg) return null;
  const res = await fetch(cfg.url, {
    method: "POST",
    headers: { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(command),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`store: HTTP ${res.status}`);
  return { result: ((await res.json()) as { result?: unknown }).result ?? null };
}
