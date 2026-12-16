// GET /api/program: what the deployed niara_wallet program can do (the hash of its ProgramData against
// the binaries the app knows, else the instructions found in it). Read once per server instance; public
// chain data. A flow that needs an instruction the program lacks says so before it asks for a signature.
import { NextResponse } from "next/server";
import { ensureDevnet } from "@/lib/server/env";
import { serverProgramInfo } from "@/lib/server/program";
import { NOT_DEVNET_MESSAGE, NotDevnetError } from "@/lib/server/cluster";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await ensureDevnet();
    const info = await serverProgramInfo();
    return NextResponse.json(info, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof NotDevnetError) return NextResponse.json({ error: NOT_DEVNET_MESSAGE }, { status: 503, headers: { "Cache-Control": "no-store" } });
    return NextResponse.json({ error: "The program could not be read" }, { status: 502, headers: { "Cache-Control": "no-store" } });
  }
}
