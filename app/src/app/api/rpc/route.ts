// POST /api/rpc: same-origin JSON-RPC proxy for the browser's chain reads. It
// forwards to the server's private RPC (SOLANA_RPC_URL, with SOLANA_RPC_API_KEY in the X-Api-Key
// header, or in the api-key query parameter with SOLANA_RPC_KEY_MODE=query: rpc-config.ts), so the
// browser never talks to the public devnet endpoint and the key never leaves the server: the upstream
// request goes through rpcFetch, which removes the key from the body passed back and from any error.
// Only the read methods in lib/rpc/allowlist.ts pass, one request per call (no batches), with a
// per-IP rate limit and a body size limit. The one send (a charge payment of /api/pay's shape) has
// its own limits and an on-chain check (lib/rpc/send-policy.ts, lib/server/rpc-send.ts): its payer's
// budget is counted only after the payer's signature verified and the charge was found open on chain (W7f).
import { NextResponse } from "next/server";
import { checkRpcBody, MAX_RPC_BODY_BYTES } from "@/lib/rpc/allowlist";
import { RpcBusyError, retryingFetch } from "@/lib/rpc/backoff";
import { admitSend } from "@/lib/server/rpc-send";
import { clientIp, ensureDevnet, serverConnection, serverRpcConfig } from "@/lib/server/env";
import { NOT_DEVNET_MESSAGE, NotDevnetError } from "@/lib/server/cluster";
import { RpcConfigError, errorText, redactRpcKey, rpcFetch, rpcPostInit, type RpcConfig } from "@/lib/server/rpc-config";
import { STORE_MISSING_MESSAGE, hit, sharedStoreMissing } from "@/lib/server/rate-limit";
import { IP_TIERS, ipLimit } from "@/lib/server/limits";
import { verifiedRequest } from "@/lib/server/botid-pass";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The upstream fetch for one configuration: rpcFetch (key placement and redaction) under our retry. */
const upstream = (rpc: RpcConfig) => retryingFetch(rpcFetch(rpc, fetch), { retries: 3, baseMs: 300, capMs: 3_000 });

function rpcError(status: number, code: number, message: string, extra: Record<string, string> = {}) {
  return NextResponse.json(
    { jsonrpc: "2.0", id: null, error: { code, message } },
    { status, headers: { "Cache-Control": "no-store", ...extra } },
  );
}

export async function POST(request: Request) {
  if (sharedStoreMissing()) return rpcError(503, -32603, STORE_MISSING_MESSAGE);
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_RPC_BODY_BYTES) return rpcError(413, -32600, "Request body too large");

  // A BotID pass (botid-pass.ts) lifts the per-IP ceiling; without one the standard limit applies.
  const verified = verifiedRequest(request);
  const limited = await hit([ipLimit("rpc:ip", clientIp(request.headers), IP_TIERS.rpcRead, verified)]);
  if (limited) return rpcError(429, -32429, "Too many requests", { "Retry-After": "5" });

  const checked = checkRpcBody(await request.text());
  if (!checked.ok) return rpcError(checked.status, -32600, checked.message);

  try {
    // The send path (checkRpcBody verified the payer's signature): 10 per IP, then the chain check,
    // then 5 per payer per 10 minutes, counted once per transaction (rpc-send.ts admitSend).
    if (checked.send) {
      const refused = await admitSend(serverConnection, checked.send, clientIp(request.headers), ensureDevnet, verified);
      if (refused) return rpcError(refused.status, refused.code, refused.message, refused.headers);
    } else {
      await ensureDevnet();
    }
    const rpc = serverRpcConfig();
    const res = await upstream(rpc)(rpc.url, rpcPostInit(rpc, JSON.stringify(checked.request)));
    return new NextResponse(res.body, {
      status: res.status,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  } catch (e) {
    if (e instanceof NotDevnetError) return rpcError(503, -32005, NOT_DEVNET_MESSAGE);
    // A refused SOLANA_RPC_URL / SOLANA_RPC_API_KEY (the instance also refused to start): the error's
    // message names the rule, never the value.
    if (e instanceof RpcConfigError) {
      console.error(`[rpc-config] ${e.message}`);
      return rpcError(503, -32603, "The server's RPC is not configured");
    }
    if (e instanceof RpcBusyError) return rpcError(503, -32005, "The RPC is busy", { "Retry-After": "3" });
    // rpcFetch already removed the key from what it threw; redactRpcKey covers anything else.
    console.error("rpc proxy error", redactRpcKey(errorText(e), process.env));
    return rpcError(502, -32603, "The RPC could not be reached");
  }
}
