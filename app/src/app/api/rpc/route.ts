// POST /api/rpc: same-origin JSON-RPC proxy for the browser's chain reads. It
// forwards to the server's private RPC (SOLANA_RPC_URL), so the browser never
// talks to the public devnet endpoint and the private URL never leaves the
// server. Only the read methods in lib/rpc/allowlist.ts pass, one request per
// call (no batches), with a per-IP rate limit and a body size limit.
import { NextResponse } from "next/server";
import { checkRpcBody, MAX_RPC_BODY_BYTES, RPC_LIMIT_PER_MINUTE } from "@/lib/rpc/allowlist";
import { RpcBusyError, retryingFetch } from "@/lib/rpc/backoff";
import { clientIp, ensureDevnet, serverRpcUrl } from "@/lib/server/env";
import { NOT_DEVNET_MESSAGE, NotDevnetError } from "@/lib/server/cluster";
import { STORE_MISSING_MESSAGE, hit, sharedStoreMissing } from "@/lib/server/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const upstream = retryingFetch(fetch, { retries: 3, baseMs: 300, capMs: 3_000 });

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

  const limited = await hit([{ name: "rpc:ip", key: clientIp(request.headers), max: RPC_LIMIT_PER_MINUTE, windowSec: 60 }]);
  if (limited) return rpcError(429, -32429, "Too many requests", { "Retry-After": "5" });

  const checked = checkRpcBody(await request.text());
  if (!checked.ok) return rpcError(checked.status, -32600, checked.message);

  try {
    await ensureDevnet();
    const res = await upstream(serverRpcUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(checked.request),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    return new NextResponse(res.body, {
      status: res.status,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  } catch (e) {
    if (e instanceof NotDevnetError) return rpcError(503, -32005, NOT_DEVNET_MESSAGE);
    if (e instanceof RpcBusyError) return rpcError(503, -32005, "The RPC is busy", { "Retry-After": "3" });
    console.error("rpc proxy error", e);
    return rpcError(502, -32603, "The RPC could not be reached");
  }
}
