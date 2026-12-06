"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { CheckCircle2, Loader2 } from "lucide-react";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { ChargeAmountError, chargeCurrencies, chargeLimit, chargeUnits, defaultCurrency, formatMoney, type Currency } from "@/lib/currencies";
import { aliasesOf, connection, fetchMint } from "@/lib/chain";
import { encodeSolanaPayUrl } from "@/lib/solana-pay";
import { PAY_ORIGIN, encodeTransactionRequest } from "@/lib/pay-request";
import { payOriginFor } from "@/lib/charge-link";
import { startPolling } from "@/lib/rpc/poll";
import type { Session } from "@/lib/session";
import { chargeState } from "@/lib/charge-chain";
import { createCharge, hasChargeSession } from "@/lib/charges-client";
import { errorText } from "@/lib/error-text";
import { useI18n } from "./providers";
import { QrCode } from "./qr";
import { Button, Card, CopyButton, Field, Input, Mono, Notice, PageTitle, TxLink } from "./ui";
import { ReceiveTabs } from "./ReceiveTabs";
import { ShareLink } from "./share";

/** A charge just created on-chain, in an allowlisted currency. */
interface Charge {
  /** Transaction request built by /api/pay: pay_charge, the only way to pay a charge. */
  requestUrl: string;
  reference: PublicKey;
  amount: bigint;
  display: string;
  code: string;
}

/**
 * The charge's currency: one of the cluster's allowlist (lib/currencies.ts), nothing else. USDT and
 * USDC first; EURC, EURCV and BRS under "Other currencies".
 */
function CurrencyPicker({ value, onChange, disabled }: { value: Currency; onChange: (c: Currency) => void; disabled: boolean }) {
  const { t } = useI18n();
  const all = chargeCurrencies();
  const primary = all.filter((c) => c.primary);
  const others = all.filter((c) => !c.primary);
  const [open, setOpen] = useState(!value.primary);
  const option = (c: Currency) => {
    const on = c.code === value.code;
    return (
      <button
        key={c.code}
        type="button"
        aria-pressed={on}
        disabled={disabled}
        onClick={() => onChange(c)}
        className={`rounded-md border px-3 py-1.5 font-mono text-sm ${on ? "border-accent-blue bg-accent-blue/10 text-text-primary" : "border-border text-text-secondary hover:text-text-primary"}`}
        data-testid={`charge-currency-${c.code}`}
      >
        {c.code}
      </button>
    );
  };
  return (
    <fieldset className="space-y-1.5" data-testid="charge-currency">
      <legend className="mb-1.5 text-sm text-text-secondary">{t.receive.currency}</legend>
      <div className="flex flex-wrap items-center gap-2">
        {primary.map(option)}
        {others.length > 0 ? (
          <button
            type="button"
            aria-expanded={open}
            aria-controls="charge-currency-others"
            disabled={disabled}
            onClick={() => setOpen(!open)}
            className="px-1 text-sm text-accent-cyan hover:underline"
            data-testid="charge-currency-more"
          >
            {t.receive.otherCurrencies}
          </button>
        ) : null}
      </div>
      {open && others.length > 0 ? (
        <div id="charge-currency-others" role="group" aria-label={t.receive.otherCurrencies} className="flex flex-wrap gap-2">
          {others.map(option)}
        </div>
      ) : null}
      <p className="text-xs text-text-muted" data-testid="charge-currency-hint">
        {t.receive.currencyHint(t.home.tokenName(value.name), value.code)}
      </p>
    </fieldset>
  );
}

type Outcome = { state: "paid" | "revoked"; signature: string } | null;

