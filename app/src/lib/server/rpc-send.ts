// The send path of /api/rpc: limits and the on-chain check that come after the pure policy
// (lib/rpc/send-policy.ts). Fails closed: no shared store, a store error, or an RPC error -> 503,
// and nothing is forwarded.
import "server-only";
import type { Connection } from "@solana/web3.js";
import { checkChargeOnChain, type PaySend } from "../rpc/send-policy.ts";
import { STORE_MISSING_MESSAGE, hit, sharedStoreMissing } from "./rate-limit.ts";

/** Sends per IP and per payer, per window. */
export const SEND_PER_IP = 10;
export const SEND_PER_PAYER = 5;
export const SEND_WINDOW_SEC = 600;

export interface SendRefusal {
  status: 400 | 409 | 429 | 503;
  code: number;
  message: string;
  headers?: Record<string, string>;
}

/** Counts this send against 10 per IP and 5 per payer per 10 minutes; a refusal, or null to go on. */
export async function limitSend(send: PaySend, ip: string): Promise<SendRefusal | null> {
  if (sharedStoreMissing()) return { status: 503, code: -32603, message: STORE_MISSING_MESSAGE };
  try {
    const limited = await hit([
      { name: "rpc-send:ip", key: ip, max: SEND_PER_IP, windowSec: SEND_WINDOW_SEC },
      { name: "rpc-send:payer", key: send.payer.toBase58(), max: SEND_PER_PAYER, windowSec: SEND_WINDOW_SEC },
    ]);
    if (limited) return { status: 429, code: -32429, message: "Too many payments sent from here; wait a few minutes", headers: { "Retry-After": "60" } };
  } catch (e) {
    console.error("rpc send: rate limit store failed", e);
    return { status: 503, code: -32603, message: STORE_MISSING_MESSAGE };
  }
  return null;
}

/** The charge must be open on chain with this mint, amount and rent payer. */
export async function checkSendOnChain(connection: Pick<Connection, "getAccountInfo">, send: PaySend): Promise<SendRefusal | null> {
  try {
    const r = await checkChargeOnChain(connection, send);
    return r.ok ? null : { status: r.status, code: -32602, message: r.message };
  } catch (e) {
    console.error("rpc send: could not read the charge", e);
    return { status: 503, code: -32005, message: "Could not check this charge; try again in a moment", headers: { "Retry-After": "3" } };
  }
}
