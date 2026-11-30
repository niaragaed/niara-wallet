// POST /api/short/used { a }: the approval page calls this after the owner's approval was sent,
// with the agent's request (`a`, as in /approve#a=...). The server decodes the request itself and
// checks the chain itself with the shared paid rule (lib/payment-proof.ts: the reference AND
// exactly the requested amount to the requested account). Only a valid payment is remembered, in
// the same store as the short links, so that /a/<id> can answer "already paid" without an RPC
// call. The chain stays the source of truth: a missing marker only means the page checks again.
import { NextResponse } from "next/server";
import { clientIp, ensureDevnet, serverConnection } from "@/lib/server/env";
import { STORE_MISSING_MESSAGE, hit, sharedStoreMissing } from "@/lib/server/rate-limit";
import { markPaid } from "@/lib/server/short-store";
import { tokenProgramOf } from "@/lib/server/payment";
import { NOT_DEVNET_MESSAGE, NotDevnetError } from "@/lib/server/cluster";
import { ApprovalError, decodeProposal } from "@/lib/approval";
import { expectedForTransfer, verifyPayment } from "@/lib/payment-proof";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function json(body: unknown, status: number) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (sharedStoreMissing()) return json({ ok: false, code: "store-missing", error: STORE_MISSING_MESSAGE }, 503);
  const limited = await hit([{ name: "short-used:ip", key: clientIp(request.headers), max: 30, windowSec: 600 }]);
  if (limited) return json({ ok: false, code: "rate-limited" }, 429);

  let encoded: string;
  try {
    const text = await request.text();
    if (text.length > 5000) return json({ ok: false, code: "too-large" }, 413);
    const value = (JSON.parse(text) as { a?: unknown })?.a;
    if (typeof value !== "string") throw new Error("a");
    encoded = value;
  } catch {
    return json({ ok: false, code: "bad-request" }, 400);
  }

  let proposal;
  try {
    proposal = decodeProposal(encoded, Math.floor(Date.now() / 1000));
  } catch (e) {
    if (e instanceof ApprovalError) return json({ ok: false, code: "bad-request", error: e.message }, 400);
    throw e;
  }
  const action = proposal.action;
  if (action.kind === "updateAgentLimits" || !action.reference) return json({ ok: true, marked: false }, 200);

  try {
    await ensureDevnet();
    const conn = serverConnection();
    const tokenProgram = action.kind === "transferToken" ? await tokenProgramOf(conn, action.mint) : null;
    const verdict = await verifyPayment(conn, expectedForTransfer(action, tokenProgram)!);
    if (verdict.state !== "paid") return json({ ok: true, marked: false, state: verdict.state }, 200);
    await markPaid(action.reference.toBase58(), verdict.signature);
    return json({ ok: true, marked: true }, 200);
  } catch (e) {
    if (e instanceof NotDevnetError) return json({ ok: false, code: "not-devnet", error: NOT_DEVNET_MESSAGE }, 503);
    console.error("short/used error", e);
    return json({ ok: false, code: "busy" }, 503);
  }
}
