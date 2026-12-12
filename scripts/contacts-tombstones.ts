// Read-only report (W7e task C): for every wallet whose stored contacts vault is a "Delete all"
// tombstone, says whether that tombstone is signed by a device's passkey or by the 12-hour charges
// session key (W7c wrote session-signed ones; since W7e readers and the server refuse them).
//
// It sends only SCAN and GET to the Upstash REST API (any other command is refused below) and
// prints, per tombstone: the wallet address (public), seq, epoch, the time it was signed and the
// signer kind. Never the signature, the nonce, the signed message, a contact or the token.
//
// Usage (the read-only token is enough and is preferred when both are set):
//   UPSTASH_REDIS_REST_URL=... UPSTASH_REDIS_REST_READONLY_TOKEN=... node scripts/contacts-tombstones.ts
// Vercel's Upstash integration names them KV_REST_API_URL and KV_REST_API_READ_ONLY_TOKEN (or
// KV_REST_API_TOKEN); those work too. Exit code: 0 when no session-signed tombstone is left, 2 when
// some are, 1 on an error.

const VAULT_PREFIX = "niara-wallet:contacts-vault:";
const READ_ONLY = new Set(["SCAN", "GET"]);

function env(...names: string[]): string | undefined {
  for (const n of names) {
    const v = process.env[n]?.trim();
    if (v) return v;
  }
  return undefined;
}

type Store = { url: string; token: string };

/** Sends one command; only SCAN and GET ever leave this script. */
export async function command(store: Store, cmd: string[]): Promise<unknown> {
  if (!READ_ONLY.has(cmd[0]!)) throw new Error(`refused: ${cmd[0]} is not a read-only command`);
  const { url, token } = store;
  const res = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(cmd) });
  const out = (await res.json().catch(() => null)) as { result?: unknown; error?: string } | null;
  if (!res.ok || !out || out.error) throw new Error(`${cmd[0]} failed: HTTP ${res.status}${out?.error ? ` (${out.error})` : ""}`);
  return out.result;
}

export type Signer = "passkey" | "session" | "other" | "unreadable";

/** What the report needs from one stored value; null when it is not a tombstone. */
export function classify(raw: string): { seq: number | null; epoch: number | null; at: number | null; signer: Signer } | null {
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (o?.v !== "deleted") return null;
  const num = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) ? v : null);
  const kind = (o.proof as { kind?: unknown } | undefined)?.kind;
  const signer: Signer = kind === "passkey" ? "passkey" : kind === "session" ? "session" : typeof kind === "string" ? "other" : "unreadable";
  return { seq: num(o.seq), epoch: num(o.epoch), at: num(o.at), signer };
}

async function main() {
  const url = env("UPSTASH_REDIS_REST_URL", "KV_REST_API_URL");
  const token = env("UPSTASH_REDIS_REST_READONLY_TOKEN", "KV_REST_API_READ_ONLY_TOKEN", "UPSTASH_REDIS_REST_TOKEN", "KV_REST_API_TOKEN");
  if (!url || !token) {
    console.error("Set UPSTASH_REDIS_REST_URL and a token (UPSTASH_REDIS_REST_READONLY_TOKEN preferred), or the KV_REST_API_* names.");
    process.exit(1);
  }
  const store = { url, token };
  const counts = { vaults: 0, tombstones: 0, passkey: 0, session: 0, other: 0, unreadable: 0 };
  let cursor = "0";
  do {
    const [next, keys] = (await command(store, ["SCAN", cursor, "MATCH", `${VAULT_PREFIX}*`, "COUNT", "200"])) as [string, string[]];
    cursor = String(next);
    for (const key of keys) {
      const raw = await command(store, ["GET", key]);
      if (typeof raw !== "string") continue;
      counts.vaults++;
      const t = classify(raw);
      if (!t) continue;
      counts.tombstones++;
      counts[t.signer]++;
      const wallet = key.slice(VAULT_PREFIX.length);
      const at = t.at === null ? "?" : new Date(t.at * 1000).toISOString();
      console.log(`${wallet}  seq=${t.seq ?? "?"}  epoch=${t.epoch ?? "?"}  signed=${at}  signer=${t.signer}`);
    }
  } while (cursor !== "0");
  console.log(
    `\n${counts.vaults} stored contact records, ${counts.tombstones} tombstones: ${counts.passkey} passkey-signed, ${counts.session} session-signed` +
      (counts.other || counts.unreadable ? `, ${counts.other} other, ${counts.unreadable} without a readable proof` : ""),
  );
  process.exit(counts.session > 0 ? 2 : 0);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : "failed");
    process.exit(1);
  });
}
