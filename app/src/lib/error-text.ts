// One readable sentence for any error the UI can hit.
import type { Dictionary } from "./i18n/en.ts";
import { RelayError, STALE_NONCE } from "./chain.ts";
import { OwnerActionError } from "./owner.ts";
import { PasskeyError } from "./passkey.ts";
import { RpcBusyError } from "./rpc/backoff.ts";

/** What a raw RPC failure looks like once web3.js has wrapped it. */
const RPC_BUSY_MESSAGE = /too many requests|rate.?limit|\b(429|502|503|504)\b|failed to fetch|fetch failed|networkerror|load failed/i;

/** True for an RPC that is busy or unreachable: worth retrying, never worth showing raw. */
export function isRpcBusy(e: unknown): boolean {
  if (e instanceof RpcBusyError) return true;
  if (e instanceof RelayError || e instanceof PasskeyError) return false;
  return e instanceof Error && RPC_BUSY_MESSAGE.test(e.message);
}

export function errorText(e: unknown, t: Dictionary): string {
  if (e instanceof PasskeyError) return e.code === "cancelled" ? t.errors.cancelled : e.message;
  // The wallet moved on (another device's action used the nonce first): nothing was sent or moved.
  if (e instanceof OwnerActionError && e.code === "stale") return t.errors.stale;
  if (e instanceof RelayError) {
    if (e.code === STALE_NONCE) return t.errors.stale;
    if (e.code === "busy") return t.errors.busy;
    if (e.code === "not-configured") return t.errors.noRelayer;
    if (e.code === "network") return t.errors.network;
    if (e.code === "rate-limited") return t.errors.rateLimited;
    return e.message;
  }
  if (isRpcBusy(e)) return t.errors.rpcBusy;
  // A JSON-RPC error body (a refused method, a node error): technical text, not for the user.
  if (e instanceof Error && e.name === "SolanaJSONRPCError") return t.errors.generic;
  if (e instanceof Error && e.message) return e.message;
  return t.errors.generic;
}
