"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, Bot, Droplets, RefreshCw, Sparkles } from "lucide-react";
import { SOL_DECIMALS, explorerAddress } from "@/lib/config";
import { chargeCurrencies, defaultCurrency, formatAsset, formatMoney, type CurrencyCode } from "@/lib/currencies";
import { aliasesOf, fetchBalances, invalidateChainCache, requestFaucet, type Balances } from "@/lib/chain";
import { fetchActivity, type ActivityItem } from "@/lib/activity";
import { errorText, isRpcBusy } from "@/lib/error-text";
import { backoffDelay } from "@/lib/rpc/backoff";
import { pollDelay } from "@/lib/rpc/poll";
import { aliasWarning } from "@/lib/alias-warning";
import { formatUnits } from "@/lib/units";
import type { AliasAccount } from "@/lib/accounts";
import type { PublicKey } from "@solana/web3.js";
import type { Session } from "@/lib/session";
import { useI18n } from "./providers";
import { SetupBanner } from "./policy";
import { AllowanceRenewalBanner } from "./TradingAllowanceScreen";
import { Button, Card, CopyButton, Mono, Notice, TxLink, short } from "./ui";

/** Decimals by mint, read from the mint accounts (the Home balances read every allowlisted one). */
type Decimals = ReadonlyMap<string, number>;

/**
 * SOL; an allowlisted currency with its symbol (US$, €, R$) and the mint's decimals; any other token
 * in base units with its short address (never named as a currency).
 */
function amountText(mint: PublicKey | null, amount: bigint, decimals: Decimals, lang: "en" | "pt"): string {
  if (mint === null) return formatAsset(amount, SOL_DECIMALS, null, lang);
  const d = decimals.get(mint.toBase58());
  return d !== undefined ? formatAsset(amount, d, mint, lang) : `${amount} ${short(mint.toBase58())}`;
}

function ActivityRow({ item, decimals }: { item: ActivityItem; decimals: Decimals }) {
  const { t, lang } = useI18n();
  const when = item.time ? new Date(item.time * 1000).toLocaleString(lang === "pt" ? "pt-BR" : "en-US") : "";
  let icon = <Sparkles className="h-4 w-4 text-accent-violet" aria-hidden="true" />;
  let title: string;
  let detail: string | null = null;
  let amount: string | null = null;
  switch (item.type) {
    case "sent":
      icon = <ArrowUpRight className="h-4 w-4 text-negative" aria-hidden="true" />;
      title = t.activity.sent;
      detail = `${t.activity.to} ${short(item.counterparty.toBase58())}`;
      amount = `−${amountText(item.mint, item.amount, decimals, lang)}`;
      break;
    case "received":
      icon = <ArrowDownLeft className="h-4 w-4 text-positive" aria-hidden="true" />;
      title = t.activity.received;
      detail = item.counterparty ? `${t.activity.from} ${short(item.counterparty.toBase58())}` : null;
      amount = `+${amountText(item.mint, item.amount, decimals, lang)}`;
      break;
    case "agent":
      icon = <Bot className="h-4 w-4 text-accent-cyan" aria-hidden="true" />;
      title = t.activity.agentPaid;
      detail = `${t.activity.to} ${short(item.counterparty.toBase58())} · ${t.activity.by} ${short(item.agent.toBase58())}`;
      amount = `−${amountText(item.mint, item.amount, decimals, lang)}`;
      break;
    case "action":
      title = t.activity.actions[item.kind];
      break;
    case "created":
      title = t.activity.created;
      break;
  }
  return (
    <li className="flex items-center gap-3 border-b border-border/60 py-3 last:border-0" data-testid="activity-item" data-type={item.type}>
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-bg-elevated">{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="text-sm text-text-primary">{title}</p>
        <p className="truncate text-xs text-text-muted">
          {[detail, when].filter(Boolean).join(" · ")}{" "}
          <a href={`https://explorer.solana.com/tx/${item.signature}?cluster=devnet`} target="_blank" rel="noopener noreferrer" className="text-accent-cyan hover:underline">
            {short(item.signature, 6)}
          </a>
        </p>
      </div>
      {amount ? <Mono className="shrink-0 text-sm">{amount}</Mono> : null}
    </li>
  );
}

