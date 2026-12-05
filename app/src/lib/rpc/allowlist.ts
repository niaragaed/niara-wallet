// What the same-origin /api/rpc proxy accepts. The browser reads chain state
// (the relayer sends Niara transactions), so the read methods the app really
// calls are listed, plus one narrow send: sendTransaction of a charge payment
// exactly as /api/pay builds it (create the recipient's token account, then
// pay_charge), fully signed by its fee payer. That is how a payer whose wallet
// only signs (Trezor, Ledger over USB, a wallet without signAndSend) gets the
// /api/pay transaction on chain. No simulateTransaction, no requestAirdrop,
// no batches. Pure: easy to test.
import { PROGRAM_ID } from "../niara.ts";
import { inspectPaySend, type PaySend } from "./send-policy.ts";

/** Largest request body the proxy reads, in bytes. */
export const MAX_RPC_BODY_BYTES = 4096;

/** Requests per IP per minute through the proxy. A home load is about 20; polling adds a few per minute. */
export const RPC_LIMIT_PER_MINUTE = 240;

type Check = (params: unknown[]) => string | null;

const MAX_SIGNATURES = 25;
const MAX_MULTIPLE_ACCOUNTS = 8;

/** Null when `base64` is a charge payment this proxy may send (send-policy.ts lists every check). */
export function checkPayChargeSend(base64: unknown): string | null {
  const r = inspectPaySend(base64);
  return r.ok ? null : r.why;
}

/** method -> parameter check (null = fine, string = why not). */
export const ALLOWED_METHODS: Readonly<Record<string, Check>> = {
  getAccountInfo: () => null,
  getMultipleAccounts: (p) =>
    Array.isArray(p[0]) && p[0].length > 0 && p[0].length <= MAX_MULTIPLE_ACCOUNTS ? null : `getMultipleAccounts takes 1 to ${MAX_MULTIPLE_ACCOUNTS} accounts`,
  getMinimumBalanceForRentExemption: () => null,
  // The scan of a whole program is the heaviest call: only our own program, always filtered.
  getProgramAccounts: (p) => {
    if (p[0] !== PROGRAM_ID.toBase58()) return "getProgramAccounts is limited to the niara_wallet program";
    const filters = (p[1] as { filters?: unknown } | undefined)?.filters;
    return Array.isArray(filters) && filters.length > 0 ? null : "getProgramAccounts needs filters";
  },
  getSignaturesForAddress: (p) => {
    const limit = (p[1] as { limit?: unknown } | undefined)?.limit;
    return typeof limit === "number" && Number.isInteger(limit) && limit >= 1 && limit <= MAX_SIGNATURES
      ? null
      : `getSignaturesForAddress needs a limit of 1 to ${MAX_SIGNATURES}`;
  },
  getTransaction: () => null,
  // Transaction confirmation by polling (no WebSocket).
  getSignatureStatuses: (p) =>
    Array.isArray(p[0]) && p[0].length > 0 && p[0].length <= 4 ? null : "getSignatureStatuses takes 1 to 4 signatures",
  getBlockHeight: () => null,
  // Base64 only, with preflight (a failing payment is refused by the RPC, not landed).
  sendTransaction: (p) => {
    const opts = p[1] as { encoding?: unknown; skipPreflight?: unknown } | undefined;
    if (opts?.encoding !== "base64" || opts.skipPreflight === true) return "sendTransaction needs base64 encoding and preflight";
    return checkPayChargeSend(p[0]);
  },
};

export interface RpcRequest {
  jsonrpc: "2.0";
  id: number | string | null;
  method: string;
  params: unknown[];
}

export type RpcCheck =
  | { ok: true; request: RpcRequest; /** For sendTransaction: what the payment names (rate limits and the chain check use it). */ send?: PaySend }
  | { ok: false; status: 400 | 403 | 413; code: "too-large" | "bad-request" | "batch" | "method-not-allowed" | "bad-params"; message: string };

/** Validates a raw request body. The returned request is rebuilt from known fields only. */
export function checkRpcBody(text: string): RpcCheck {
  if (new TextEncoder().encode(text).length > MAX_RPC_BODY_BYTES) {
    return { ok: false, status: 413, code: "too-large", message: "Request body too large" };
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { ok: false, status: 400, code: "bad-request", message: "Body must be a JSON-RPC request" };
  }
  if (Array.isArray(body)) return { ok: false, status: 400, code: "batch", message: "Batch requests are not accepted" };
  if (typeof body !== "object" || body === null) {
    return { ok: false, status: 400, code: "bad-request", message: "Body must be a JSON-RPC request" };
  }
  const { jsonrpc, id, method, params } = body as Record<string, unknown>;
  const idOk = id === null || typeof id === "number" || (typeof id === "string" && id.length <= 64);
  if (jsonrpc !== "2.0" || !idOk || typeof method !== "string") {
    return { ok: false, status: 400, code: "bad-request", message: "Body must be a JSON-RPC 2.0 request" };
  }
  if (!Object.hasOwn(ALLOWED_METHODS, method)) {
    return { ok: false, status: 403, code: "method-not-allowed", message: `Method not allowed: ${method.slice(0, 64)}` };
  }
  if (params !== undefined && (!Array.isArray(params) || params.length > 4)) {
    return { ok: false, status: 400, code: "bad-params", message: "params must be an array of at most 4 items" };
  }
  const list = (params as unknown[] | undefined) ?? [];
  const why = ALLOWED_METHODS[method]!(list);
  if (why) return { ok: false, status: 400, code: "bad-params", message: why };
  const request: RpcRequest = { jsonrpc: "2.0", id: id as number | string | null, method, params: list };
  if (method === "sendTransaction") {
    const inspected = inspectPaySend(list[0]);
    if (inspected.ok) return { ok: true, request, send: inspected.send };
  }
  return { ok: true, request };
}
