// GET /c/<reference>: a charge's short link. It never expires: it resolves from the charge
// registry and opens the Pay page on that charge (which checks the record again in the browser).
// The record is checked here against the wallet's on-chain keys (lib/charge-verify.ts): a record
// whose creation does not verify is refused, a record with no proof at all must be created again,
// and a revocation whose proof does not verify is ignored. A cached Paid state is honoured only
// when the transaction it names proves it (verifyCachedFinal): a forged one cannot turn payers away.
import { NextResponse } from "next/server";
import { getCharge } from "@/lib/server/charge-store";
import { CHARGE_UNSIGNED, chargeStatus } from "@/lib/charges";
import { PublicKey } from "@solana/web3.js";
import { checkRecord, recordBlock, verifiedStatus, verifyCachedFinal } from "@/lib/charge-verify";
import { tokenProgramOf } from "@/lib/server/payment";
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
  if (!r) return new NextResponse(page("This charge does not exist", "Esta cobrança não existe", "Check the link with the person who sent it. / Confira o link com quem enviou."), { status: 404, headers: HEADERS });
  let check;
  let finalOk = false;
  try {
    check = await checkRecord(serverConnection(), r);
    if (r.final) {
      const tokenProgram = r.mint === null ? null : await tokenProgramOf(serverConnection(), new PublicKey(r.mint));
      finalOk = (await verifyCachedFinal(serverConnection(), r, tokenProgram)) === "verified";
    }
  } catch {
    return new NextResponse(page("Try again in a moment", "Tente de novo em instantes", "Could not check this charge right now. / Não foi possível verificar esta cobrança agora."), { status: 503, headers: HEADERS });
  }
  if (recordBlock(check) === "unsigned") {
    return new NextResponse(
      page(CHARGE_UNSIGNED.en, CHARGE_UNSIGNED.pt, "It was created before charge records were signed, so it cannot be checked. Do not pay it; ask the person who sent it for a new charge. / Ela foi criada antes de os registros de cobrança serem assinados e não pode ser verificada. Não pague; peça uma nova cobrança a quem enviou."),
      { status: 409, headers: HEADERS },
    );
  }
  if (recordBlock(check) === "invalid") {
    return new NextResponse(
      page("Charge record could not be verified", "Registro da cobrança não pôde ser verificado", "Do not pay it. Ask the person who sent it for a new charge. / Não pague. Peça uma nova cobrança a quem enviou."),
      { status: 409, headers: HEADERS },
    );
  }
  const status = verifiedStatus(chargeStatus(finalOk ? r : { ...r, final: null }), check);
  if (status === "revoked") return new NextResponse(page("Charge cancelled", "Cobrança cancelada", "The owner cancelled this charge. Do not pay it. / O dono cancelou esta cobrança. Não pague."), { status: 410, headers: HEADERS });
  if (status === "paid" || status === "paid-after-revocation") return new NextResponse(page("Payment already made", "Pagamento já efetuado", "This charge was already paid. / Esta cobrança já foi paga."), { status: 410, headers: HEADERS });
  const res = NextResponse.redirect(new URL(`/pay?charge=${encodeURIComponent(reference)}`, request.url), 302);
  res.headers.set("Cache-Control", "no-store");
  return res;
}
