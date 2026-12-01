// GET /c/<reference>: a charge's short link. It never expires: it resolves the wallet from the
// charge list and the state from the chain (lib/charge-chain.ts), and opens the Pay page on an open
// charge (which reads the chain again in the browser). A paid or cancelled charge gets a page that
// says so; a charge from before charges moved on-chain must be created again and is never payable.
import { NextResponse } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { getCharge } from "@/lib/server/charge-store";
import { CHARGE_OLD, isOldCharge } from "@/lib/charges";
import { chargeState } from "@/lib/charge-chain";
import { serverConnection } from "@/lib/server/env";
import { sharedStoreMissing } from "@/lib/server/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const page = (title: string, pt: string, text: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Niara Wallet</title></head>
<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;line-height:1.5">
<h1 style="font-size:1.25rem">${title}</h1><p lang="pt"><strong>${pt}</strong></p><p>${text}</p><p><a href="/">Niara Wallet</a></p></body></html>`;
const HEADERS = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" };

export async function GET(request: Request, { params }: { params: Promise<{ reference: string }> }) {
  const { reference } = await params;
  if (sharedStoreMissing()) return new NextResponse(page("Try again in a moment", "Tente de novo em instantes", "This server cannot read charges right now. / Este servidor não consegue ler cobranças agora."), { status: 503, headers: HEADERS });
  const r = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(reference) ? await getCharge(reference) : null;
  const missing = () => new NextResponse(page("This charge does not exist", "Esta cobrança não existe", "Check the link with the person who sent it. / Confira o link com quem enviou."), { status: 404, headers: HEADERS });
  if (!r) return missing();
  if (isOldCharge(r)) {
    return new NextResponse(
      page(CHARGE_OLD.en, CHARGE_OLD.pt, "It was created before charges moved on-chain and cannot be paid. Ask the person who sent it for a new charge. / Ela foi criada antes de as cobranças irem para a blockchain e não pode ser paga. Peça uma nova cobrança a quem enviou."),
      { status: 409, headers: HEADERS },
    );
  }
  let state;
  try {
    state = await chargeState(serverConnection(), new PublicKey(r.wallet), new PublicKey(reference));
  } catch {
    return new NextResponse(page("Try again in a moment", "Tente de novo em instantes", "Could not check this charge right now. / Não foi possível verificar esta cobrança agora."), { status: 503, headers: HEADERS });
  }
  if (state.state === "revoked") return new NextResponse(page("Charge cancelled", "Cobrança cancelada", "The owner cancelled this charge. Do not pay it. / O dono cancelou esta cobrança. Não pague."), { status: 410, headers: HEADERS });
  if (state.state === "paid") return new NextResponse(page("Payment already made", "Pagamento já efetuado", "This charge was already paid. / Esta cobrança já foi paga."), { status: 410, headers: HEADERS });
  if (state.state === "none") return missing();
  const res = NextResponse.redirect(new URL(`/pay?charge=${encodeURIComponent(reference)}`, request.url), 302);
  res.headers.set("Cache-Control", "no-store");
  return res;
}
