// One Upstash REST command, or null when Upstash is not configured and this server may use its own
// memory (local development and the e2e tests). In production without Upstash it throws
// SharedStoreMissing instead (rate-limit.ts, storeConfig): nothing falls back to one instance's memory.
import "server-only";
import { storeConfig } from "./rate-limit.ts";

export async function kv(command: string[]): Promise<{ result: unknown } | null> {
  const cfg = storeConfig();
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
