// The send path of /api/rpc: limits and the on-chain check that come after the pure policy
// (lib/rpc/send-policy.ts). Fails closed: no shared store, a store error, or an RPC error -> 503,
// and nothing is forwarded.
//
// Order (W7f task B), so that nobody can use up another payer's budget:
//   1. (checkRpcBody -> inspectPaySend) the shape and the payer's signature: a transaction naming a
//      payer without that payer's valid signature never gets here;
//   2. the per-IP limit (one source cannot make the server read the chain without end);
//   3. the charge is open on chain with the transaction's mint, amount and rent payer;
//   4. only then the payer's budget, once per distinct transaction.
// A valid signature alone does not prove a new payment: a payment that landed is public, so anyone
// can send its signed bytes again. Before W7f the payer was counted before step 3, so five replays
// of a victim's paid (or failed) payment, refused on chain anyway, locked that payer out for ten
// minutes. Now a replay of a paid charge is refused at step 3 without counting, and a replay of a
// transaction already counted (same signature) is forwarded (the cluster runs a signature once) but
// not counted again.
import "server-only";
import type { Connection } from "@solana/web3.js";
import { checkChargeOnChain, type PaySend } from "../rpc/send-policy.ts";
import { STORE_MISSING_MESSAGE, hit, sharedStoreMissing } from "./rate-limit.ts";
import { IP_TIERS, ipLimit } from "./limits.ts";

/** Sends per IP (standard tier; a BotID pass lifts it, limits.ts IP_TIERS.rpcSend) and per payer, per window. */
export const SEND_PER_IP = IP_TIERS.rpcSend.standard;
export const SEND_PER_PAYER = 5;
export const SEND_WINDOW_SEC = 600;

export interface SendRefusal {
  status: 400 | 409 | 429 | 503;
  code: number;
  message: string;
  headers?: Record<string, string>;
}

const storeFailed = (e: unknown): SendRefusal => {
  console.error("rpc send: rate limit store failed", e);
  return { status: 503, code: -32603, message: STORE_MISSING_MESSAGE };
};
const tooMany: SendRefusal = { status: 429, code: -32429, message: "Too many payments sent from here; wait a few minutes", headers: { "Retry-After": "60" } };

/** Step 2: counts this send against 10 per IP per 10 minutes (40 with a BotID pass); a refusal, or null to go on. */
export async function limitSendIp(ip: string, verified = false): Promise<SendRefusal | null> {
  if (sharedStoreMissing()) return { status: 503, code: -32603, message: STORE_MISSING_MESSAGE };
  try {
    if (await hit([ipLimit("rpc-send:ip", ip, IP_TIERS.rpcSend, verified)])) return tooMany;
  } catch (e) {
    return storeFailed(e);
  }
  return null;
}

/**
 * Step 4: counts the payer's budget (5 per 10 minutes), only for a send whose signature verified and
 * whose charge is open on chain. The same signed transaction is counted once: its repeats pass
 * without touching the budget.
 */
export async function countPayerSend(send: PaySend): Promise<SendRefusal | null> {
  if (sharedStoreMissing()) return { status: 503, code: -32603, message: STORE_MISSING_MESSAGE };
  try {
    const repeat = await hit([{ name: "rpc-send:tx", key: send.signature, max: 1, windowSec: SEND_WINDOW_SEC }]);
    if (repeat) return null;
    if (await hit([{ name: "rpc-send:payer", key: send.payer.toBase58(), max: SEND_PER_PAYER, windowSec: SEND_WINDOW_SEC }])) return tooMany;
  } catch (e) {
    return storeFailed(e);
  }
  return null;
}

/** Step 3: the charge must be open on chain with this mint, amount and rent payer. */
export async function checkSendOnChain(connection: Pick<Connection, "getAccountInfo">, send: PaySend): Promise<SendRefusal | null> {
  try {
    const r = await checkChargeOnChain(connection, send);
    return r.ok ? null : { status: r.status, code: -32602, message: r.message };
  } catch (e) {
    console.error("rpc send: could not read the charge", e);
    return { status: 503, code: -32005, message: "Could not check this charge; try again in a moment", headers: { "Retry-After": "3" } };
  }
}

/**
 * Steps 2 to 4 for a send that passed checkRpcBody (step 1). `chain` is read only after the per-IP
 * limit; `beforeChain` runs just before it (the route's ensureDevnet). Null: forward it.
 */
export async function admitSend(
  chain: () => Pick<Connection, "getAccountInfo">,
  send: PaySend,
  ip: string,
  beforeChain: () => Promise<void> = async () => {},
  verified = false,
): Promise<SendRefusal | null> {
  const ipRefused = await limitSendIp(ip, verified);
  if (ipRefused) return ipRefused;
  await beforeChain();
  const chainRefused = await checkSendOnChain(chain(), send);
  if (chainRefused) return chainRefused;
  return countPayerSend(send);
}
