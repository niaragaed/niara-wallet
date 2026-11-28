// GET /a/<id>: opens the full link a short link stands for (see lib/short-link.ts).
import { NextResponse } from "next/server";
import { getShort } from "@/lib/server/short-store";
import { SHORT_ID_RE, fullPath } from "@/lib/short-link";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const GONE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Link expired</title></head>
<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;line-height:1.5">
<h1 style="font-size:1.25rem">This link has expired or does not exist</h1>
<p>Short links last at most 30 minutes. Ask for a new link, or use the full link that came with it.</p>
<p><a href="/">Open Niara Wallet</a></p></body></html>`;

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const target = SHORT_ID_RE.test(id) ? await getShort(id) : null;
  if (!target) {
    return new NextResponse(GONE, { status: 404, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  }
  const res = NextResponse.redirect(new URL(fullPath(target), request.url), 302);
  res.headers.set("Cache-Control", "no-store");
  res.headers.set("Referrer-Policy", "no-referrer");
  return res;
}
