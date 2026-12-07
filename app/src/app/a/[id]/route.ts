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
import { en } from "@/lib/i18n/en";
import { pt } from "@/lib/i18n/pt";
import { htmlLang, type Lang } from "@/lib/lang";
import { requestLang } from "@/lib/server/request-lang";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// The pages are in the language of the `niara_lang` cookie, English when there is none (lib/lang.ts).
function head(lang: Lang): string {
  return `<!doctype html><html lang="${htmlLang(lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Niara Wallet</title></head>
<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;line-height:1.5">`;
}
const copy = (lang: Lang) => (lang === "pt" ? pt : en).shortLink;

function gonePage(lang: Lang): string {
  const c = copy(lang);
  return `${head(lang)}<h1 style="font-size:1.25rem">${esc(c.goneTitle)}</h1>
<p>${esc(c.goneText)}</p>
<p><a href="/">${esc(c.open)}</a></p></body></html>`;
}

function retryPage(lang: Lang): string {
  const c = copy(lang);
  return `${head(lang)}<h1 style="font-size:1.25rem">${esc(c.retryTitle)}</h1><p>${esc(c.retryText)}</p></body></html>`;
}

function paidPage(signature: string, lang: Lang): string {
  const c = copy(lang);
  return `${head(lang)}<h1 style="font-size:1.25rem">${esc(c.paidTitle)}</h1>
<p>${esc(c.paidText)}</p>
<p><a href="${explorerTx(signature)}" rel="noopener noreferrer">${esc(c.explorer)}</a> · <a href="/">Niara Wallet</a></p></body></html>`;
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
  const lang = requestLang(request.headers);
  if (sharedStoreMissing()) return new NextResponse(retryPage(lang), { status: 503, headers: HEADERS });
  const target = SHORT_ID_RE.test(id) ? await getShort(id) : null;
  if (!target) return new NextResponse(gonePage(lang), { status: 404, headers: HEADERS });

  const reference = referenceOf(target);
  const paidSignature = reference ? await getPaid(reference) : null;
  if (paidSignature) return new NextResponse(paidPage(paidSignature, lang), { status: 410, headers: HEADERS });

  const res = NextResponse.redirect(new URL(fullPath(target), request.url), 302);
  res.headers.set("Cache-Control", "no-store");
  res.headers.set("Referrer-Policy", "no-referrer");
  return res;
}
