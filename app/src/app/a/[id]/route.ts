// GET /a/<id>: opens the full link a short link stands for (see lib/short-link.ts).
// If the approval's reference was already paid (a marker written after an on-chain check, see
// /api/short/used), it answers "already paid" without an RPC call. The approval page checks the
// chain itself, so a missing marker never lets a second payment through.
import { NextResponse } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { getPaid, getShort } from "@/lib/server/short-store";
import { sharedStoreMissing } from "@/lib/server/rate-limit";
import { SHORT_ID_RE, fullPath, type ShortTarget } from "@/lib/short-link";
import { ApprovalError, decodeProposal } from "@/lib/approval";
import { explorerTx } from "@/lib/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PAGE_HEAD = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Niara Wallet</title></head>
<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;line-height:1.5">`;

const GONE = `${PAGE_HEAD}<h1 style="font-size:1.25rem">This link has expired or does not exist</h1>
<p>Short links last at most 30 minutes. Ask for a new link, or use the full link that came with it.</p>
<p><a href="/">Open Niara Wallet</a></p></body></html>`;

function paidPage(signature: string): string {
  return `${PAGE_HEAD}<h1 style="font-size:1.25rem">Payment already made</h1>
<p lang="pt"><strong>Pagamento já efetuado</strong></p>
<p>This request was already approved and paid. / Este pedido já foi aprovado e pago.</p>
<p><a href="${explorerTx(signature)}" rel="noopener noreferrer">Solana Explorer</a> · <a href="/">Niara Wallet</a></p></body></html>`;
}

const HEADERS = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" };

/** The reference of an approval request, or null (no reference, a multi-device link, or a request the page will refuse itself). */
function referenceOf(t: ShortTarget): string | null {
  if (t.kind !== "approve") return null;
  try {
    const a = decodeProposal(t.fragment, Math.floor(Date.now() / 1000)).action;
    const ref = "reference" in a ? a.reference : null;
    return ref instanceof PublicKey ? ref.toBase58() : null;
  } catch (e) {
    if (e instanceof ApprovalError) return null;
    throw e;
  }
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (sharedStoreMissing()) return new NextResponse(`${PAGE_HEAD}<h1 style="font-size:1.25rem">Try again in a moment</h1><p>This server cannot read short links right now. Use the full link that came with it.</p></body></html>`, { status: 503, headers: HEADERS });
  const target = SHORT_ID_RE.test(id) ? await getShort(id) : null;
  if (!target) return new NextResponse(GONE, { status: 404, headers: HEADERS });

  const reference = referenceOf(target);
  const paidSignature = reference ? await getPaid(reference) : null;
  if (paidSignature) return new NextResponse(paidPage(paidSignature), { status: 410, headers: HEADERS });

  const res = NextResponse.redirect(new URL(fullPath(target), request.url), 302);
  res.headers.set("Cache-Control", "no-store");
  res.headers.set("Referrer-Policy", "no-referrer");
  return res;
}
