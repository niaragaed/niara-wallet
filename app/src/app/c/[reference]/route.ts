// GET /c/<reference>: a charge's short link. It never expires: it resolves from the charge
// registry and opens the Pay page on that charge. A revoked charge answers "Charge cancelled".
import { NextResponse } from "next/server";
import { getCharge } from "@/lib/server/charge-store";
import { chargeStatus } from "@/lib/charges";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const page = (title: string, pt: string, text: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Niara Wallet</title></head>
<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;line-height:1.5">
<h1 style="font-size:1.25rem">${title}</h1><p lang="pt"><strong>${pt}</strong></p><p>${text}</p><p><a href="/">Niara Wallet</a></p></body></html>`;
const HEADERS = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" };

export async function GET(request: Request, { params }: { params: Promise<{ reference: string }> }) {
  const { reference } = await params;
  const r = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(reference) ? await getCharge(reference) : null;
  if (!r) return new NextResponse(page("This charge does not exist", "Esta cobrança não existe", "Check the link with the person who sent it. / Confira o link com quem enviou."), { status: 404, headers: HEADERS });
  const status = chargeStatus(r);
  if (status === "revoked") return new NextResponse(page("Charge cancelled", "Cobrança cancelada", "The owner cancelled this charge. Do not pay it. / O dono cancelou esta cobrança. Não pague."), { status: 410, headers: HEADERS });
  if (status === "paid" || status === "paid-after-revocation") return new NextResponse(page("Payment already made", "Pagamento já efetuado", "This charge was already paid. / Esta cobrança já foi paga."), { status: 410, headers: HEADERS });
  const res = NextResponse.redirect(new URL(`/pay?charge=${encodeURIComponent(reference)}`, request.url), 302);
  res.headers.set("Cache-Control", "no-store");
  return res;
}