export function ReceiveScreen({ session }: { session: Session }) {
  const { t, lang } = useI18n();
  const [currency, setCurrency] = useState<Currency>(defaultCurrency);
  const [alias, setAlias] = useState<string | null>(null);
  const [showAlias, setShowAlias] = useState(true);
  const [amount, setAmount] = useState("");
  const [message, setMessage] = useState("");
  const [charge, setCharge] = useState<Charge | null>(null);
  const [outcome, setOutcome] = useState<Outcome>(null);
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

  // "Receive any amount": the address only. A transfer to it is a deposit, never a charge payment.
  const staticUrl = useMemo(
    () => encodeSolanaPayUrl({ recipient: session.wallet, label: showAlias && alias ? alias : undefined }),
    [session.wallet, alias, showAlias],
  );

  // The charge's state from the chain: the account exists = open; closed = paid or revoked.
  useEffect(() => {
    if (!charge || outcome) return;
    let live = true;
    const poll = async () => {
      try {
        const s = await chargeState(connection(), session.wallet, charge.reference);
        if (live && (s.state === "paid" || s.state === "revoked")) setOutcome({ state: s.state, signature: s.signature });
      } catch {
        // RPC hiccup: keep polling
      }
    };
    const stop = startPolling(poll, 3000);
    return () => {
      live = false;
      stop();
    };
  }, [charge, outcome, session.wallet]);

  async function create() {
    setError(null);
    setOutcome(null);
    // Decimals come from the mint account (cached after the first read).
    let decimals: number;
    try {
      decimals = (await fetchMint(currency.mint)).decimals;
    } catch (e) {
      setError(errorText(e, t));
      return;
    }
    let units: bigint;
    try {
      // Typed in the reader's format: "12,5" (pt) or "12.5" (en); thousands separators are not accepted.
      units = chargeUnits(amount.trim().replace(",", "."), currency, decimals);
    } catch (e) {
      setError(e instanceof ChargeAmountError && e.code === "over-limit" ? t.receive.overLimit(formatMoney(chargeLimit(currency.fiat) * 10n ** BigInt(decimals), decimals, currency, lang)) : t.receive.amountRequired);
      return;
    }
    const reference = Keypair.generate().publicKey;
    const label = alias ?? "Niara Wallet";
    const note = message.trim();
    const display = formatMoney(units, decimals, currency, lang);
    // The same request as the charge link's page (/c/<reference>): PAY_ORIGIN, or this app on localhost.
    const requestUrl = encodeTransactionRequest(payOriginFor(window.location.origin, PAY_ORIGIN), {
      recipient: session.wallet,
      currency,
      decimals,
      amount: units,
      reference,
      label,
      message: note || undefined,
    });
    // Created on-chain with this device's charges session key (one passkey tap first if there is none).
    setCreating(true);
    try {
      await createCharge(session, { reference, currency, decimals, amount: units, label, message: note });
    } catch (e) {
      setError(errorText(e, t));
      return;
    } finally {
      setCreating(false);
    }
    setCharge({ requestUrl, reference, amount: units, display, code: currency.code });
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
              <CurrencyPicker
                value={currency}
                onChange={(c) => {
                  setCurrency(c);
                  setError(null);
                }}
                disabled={creating}
              />
              <Field label={`${t.common.amount} (${currency.code})`}>
                <Input
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder={t.receive.amountPlaceholder}
                  data-testid="charge-amount"
                />
              </Field>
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
              <Button onClick={create} busy={creating} data-testid="charge-create">
                {t.receive.createCharge}
              </Button>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-3">
              <p className="text-2xl font-semibold">
                <Mono>{charge.display}</Mono>
              </p>
              {message ? <p className="text-sm text-text-secondary">{message}</p> : null}
              {outcome ? null : (
                <>
                  <QrCode value={charge.requestUrl} label={t.receive.chargeTitle} ecl={charge.requestUrl.length > 300 ? "L" : "M"} />
                  <p className="text-center text-xs text-text-muted">{t.receive.requestHelp}</p>
                  {/* The primary share: the charge link, which any payer can open (Niara or any Solana Pay wallet). */}
                  <div className="w-full space-y-2 rounded-md border border-accent-blue/40 bg-accent-blue/5 p-3">
                    <p className="text-sm font-medium text-text-primary">{t.receive.shortLink}</p>
                    <ShareLink url={`${window.location.origin}/c/${charge.reference.toBase58()}`} message={t.receive.shareText(charge.code)} qr={false} testId="charge-short-link" />
                    <p className="mt-2 text-xs text-text-muted" data-testid="charge-who-can-pay">{t.receive.whoCanPay}</p>
                  </div>
                  {/* Secondary: the raw solana: request, for QR readers and apps that open it; never a Send-field value. */}
                  <div className="w-full text-center" data-testid="charge-request-copy">
                    <CopyButton value={charge.requestUrl} label={t.receive.copyLink} />
                    <p className="text-xs text-text-muted" data-testid="charge-request-hint">{t.receive.requestHint}</p>
                  </div>
                </>
              )}
              <input type="hidden" value={charge.requestUrl} data-testid="charge-url" readOnly />
              {outcome?.state === "paid" ? (
                <Notice kind="success">
                  <span className="flex flex-wrap items-center gap-2" data-testid="charge-paid">
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    <strong>{t.receive.paid}</strong> {t.receive.paidText(charge.display)} {t.common.alreadyPaid}. <TxLink signature={outcome.signature} />
                  </span>
                </Notice>
              ) : outcome?.state === "revoked" ? (
                <Notice kind="info">
                  <span data-testid="charge-revoked">{t.receive.revokedText}</span> <TxLink signature={outcome.signature} />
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
                  setOutcome(null);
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
