"use client";

// The payer's side of a charge link /c/<reference> (src/app/c/[reference]/page.tsx). No Niara
// session needed: a payer with Phantom, Solflare or any Solana Pay wallet pays through the
// transaction request (/api/pay -> pay_charge); a Niara payer opens /pay?charge=<reference>.
// The pay buttons appear only after this browser has read the charge on the chain itself and found
// the same payment the server read. Status is polled from the chain (no WebSocket).
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import { PublicKey } from "@solana/web3.js";
import { connection } from "@/lib/chain";
import { chargeState } from "@/lib/charge-chain";
import { browserView, chargeRequest, payOriginFor, samePayment, type ChargeLinkHandoff, type ChargeLinkView, type OpenChargeView } from "@/lib/charge-link";
import { USDT_DECIMALS, USDT_SYMBOL } from "@/lib/config";
import { PAY_ORIGIN } from "@/lib/pay-request";
import { startPolling } from "@/lib/rpc/poll";
import { formatUnits } from "@/lib/units";
import { useI18n, useSession } from "./providers";
import { QrCode } from "./qr";
import { Card, Mono, Notice, buttonClass, short } from "./ui";

type Checked = { kind: "checking" } | { kind: "failed" } | { kind: "view"; view: ChargeLinkView };

export function ChargeLinkScreen({ handoff }: { handoff: ChargeLinkHandoff }) {
  const { t } = useI18n();
  const c = t.chargeLink;
  const { ready, session } = useSession();
  const server = handoff.view;
  const [checked, setChecked] = useState<Checked>({ kind: "checking" });

  // The browser's own read, then polling until the charge closes.
  useEffect(() => {
    let live = true;
    let first = true;
    const wallet = new PublicKey(server.wallet);
    const reference = new PublicKey(server.reference);
    const tick = async () => {
      try {
        const view = await browserView(server, await chargeState(connection(), wallet, reference));
        if (!live) return;
        // An open charge must be exactly the payment the server read (it cannot change on-chain).
        setChecked(view.kind === "open" && !samePayment(view, server) ? { kind: "failed" } : { kind: "view", view });
        first = false;
        if (view.kind !== "open") stop();
      } catch {
        // Fail closed on the first read; later RPC hiccups keep what was read.
        if (live && first) setChecked({ kind: "failed" });
      }
    };
    const stop = startPolling(tick, 3000);
    return () => {
      live = false;
      stop();
    };
  }, [server]);

  const open: OpenChargeView | null = checked.kind === "view" && checked.view.kind === "open" ? checked.view : null;
  const requestUrl = useMemo(() => (open ? chargeRequest(payOriginFor(window.location.origin, PAY_ORIGIN), open) : null), [open]);
  // Label and message: the server's verified ones, replaced by this browser's check once it has read the chain.
  const shown = open ?? server;
  const amount = `${formatUnits(BigInt(server.amount), USDT_DECIMALS)} ${USDT_SYMBOL}`;
  const closed = checked.kind === "view" && checked.view.kind !== "open" ? checked.view.kind : null;
  const niaraFirst = ready && session !== null;

  return (
    <div className="mx-auto max-w-md space-y-4" data-testid="charge-link" data-reference={server.reference}>
      <Card>
        <p className="text-sm text-text-muted">{c.title}</p>
        <p className="mt-1 text-3xl font-semibold" data-testid="charge-link-amount">
          <Mono>{amount}</Mono>
        </p>
        <dl className="mt-4 space-y-2 text-sm">
          <div>
            <dt className="text-text-muted">{c.to}</dt>
            <dd data-testid="charge-link-recipient">
              {handoff.alias ? <span className="font-mono text-lg text-text-primary">{handoff.alias}</span> : null}
              <span className={`block font-mono text-xs ${handoff.alias ? "text-text-muted" : "text-text-primary"}`} title={server.wallet}>
                {short(server.wallet, 6)}
              </span>
            </dd>
          </div>
          {/* The label is usually the payment key itself (Receive uses it): shown once, above. */}
          {shown.label && shown.label !== handoff.alias ? (
            <div>
              <dt className="sr-only">{c.title}</dt>
              <dd className="text-text-primary" data-testid="charge-link-label">{shown.label}</dd>
            </div>
          ) : null}
          {shown.message ? (
            <div>
              <dt className="text-text-muted">{c.note}</dt>
              <dd className="text-text-primary" data-testid="charge-link-message">{shown.message}</dd>
            </div>
          ) : null}
        </dl>
      </Card>

      {closed === "paid" ? (
        <Notice kind="success">
          <span data-testid="charge-link-paid" className="block">
            <strong className="block">{c.paidTitle}</strong>
            {c.paidText}
          </span>
        </Notice>
      ) : closed === "revoked" ? (
        <Notice kind="error">
          <span data-testid="charge-link-revoked" className="block">
            <strong className="block">{c.revokedTitle}</strong>
            {c.revokedText}
          </span>
        </Notice>
      ) : closed ? (
        <Notice kind="error">
          <span data-testid="charge-link-gone">{closed === "not-usdt" ? c.notUsdtText : closed === "old" ? c.oldText : c.missingText}</span>
        </Notice>
      ) : checked.kind === "failed" ? (
        <Notice kind="warning">
          <span data-testid="charge-link-check-failed">{c.checkFailed}</span>
        </Notice>
      ) : !open || !requestUrl ? (
        <p className="flex items-center gap-2 text-sm text-text-secondary" data-testid="charge-link-checking">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          {c.checking}
        </p>
      ) : (
        <Card>
          <p className="mb-4 flex items-center gap-2 text-sm text-text-secondary" data-testid="charge-link-open">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            {c.open}
          </p>
          <div className={`flex gap-3 ${niaraFirst ? "flex-col-reverse" : "flex-col"}`}>
            <a href={requestUrl} className={buttonClass(niaraFirst ? "secondary" : "primary")} data-testid="charge-link-pay-other" data-primary={!niaraFirst}>
              {c.payOther}
            </a>
            <Link href={`/pay?charge=${encodeURIComponent(server.reference)}`} className={buttonClass(niaraFirst ? "primary" : "secondary")} data-testid="charge-link-pay-niara" data-primary={niaraFirst}>
              {c.payNiara}
            </Link>
          </div>
          <div className="mt-6 flex flex-col items-center gap-2 text-center">
            <QrCode value={requestUrl} label={c.scan} ecl={requestUrl.length > 300 ? "L" : "M"} />
            <p className="text-sm text-text-secondary">{c.scan}</p>
            <p className="text-xs text-text-muted" data-testid="charge-link-phone-hint">{c.phoneHint}</p>
          </div>
        </Card>
      )}
      <p className="flex items-start gap-2 text-xs text-text-muted">
        {closed === "paid" ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> : closed ? <XCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> : null}
        {c.once}
      </p>
    </div>
  );
}
