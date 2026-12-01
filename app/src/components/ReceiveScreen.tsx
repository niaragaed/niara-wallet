"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { CheckCircle2, Loader2 } from "lucide-react";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { SOL_DECIMALS, USDT_DECIMALS, USDT_MINT, USDT_SYMBOL } from "@/lib/config";
import { aliasesOf, connection, usdtMeta } from "@/lib/chain";
import { encodeSolanaPayUrl } from "@/lib/solana-pay";
import { encodeTransactionRequest } from "@/lib/pay-request";
import { startPolling } from "@/lib/rpc/poll";
import { formatUnits, toBaseUnits } from "@/lib/units";
import type { Session } from "@/lib/session";
import { verifyPayment } from "@/lib/payment-proof";
import { hasChargeSession, registerCharge } from "@/lib/charges-client";
import { errorText } from "@/lib/error-text";
import { useI18n } from "./providers";
import { QrCode } from "./qr";
import { Button, Card, CopyButton, Field, Input, Mono, Notice, PageTitle, TxLink } from "./ui";
import { ReceiveTabs } from "./ReceiveTabs";

type Asset = "USDT" | "SOL";

interface Charge {
  /** Solana Pay transfer request (any wallet that builds Token-2022 transfers). */
  url: string;
  /** Transaction request built by /api/pay (USDT only): the default QR. */
  requestUrl: string | null;
  reference: PublicKey;
  asset: Asset;
  amount: bigint;
  display: string;
}

/**
 * The shared paid rule (lib/payment-proof.ts): a successful transaction with the reference that
 * credits exactly the amount to this wallet. `ok: false` is "reference used, payment not valid".
 */
async function findPayment(c: Charge, wallet: PublicKey): Promise<{ signature: string; ok: boolean } | null> {
  const asset = c.asset === "SOL" ? ({ kind: "sol" } as const) : { kind: "token" as const, mint: USDT_MINT, tokenProgram: (await usdtMeta()).tokenProgram };
  const v = await verifyPayment(connection(), { reference: c.reference, recipient: wallet, asset, amount: c.amount });
  if (v.state === "paid") return { signature: v.signature, ok: true };
  if (v.state === "invalid") return { signature: v.invalid[0]!, ok: false };
  return null;
}