export function HomeScreen({ session }: { session: Session }) {
  const { t, lang } = useI18n();
  const [balances, setBalances] = useState<Balances | null>(null);
  const [aliases, setAliases] = useState<AliasAccount[] | null>(null);
  const [activity, setActivity] = useState<ActivityItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [faucetBusy, setFaucetBusy] = useState(false);
  const [faucetCode, setFaucetCode] = useState<CurrencyCode>(defaultCurrency().code);
  const [faucetMsg, setFaucetMsg] = useState<{ kind: "success" | "error"; text: string; sig?: string } | null>(null);

  const fetchHome = useCallback(async () => {
    const b = await fetchBalances(session.wallet);
    const [a, act] = await Promise.all([aliasesOf(session.wallet).catch(() => []), fetchActivity(session.wallet, b.tokens.map((x) => x.account))]);
    return { b, a, act };
  }, [session.wallet]);

  // The last known values stay on screen while the RPC is busy; the load is retried
  // with backoff and jitter (slower in a hidden tab) until it works or the page closes.
  const [busy, setBusy] = useState(false);
  const attempt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const alive = useRef(true);
  const loadRef = useRef<() => Promise<void>>(async () => {});

  const load = useCallback(async () => {
    clearTimeout(timer.current);
    try {
      const d = await fetchHome();
      if (!alive.current) return;
      attempt.current = 0;
      setBusy(false);
      setError(null);
      setBalances(d.b);
      setAliases(d.a);
      setActivity(d.act);
    } catch (e) {
      if (!alive.current) return;
      if (isRpcBusy(e)) {
        setError(null);
        setBusy(true);
        const wait = Math.max(2_000, backoffDelay(attempt.current++, { baseMs: 4_000, capMs: 30_000 }));
        timer.current = setTimeout(() => void loadRef.current(), pollDelay(wait, document.hidden));
      } else {
        setBusy(false);
        setError(errorText(e, t));
      }
    }
  }, [fetchHome, t]);

  useEffect(() => {
    loadRef.current = load;
    alive.current = true;
    timer.current = setTimeout(() => void load(), 0);
    return () => {
      alive.current = false;
      clearTimeout(timer.current);
    };
  }, [load]);

  function refresh() {
    invalidateChainCache();
    attempt.current = 0;
    void load();
  }

  async function faucet() {
    setFaucetBusy(true);
    setFaucetMsg(null);
    try {
      const sig = await requestFaucet(session.wallet, faucetCode);
      setFaucetMsg({ kind: "success", text: t.home.faucetDone(faucetCode), sig });
      await load();
    } catch (e) {
      setFaucetMsg({ kind: "error", text: errorText(e, t) });
    } finally {
      setFaucetBusy(false);
    }
  }

  const wallet = session.wallet.toBase58();
  const decimalsByMint: Decimals = new Map((balances?.tokens ?? []).map((b) => [b.meta.mint.toBase58(), b.meta.decimals]));
  const spendable = balances ? (balances.lamports > balances.rentReserve ? balances.lamports - balances.rentReserve : 0n) : null;

  return (
    <div className="space-y-6">
      <SetupBanner wallet={session.wallet} />
      <AllowanceRenewalBanner session={session} />
      {busy ? (
        <div data-testid="rpc-busy">
          <Notice kind="warning">{t.errors.rpcBusy}</Notice>
        </div>
      ) : null}
      {error ? <Notice kind="error">{error}</Notice> : null}
      <div className="grid gap-6 md:grid-cols-2">
        <Card title={t.home.balances}>
          <dl className="space-y-4">
            {/* Every allowlisted currency (lib/currencies.ts), USDT and USDC first. */}
            {balances ? (
              balances.tokens.map((b) => (
                <div key={b.currency.code} data-testid="token-balance" data-code={b.currency.code}>
                  <dt className="text-sm text-text-muted">{t.home.tokenName(b.currency.name)}</dt>
                  <dd className={b.currency.primary ? "text-3xl font-semibold" : "text-xl font-semibold"} data-testid={`${b.currency.code.toLowerCase()}-balance`}>
                    <Mono>{formatMoney(b.amount ?? 0n, b.meta.decimals, b.currency, lang)}</Mono>
                  </dd>
                  {b.amount === null ? <p className="text-xs text-text-muted">{t.home.noTokenAccount(b.currency.code)}</p> : null}
                </div>
              ))
            ) : (
              <div>
                <dd className="text-3xl font-semibold" data-testid="balances-loading">
                  <Mono>…</Mono>
                </dd>
              </div>
            )}
            <div>
              <dt className="text-sm text-text-muted">{t.home.sol}</dt>
              <dd className="text-xl" data-testid="sol-balance">
                <Mono>{spendable === null ? "…" : formatUnits(spendable, SOL_DECIMALS, 6)}</Mono>
              </dd>
              {balances ? <p className="text-xs text-text-muted">{t.home.solReserve(formatUnits(balances.rentReserve, SOL_DECIMALS, 6))}</p> : null}
            </div>
          </dl>
          <div className="mt-5 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <label className="sr-only" htmlFor="faucet-currency">
                {t.home.faucetCurrency}
              </label>
              <select
                id="faucet-currency"
                value={faucetCode}
                onChange={(e) => setFaucetCode(e.target.value as CurrencyCode)}
                disabled={faucetBusy}
                className="rounded-md border border-border bg-bg-base px-3 py-2.5 text-text-primary"
                data-testid="faucet-currency"
              >
                {chargeCurrencies().map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.code}
                  </option>
                ))}
              </select>
              <Button variant="secondary" onClick={faucet} busy={faucetBusy} data-testid="faucet">
                <Droplets className="h-4 w-4" aria-hidden="true" />
                {faucetBusy ? t.home.faucetSending(faucetCode) : t.home.faucet(faucetCode)}
              </Button>
            </div>
            <p className="text-xs text-text-muted">{t.home.faucetNote}</p>
            {faucetMsg ? (
              <Notice kind={faucetMsg.kind}>
                {faucetMsg.text}
                {faucetMsg.sig ? (
                  <>
                    {" · "}
                    <TxLink signature={faucetMsg.sig} />
                  </>
                ) : null}
              </Notice>
            ) : null}
          </div>
        </Card>

        <Card title={t.home.walletAddress}>
          <p className="break-all">
            <a href={explorerAddress(wallet)} target="_blank" rel="noopener noreferrer" className="font-mono text-sm text-text-primary hover:underline" data-testid="wallet-address">
              {wallet}
            </a>
          </p>
          <CopyButton value={wallet} />
          <div className="mt-5">
            <p className="text-sm text-text-muted">{t.home.paymentKey}</p>
            {aliases === null ? (
              <p className="text-sm">{t.common.loading}</p>
            ) : aliases.length > 0 ? (
              <ul className="mt-1 space-y-1">
                {aliases.map((a) => (
                  <li key={a.handle}>
                    <span className="font-mono text-lg text-text-primary" data-testid="alias">
                      {a.handle}
                    </span>
                    {aliasWarning(a.handle) ? (
                      <span className="block text-xs text-warning" data-testid="alias-legacy">
                        {t.aliasWarning.ownLegacy}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-text-secondary">{t.home.noPaymentKey}</p>
            )}
          </div>
          <div className="mt-5 flex flex-wrap gap-2">
            <Link href="/pay" className="rounded-md bg-gradient-primary px-4 py-2 text-sm font-medium text-text-primary">
              {t.nav.pay}
            </Link>
            <Link href="/receive" className="rounded-md border border-border bg-bg-elevated px-4 py-2 text-sm font-medium text-text-primary">
              {t.nav.receive}
            </Link>
          </div>
        </Card>
      </div>

      <Card
        title={
          <span className="flex items-center justify-between">
            {t.home.activity}
            <button type="button" onClick={refresh} className="text-text-muted hover:text-text-primary" aria-label={t.home.refresh} data-testid="refresh">
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
            </button>
          </span>
        }
      >
        {activity === null ? (
          <p className="text-sm">{t.common.loading}</p>
        ) : activity.length === 0 ? (
          <p className="text-sm text-text-secondary">{t.home.noActivity}</p>
        ) : (
          <ul>
            {activity.map((item, i) => (
              <ActivityRow key={`${item.signature}-${i}`} item={item} decimals={decimalsByMint} />
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
