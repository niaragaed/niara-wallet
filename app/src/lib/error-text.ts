// One readable sentence for any error the UI can hit.
import type { Dictionary } from "./i18n/en.ts";
import { RelayError, STALE_NONCE } from "./chain.ts";
import { PROGRAM_TOO_OLD } from "./program-version.ts";
import { reportClientError } from "./client-error-report.ts";
import { OwnerActionError } from "./owner.ts";
import { PasskeyError } from "./passkey.ts";
import { ProgramTooOldError } from "./program-version.ts";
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
  // The deployed program lacks an instruction this action needs (the app is ahead of the program upgrade): nothing was signed or sent.
  if (e instanceof ProgramTooOldError) return t.errors.programTooOld[e.capability] ?? t.errors.programTooOldGeneric;
  if (e instanceof RelayError) {
    if (e.code === PROGRAM_TOO_OLD) return t.errors.programTooOld.executeProposal;
    if (e.code === STALE_NONCE) return t.errors.stale;
    if (e.code === "busy") return t.errors.busy;
    if (e.code === "not-configured") return t.errors.noRelayer;
    if (e.code === "network") return t.errors.network;
    if (e.code === "rate-limited") return t.errors.rateLimited;
    return e.message;
  }
  if (isRpcBusy(e)) return t.errors.rpcBusy;
  // A JSON-RPC error body (a refused method, a node error): technical text, not for the user.
  if (e instanceof Error && e.name === "SolanaJSONRPCError") return hidden(e, t);
  if (e instanceof Error && RUNTIME_ERRORS.has(e.name)) reportClientError("caught", e);
  if (e instanceof Error && e.message) return e.message;
  return hidden(e, t);
}

/** JavaScript's own errors: a bug, never a message written for the user. */
const RUNTIME_ERRORS = new Set(["TypeError", "RangeError", "ReferenceError", "SyntaxError", "EvalError", "URIError"]);

/**
 * An error the screen can only show as "Something went wrong". The screen caught it, so no error
 * boundary or window listener sees it: it is reported (sanitized, a few per page, lib/client-error.ts)
 * so the logs say what it was (W7j task B: Home stalled on such an error and left no trace).
 */
function hidden(e: unknown, t: Dictionary): string {
  reportClientError("caught", withRpcCode(e));
  return t.errors.generic;
}

/** A JSON-RPC error keeps its code in `code`, not in the message: the report carries it ("-32009: ..."). */
function withRpcCode(e: unknown): unknown {
  if (!(e instanceof Error)) return e;
  const code = (e as { code?: unknown }).code;
  if (typeof code !== "number" || !Number.isInteger(code)) return e;
  return { name: e.name, message: `${code}: ${e.message}`, stack: e.stack };
}
