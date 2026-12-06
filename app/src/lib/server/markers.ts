// Daily caps that survive serverless restarts, kept on-chain instead of in a
// database. For (purpose, wallet, UTC day) there are `cap` marker addresses:
//   marker_i = sha256("niara-wallet:marker:v1" | purpose | wallet | day | i)
// Each capped transaction includes a 0-lamport System transfer from the payer
// to a free marker, so the marker shows up in getSignaturesForAddress. A slot
// is used once a successful transaction touched it.
import { PublicKey, SystemProgram, type Connection, type TransactionInstruction } from "@solana/web3.js";
import { sha256 } from "../niara.ts";
import type { CurrencyCode } from "../currencies.ts";

/** "faucet" is the test USDT's (as before W4); each other test token has its own "faucet:<code>". */
export type MarkerPurpose = "rent" | "faucet" | `faucet:${Exclude<CurrencyCode, "USDT">}` | "charge-rent" | "device-rent";

export function utcDay(nowMs = Date.now()): number {
  return Math.floor(nowMs / 86_400_000);
}

export async function markerAddress(purpose: MarkerPurpose, wallet: PublicKey, day: number, slot: number): Promise<PublicKey> {
  const enc = new TextEncoder();
  const b = new Uint8Array(8);
  new DataView(b.buffer).setUint32(0, day, true);
  new DataView(b.buffer).setUint32(4, slot, true);
  const parts = [enc.encode("niara-wallet:marker:v1"), enc.encode(purpose), wallet.toBytes(), b];
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    all.set(p, o);
    o += p.length;
  }
  return new PublicKey(await sha256(all));
}

async function used(connection: Connection, marker: PublicKey): Promise<boolean> {
  const sigs = await connection.getSignaturesForAddress(marker, { limit: 5 }, "confirmed");
  return sigs.some((s) => s.err === null);
}

/** First free marker for today, or null when the daily cap is reached. */
export async function freeMarker(
  connection: Connection,
  purpose: MarkerPurpose,
  wallet: PublicKey,
  cap: number,
  nowMs = Date.now(),
): Promise<PublicKey | null> {
  const day = utcDay(nowMs);
  for (let slot = 0; slot < cap; slot++) {
    const m = await markerAddress(purpose, wallet, day, slot);
    if (!(await used(connection, m))) return m;
  }
  return null;
}

export function markerInstruction(payer: PublicKey, marker: PublicKey): TransactionInstruction {
  return SystemProgram.transfer({ fromPubkey: payer, toPubkey: marker, lamports: 0 });
}
