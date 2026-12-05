// /c/<reference>: a charge's link, for any payer, with or without a Niara wallet. src/proxy.ts has
// already read the store and the chain: a link that is not payable got its own page and status
// there, and an open charge arrives here with what the server read (CHARGE_LINK_HEADER). The
// browser reads the chain again before it shows any way to pay (ChargeLinkScreen). Without
// JavaScript, the server's read is shown as a QR with a "Check payment" link that reloads.
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { ChargeLinkScreen } from "@/components/ChargeLinkScreen";
import { NoScriptPay } from "@/components/charge-link/NoScriptPay";
import { CHARGE_LINK_HEADER, decodeHandoff } from "@/lib/charge-link";
import { requestOrigin, serverChargeQr } from "@/lib/server/charge-qr";
import { requestLang } from "@/lib/server/charge-link";

export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ reference: string }> }) {
  const { reference } = await params;
  const h = await headers();
  const handoff = decodeHandoff(h.get(CHARGE_LINK_HEADER));
  // The proxy always sets the header for /c/: without it (or for another reference) nothing is shown.
  if (!handoff || handoff.view.reference !== reference) notFound();
  const qr = await serverChargeQr(handoff.view, requestOrigin(h.get("host"), h.get("x-forwarded-proto")));
  return (
    <ChargeLinkScreen handoff={handoff}>
      <NoScriptPay qr={qr} lang={requestLang(h)} reference={reference} />
    </ChargeLinkScreen>
  );
}