export function ReceiveScreen({ session }: { session: Session }) {
  const { t } = useI18n();
  const [alias, setAlias] = useState<string | null>(null);
  const [showAlias, setShowAlias] = useState(true);
  const [asset, setAsset] = useState<Asset>("USDT");
  const [amount, setAmount] = useState("");
  const [message, setMessage] = useState("");
  const [charge, setCharge] = useState<Charge | null>(null);
  const [chargeTab, setChargeTab] = useState<"request" | "transfer">("request");
  const [paid, setPaid] = useState<{ signature: string; ok: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  /** A valid charges session on this device: creating a charge needs no passkey prompt. */
  const [sessionOpen, setSessionOpen] = useState<boolean | null>(null);

  useEffect(() => {
    let live = true;
    hasChargeSession(session).then(
      (v) => live && setSessionOpen(v),
      () => live && setSessionOpen(false),
    );
    return () => {
      live = false;
    };
  }, [session, charge]);

  useEffect(() => {
    aliasesOf(session.wallet)
      .then((a) => setAlias(a[0]?.handle ?? null))
      .catch(() => setAlias(null));
  }, [session.wallet]);

  const staticUrl = useMemo(
    () => encodeSolanaPayUrl({ recipient: session.wallet, label: showAlias && alias ? alias : undefined }),
    [session.wallet, alias, showAlias],
  );

  useEffect(() => {
    if (!charge || paid?.ok) return;
    let live = true;
    const poll = async () => {
      try {
        const found = await findPayment(charge, session.wallet);
        if (live && found) setPaid(found);
      } catch {
        // RPC hiccup: keep polling
      }
    };
    const stop = startPolling(poll, 3000);
    return () => {
      live = false;
      stop();
    };
  }, [charge, paid?.ok, session.wallet]);

  async function createCharge() {
    setError(null);
    setPaid(null);
    const decimals = asset === "USDT" ? USDT_DECIMALS : SOL_DECIMALS;
    let units: bigint;
    try {
      units = toBaseUnits(amount.replace(",", "."), decimals);
      if (units <= 0n) throw new Error();
    } catch {
      setError(t.receive.amountRequired);
      return;
    }
    const reference = Keypair.generate().publicKey;
    const display = `${formatUnits(units, decimals)} ${asset === "USDT" ? USDT_SYMBOL : "SOL"}`;
    const url = encodeSolanaPayUrl({
      recipient: session.wallet,
      amount: formatUnits(units, decimals).replace(/,/g, ""),
      splToken: asset === "USDT" ? USDT_MINT : undefined,
      reference,
      label: alias ?? "Niara Wallet",
      message: message.trim() || undefined,
    });
    const requestUrl =
      asset === "USDT"
        ? encodeTransactionRequest(window.location.origin, {
            recipient: session.wallet,
            amount: units,
            reference,
            label: alias ?? "Niara Wallet",
            message: message.trim() || undefined,
          })
        : null;
    // The charge goes into the owner's list (no expiry), approved with one passkey of this wallet.
    setCreating(true);
    try {
      await registerCharge(session, {
        reference: reference.toBase58(),
        amount: units.toString(),
        mint: asset === "USDT" ? USDT_MINT.toBase58() : null,
        decimals,
        label: alias ?? "Niara Wallet",
        message: message.trim(),
      });
    } catch (e) {
      setError(errorText(e, t));
      return;
    } finally {
      setCreating(false);
    }
    setChargeTab("request");
    setCharge({ url, requestUrl, reference, asset, amount: units, display });
  }

  return (
    <div className="space-y-6">
      <ReceiveTabs />
      <PageTitle>{t.receive.title}</PageTitle>
      <p className="text-sm">
        <Link href="/charges" className="text-accent-cyan hover:underline" data-testid="receive-my-charges">
          {t.charges.myCharges}
        </Link>
      </p>
      <div className="grid gap-6 md:grid-cols-2">
        <Card title={t.receive.staticTitle}>
          <p className="mb-4 text-sm text-text-secondary">{t.receive.staticText}</p>
          <div className="flex flex-col items-center gap-3">
            <QrCode value={staticUrl} label={t.receive.staticTitle} />
            {alias ? <p className="font-mono text-lg text-text-primary">{alias}</p> : null}
            <p className="break-all text-center font-mono text-xs text-text-secondary">{session.wallet.toBase58()}</p>
            <CopyButton value={session.wallet.toBase58()} />
            <p className="text-center text-xs text-text-muted" data-testid="static-phantom-note">
              {t.receive.phantomNote}
            </p>
            {alias ? (
              <label className="flex items-center gap-2 text-sm text-text-secondary">
                <input type="checkbox" checked={showAlias} onChange={(e) => setShowAlias(e.target.checked)} />
                {t.receive.showAlias}
              </label>
            ) : null}
          </div>
        </Card>

        <Card title={t.receive.chargeTitle}>
          {!charge ? (
            <div className="space-y-4">
              <p className="text-sm text-text-secondary">{t.receive.chargeText}</p>
              <div className="grid grid-cols-[1fr_auto] gap-2">
                <Field label={t.common.amount}>
                  <Input
                    inputMode="decimal"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    placeholder={t.receive.amountPlaceholder}
                    data-testid="charge-amount"
                  />
                </Field>
                <Field label={t.common.token}>
                  <select
                    value={asset}
                    onChange={(e) => setAsset(e.target.value as Asset)}
                    className="rounded-md border border-border bg-bg-base px-3 py-2.5 text-text-primary"
                    data-testid="charge-asset"
                  >
                    <option value="USDT">USDT</option>
                    <option value="SOL">SOL</option>
                  </select>
                </Field>
              </div>
              <Field label={`${t.common.message} (${t.common.optional})`}>
                <Input value={message} onChange={(e) => setMessage(e.target.value)} placeholder={t.receive.messagePlaceholder} maxLength={80} data-testid="charge-message" />
              </Field>
              {error ? <Notice kind="error">{error}</Notice> : null}
              <p className="text-xs text-text-muted" data-testid="charge-privacy-hint">{t.receive.privacyHint}</p>
              {sessionOpen !== null ? (
                <p className="text-xs text-text-muted" data-testid={sessionOpen ? "charge-session-open" : "charge-session-needed"}>
                  {sessionOpen ? t.receive.sessionOpen : t.receive.sessionNeeded}
                </p>
              ) : null}
              <Button onClick={createCharge} busy={creating} data-testid="charge-create">
                {t.receive.createCharge}
              </Button>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-3">
              <p className="text-2xl font-semibold">
                <Mono>{charge.display}</Mono>
              </p>
              {message ? <p className="text-sm text-text-secondary">{message}</p> : null}
              {charge.requestUrl && !paid ? (
                <div role="tablist" className="grid w-full grid-cols-2 gap-1 rounded-md bg-bg-base p-1 text-sm">
                  {(["request", "transfer"] as const).map((k) => (
                    <button
                      key={k}
                      role="tab"
                      type="button"
                      aria-selected={chargeTab === k}
                      onClick={() => setChargeTab(k)}
                      className={`rounded-sm px-2 py-2 ${chargeTab === k ? "bg-bg-elevated text-text-primary" : "text-text-muted hover:text-text-primary"}`}
                      data-testid={`charge-tab-${k}`}
                    >
                      {k === "request" ? t.receive.tabRequest : t.receive.tabTransfer}
                    </button>
                  ))}
                </div>
              ) : null}
              {paid ? null : (() => {
                const shown = charge.requestUrl && chargeTab === "request" ? charge.requestUrl : charge.url;
                return (
                  <>
                    <QrCode value={shown} label={t.receive.chargeTitle} ecl={shown.length > 300 ? "L" : "M"} />
                    <p className="text-center text-xs text-text-muted">
                      {charge.requestUrl && chargeTab === "request" ? t.receive.requestHelp : t.receive.transferHelp}
                    </p>
                    <CopyButton value={shown} label={t.receive.copyLink} />
                  </>
                );
              })()}
              {!paid ? (
                <div className="w-full text-center text-xs text-text-muted">
                  {t.receive.shortLink}: <Mono className="text-xs" data-testid="charge-short-link">{`${window.location.origin}/c/${charge.reference.toBase58()}`}</Mono>{" "}
                  <CopyButton value={`${window.location.origin}/c/${charge.reference.toBase58()}`} label={t.common.copy} />
                </div>
              ) : null}
              <input type="hidden" value={charge.requestUrl ?? charge.url} data-testid="charge-url" readOnly />
              <input type="hidden" value={charge.url} data-testid="charge-transfer-url" readOnly />
              {paid?.ok ? (
                <Notice kind="success">
                  <span className="flex flex-wrap items-center gap-2" data-testid="charge-paid">
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    <strong>{t.receive.paid}</strong> {t.receive.paidText(charge.display)} {t.common.alreadyPaid}. <TxLink signature={paid.signature} />
                  </span>
                </Notice>
              ) : paid ? (
                <Notice kind="warning">
                  <span data-testid="charge-reference-misused">{t.common.referenceMisused}</span> <TxLink signature={paid.signature} />
                </Notice>
              ) : (
                <p className="flex items-center gap-2 text-sm text-text-secondary" data-testid="charge-waiting">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  {t.receive.waiting}
                </p>
              )}
              <p className="text-xs text-text-muted">
                {t.common.reference}: <Mono className="text-xs">{charge.reference.toBase58()}</Mono>
              </p>
              <Button
                variant="secondary"
                onClick={() => {
                  setCharge(null);
                  setPaid(null);
                }}
              >
                {t.receive.newCharge}
              </Button>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
