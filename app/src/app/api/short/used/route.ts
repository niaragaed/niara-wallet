// POST /api/short/used { reference }: the approval page calls this after the owner's approval was
// sent. The server looks the reference up ON-CHAIN itself (it never trusts the caller) and, if a
// successful transaction exists, remembers it in the same store as the short links, so that
// /a/<id> can answer "already paid" without an RPC call. The chain stays the source of truth: a
// missing marker only means the approval page checks the chain, as it always does.
import { NextResponse } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { clientIp, ensureDevnet, serverConnection } from "@/lib/server/env";
import { hit } from "@/lib/server/rate-limit";
import { markPaid } from "@/lib/server/short-store";
import { NOT_DEVNET_MESSAGE, NotDevnetError } from "@/lib/server/cluster";
import { checkReference } from "@/lib/reference";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function json(body: unknown, status: number) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const limited = await hit([{ name: "short-used:ip", key: clientIp(request.headers), max: 30, windowSec: 600 }]);
  if (limited) return json({ ok: false, code: "rate-limited" }, 429);

  let reference: PublicKey;
  try {
    const text = await request.text();
    if (text.length > 256) return json({ ok: false, code: "too-large" }, 413);
    const value = (JSON.parse(text) as { reference?: unknown })?.reference;
    if (typeof value !== "string") throw new Error("reference");
    reference = new PublicKey(value);
    if (reference.toBase58() !== value) throw new Error("reference");
  } catch {
    return json({ ok: false, code: "bad-request" }, 400);
  }

  try {
    await ensureDevnet();
    const status = await checkReference(serverConnection(), reference);
    if (status.state !== "paid") return json({ ok: true, marked: false }, 200);
    await markPaid(reference.toBase58(), status.signature);
    return json({ ok: true, marked: true }, 200);
  } catch (e) {
    if (e instanceof NotDevnetError) return json({ ok: false, code: "not-devnet", error: NOT_DEVNET_MESSAGE }, 503);
    console.error("short/used error", e);
    return json({ ok: false, code: "busy" }, 503);
  }
}
