// /c/<reference>: a charge's link, for any payer, with or without a Niara wallet. src/proxy.ts has
// already read the store and the chain: a link that is not payable got its own page and status
// there, and an open charge arrives here with what the server read (CHARGE_LINK_HEADER). The
// browser reads the chain again before it shows the pay buttons (ChargeLinkScreen).
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { ChargeLinkScreen } from "@/components/ChargeLinkScreen";
import { CHARGE_LINK_HEADER, decodeHandoff } from "@/lib/charge-link";

export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ reference: string }> }) {
  const { reference } = await params;
  const handoff = decodeHandoff((await headers()).get(CHARGE_LINK_HEADER));
  // The proxy always sets the header for /c/: without it (or for another reference) nothing is shown.
  if (!handoff || handoff.view.reference !== reference) notFound();
  return <ChargeLinkScreen handoff={handoff} />;
}
