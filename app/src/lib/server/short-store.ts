// Storage for short links (see lib/short-link.ts). Upstash when configured
// (shared by every server instance), else this instance's memory, which is only
// allowed in local development and the e2e tests: in production storeConfig()
// throws SharedStoreMissing (rate-limit.ts).
import "server-only";
import { processMap } from "./memory.ts";
import { storeConfig } from "./rate-limit.ts";
import type { ShortTarget } from "../short-link";

const memory = processMap<string, { value: string; expiresAt: number }>("short:memory");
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
  const cfg = storeConfig();
  if (cfg) return (await redis(cfg, ["SET", key(id), value, "NX", "EX", String(ttlSec)])) === "OK";
  const now = Date.now();
  const cur = memory.get(id);
  if (cur && cur.expiresAt > now) return false;
  memory.set(id, { value, expiresAt: now + ttlSec * 1000 });
  if (memory.size > 10_000) for (const [k, v] of memory) if (v.expiresAt <= now) memory.delete(k);
  return true;
}

export async function getShort(id: string): Promise<ShortTarget | null> {
  const cfg = storeConfig();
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

// ---------------------------------------------------------------- paid markers

/** How long "this reference was paid" is remembered (a cache: the chain stays the source of truth). */
export const PAID_MARKER_TTL_SEC = 24 * 60 * 60;
const paidKey = (reference: string) => `niara-wallet:paid:${reference}`;
const paidMemory = processMap<string, { signature: string; expiresAt: number }>("short:paidMemory");

/**
 * Remembers that `reference` has a successful payment (`signature`). Only call this after checking
 * the chain: /a/<id> trusts the marker and answers "already paid" without an RPC call.
 */
export async function markPaid(reference: string, signature: string): Promise<void> {
  const cfg = storeConfig();
  if (cfg) {
    await redis(cfg, ["SET", paidKey(reference), signature, "EX", String(PAID_MARKER_TTL_SEC)]);
    return;
  }
  const now = Date.now();
  paidMemory.set(reference, { signature, expiresAt: now + PAID_MARKER_TTL_SEC * 1000 });
  if (paidMemory.size > 10_000) for (const [k, v] of paidMemory) if (v.expiresAt <= now) paidMemory.delete(k);
}

/** The signature of the payment that was marked, or null. A store failure reads as null (the page then checks the chain). */
export async function getPaid(reference: string): Promise<string | null> {
  try {
    const cfg = storeConfig();
    if (cfg) {
      const raw = await redis(cfg, ["GET", paidKey(reference)]);
      return typeof raw === "string" && /^[1-9A-HJ-NP-Za-km-z]{60,100}$/.test(raw) ? raw : null;
    }
    const cur = paidMemory.get(reference);
    return cur && cur.expiresAt > Date.now() ? cur.signature : null;
  } catch {
    return null;
  }
}
