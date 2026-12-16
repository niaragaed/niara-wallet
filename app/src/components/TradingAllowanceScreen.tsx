"use client";

// /allowance: the trading allowance (E4b task B), one standing delegation per token to the
// Exchange's settlement vault authority, over the existing ApproveDelegation action (spec §4, D3).
// Granting or renewing needs the wallet's approval threshold (another device may approve through a
// /cosign link); revoking needs one device; after the expiry, "End it now" sends the
// permissionless expire_delegation through the relayer. Before the passkey signs, the screen shows
// the founder's warning word for word (PT; EN translated) and that the allowance is outside the
// daily allowance and every agent's limit (DL3). Delegations to any other authority are listed too,
// so they can still be revoked or ended here.
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Handshake } from "lucide-react";
import { PublicKey } from "@solana/web3.js";
import { chainNowSec, configInfo, connection, expiryBaseSec, fetchMint, relay, type TokenMeta } from "@/lib/chain";
import { chargeCurrencies, currencyOfMint, formatAsset, plainAmount } from "@/lib/currencies";
import { fetchDelegations, type WalletDelegation } from "@/lib/delegations";
import { errorText } from "@/lib/error-text";
import { expireDelegationIx, type SettlementAuthority, type WalletAction } from "@/lib/niara";
import { NeedsApproval, runOwnerAction } from "@/lib/owner";
import type { Session } from "@/lib/session";
import { associatedTokenAddress } from "@/lib/spl";
import {
  ALLOWANCE_DEFAULT_DAYS,
  ALLOWANCE_MAX_DAYS,
  allowanceExpiresAt,
  allowancesToRenew,
  exchangeDelegate,
  parseAllowanceDays,
  tradingAllowances,
} from "@/lib/trading-allowance";
import { toBaseUnits } from "@/lib/units";
import { formatWhen } from "@/lib/display-name";
import { useI18n } from "./providers";
import { CosignPanel } from "./share";
import { Button, Card, Field, Input, Mono, Notice, PageTitle, TxLink, short } from "./ui";

const nowSec = () => Math.floor(Date.now() / 1000);
const CUSTOM = "custom";

async function load(wallet: PublicKey) {
  const { chainTag } = await configInfo();
  const list = await fetchDelegations(connection(), wallet, chainTag, nowSec());
  const decimals = new Map<string, number>();
  await Promise.all(
    [...new Set(list.map((d) => d.record.mint.toBase58()))].map(async (m) => {
      try {
        decimals.set(m, (await fetchMint(new PublicKey(m))).decimals);
      } catch {
        // a mint that cannot be read: its amounts show as "…"
      }
    }),
  );
  return { delegate: exchangeDelegate(chainTag), list, decimals };
}

/** The renewal banner (Home and this page): allowances to the Exchange within 48 h of their expiry, or past it. */
export function AllowanceRenewalBanner({ session }: { session: Session }) {
  const { t, lang } = useI18n();
  const [due, setDue] = useState<{ d: WalletDelegation; decimals: number | undefined }[]>([]);
  useEffect(() => {
    let live = true;
    load(session.wallet)
      .then(({ delegate, list, decimals }) => {
        if (!live || !delegate) return;
        setDue(allowancesToRenew(list, delegate.address, nowSec()).map((d) => ({ d, decimals: decimals.get(d.record.mint.toBase58()) })));
      })
      .catch(() => {}); // a banner never reports a read failure
    return () => {
      live = false;
    };
  }, [session.wallet]);
  if (due.length === 0) return null;
  const date = (sec: number) => formatWhen(sec, lang);
  return (
    <Notice kind="warning">
      <span className="block space-y-1" data-testid="allowance-renew-banner">
        {due.map(({ d, decimals }) => (
          <span key={d.address.toBase58()} className="block">
            {d.status === "active"
              ? t.allowance.renewBanner(decimals === undefined ? "…" : formatAsset(d.left, decimals, d.record.mint, lang), date(d.record.expiresAt))
              : t.allowance.renewExpiredBanner(currencyOfMint(d.record.mint)?.code ?? short(d.record.mint.toBase58()), date(d.record.expiresAt))}{" "}
            <Link className="underline" href={`/allowance#renew=${d.record.mint.toBase58()}`} data-testid="allowance-renew-link">
              {t.allowance.renewNow}
            </Link>
          </span>
        ))}
      </span>
    </Notice>
  );
}

export function TradingAllowanceScreen({ session, fragment }: { session: Session; fragment: string }) {
  const { t, lang } = useI18n();
  const [delegate, setDelegate] = useState<SettlementAuthority | null | undefined>(undefined);
  const [list, setList] = useState<WalletDelegation[] | null>(null);
  const [decimals, setDecimals] = useState<ReadonlyMap<string, number>>(new Map());
  const [choice, setChoice] = useState<string>(chargeCurrencies()[0]!.code);
  const [customMint, setCustomMint] = useState("");
  const [token, setToken] = useState<TokenMeta | null>(null);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [days, setDays] = useState(String(ALLOWANCE_DEFAULT_DAYS));
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ text: string; sig: string } | null>(null);
  const [pending, setPending] = useState<NeedsApproval | null>(null);
  const [openedAt] = useState(nowSec);
  const date = (sec: number) => formatWhen(sec, lang);

  const refresh = useCallback(async () => {
    const r = await load(session.wallet);
    setDelegate(r.delegate);
    setList(r.list);
    setDecimals(r.decimals);
    return r;
  }, [session.wallet]);

  useEffect(() => {
    let live = true;
    load(session.wallet)
      .then((r) => {
        if (!live) return;
        setDelegate(r.delegate);
        setList(r.list);
        setDecimals(r.decimals);
      })
      .catch((e) => live && setError(errorText(e, t)));
    return () => {
      live = false;
    };
  }, [session.wallet, t]);

  // /allowance#renew=<mint> (the banner's link): prefill that token and its granted amount, once.
  const prefilled = useRef("");
  useEffect(() => {
    const renew = new URLSearchParams(fragment).get("renew");
    if (!renew || !delegate || !list || prefilled.current === renew) return;
    const target = tradingAllowances(list, delegate.address).find((d) => d.record.mint.toBase58() === renew);
    if (!target) return;
    prefilled.current = renew;
    const id = setTimeout(() => prefill(target, decimals.get(renew)), 0);
    return () => clearTimeout(id);
  }, [fragment, delegate, list, decimals]);

  // The chosen token: decimals and token program from the mint account (never assumed).
  const mintText = choice === CUSTOM ? customMint.trim() : (chargeCurrencies().find((c) => c.code === choice)?.mint.toBase58() ?? "");
  useEffect(() => {
    let live = true;
    let mint: PublicKey | null = null;
    try {
      mint = mintText ? new PublicKey(mintText) : null;
    } catch {
      mint = null;
    }
    const id = setTimeout(() => {
      if (!mint) {
        setToken(null);
        setTokenError(mintText ? t.allowance.badMint : null);
        return;
      }
      fetchMint(mint)
        .then((m) => {
          if (!live) return;
          setToken(m);
          setTokenError(null);
        })
        .catch(() => {
          if (!live) return;
          setToken(null);
          setTokenError(t.allowance.badMint);
        });
    }, 0);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [mintText, t]);

  function prefill(d: WalletDelegation, dec: number | undefined) {
    const listed = currencyOfMint(d.record.mint);
    setChoice(listed ? listed.code : CUSTOM);
    setCustomMint(listed ? "" : d.record.mint.toBase58());
    if (dec !== undefined) setAmount(plainAmount(d.record.amount, dec));
    setDays(String(ALLOWANCE_DEFAULT_DAYS));
  }

  async function run(key: string, text: string, send: () => Promise<string>) {
    setBusy(key);
    setError(null);
    setDone(null);
    setPending(null);
    try {
      setDone({ text, sig: await send() });
      await refresh();
    } catch (e) {
      if (e instanceof NeedsApproval) setPending(e);
      else setError(errorText(e, t));
    } finally {
      setBusy(null);
    }
  }

  const daysN = parseAllowanceDays(days);
  let units: bigint | null = null;
  try {
    units = amount.trim() && token ? toBaseUnits(amount.trim(), token.decimals) : null;
  } catch {
    units = null;
  }
  const until = openedAt + (daysN ?? 0) * 86_400;
  const ready = !!delegate && daysN !== null && !!token && units !== null && units > 0n;
  const mine = delegate && list ? tradingAllowances(list, delegate.address) : [];
  const others = delegate && list ? list.filter((d) => !d.record.delegate.equals(delegate.address)) : (list ?? []);
  const existing = token ? mine.find((d) => d.record.mint.equals(token.mint) && d.status !== "ended") : undefined;
  const amountText = ready ? formatAsset(units!, token!.decimals, token!.mint, lang) : "";

  async function grant() {
    if (!ready || !delegate || !token || units === null || daysN === null) return;
    if (!window.confirm(t.allowance.confirm(amountText, date(until)))) return;
    const tokenAccount = associatedTokenAddress(session.wallet, token.mint, token.tokenProgram);
    if (!(await connection().getAccountInfo(tokenAccount))) {
      setError(t.allowance.noTokenAccount);
      return;
    }
    await run("grant", t.allowance.granted, async () => {
      const action: WalletAction = {
        kind: "approveDelegation",
        tokenAccount,
        delegate: delegate.address,
        amount: units,
        decimals: token.decimals,
        // Fixed when signed: the program checks it is at most 30 days after the transaction lands, by the chain's clock.
        expiresAt: allowanceExpiresAt(expiryBaseSec(await chainNowSec(), nowSec()), daysN),
      };
      return runOwnerAction(session, action, { accounts: { mint: token.mint, tokenProgram: token.tokenProgram } });
    });
  }

  async function revoke(d: WalletDelegation) {
    if (!d.tokenProgram) return;
    const tokenProgram = d.tokenProgram;
    await run(`revoke:${d.address.toBase58()}`, t.allowance.revoked, () =>
      runOwnerAction(session, { kind: "revoke", tokenAccount: d.record.tokenAccount }, { accounts: { tokenProgram, delegation: d.address, rentPayer: d.record.rentPayer } }),
    );
  }

  async function end(d: WalletDelegation) {
    // A closed token account has no program left: any token program does for the record alone.
    const tokenProgram = d.tokenProgram ?? (await fetchMint(d.record.mint)).tokenProgram;
    await run(`end:${d.address.toBase58()}`, t.allowance.ended, async () =>
      relay([await expireDelegationIx({ delegation: d.address, wallet: session.wallet, tokenAccount: d.record.tokenAccount, rentPayer: d.record.rentPayer, tokenProgram })]),
    );
  }

  const row = (d: WalletDelegation) => {
    const key = d.address.toBase58();
    const dec = decimals.get(d.record.mint.toBase58());
    const left = dec === undefined ? "…" : formatAsset(d.left, dec, d.record.mint, lang);
    return (
      <li key={key} className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border/60 px-3 py-2" data-testid="delegation" data-status={d.status} data-mint={d.record.mint.toBase58()}>
        <span className="flex min-w-0 flex-col gap-1">
          <span className="flex items-center gap-2 text-sm">
            <Handshake className="h-4 w-4 shrink-0 text-accent-cyan" aria-hidden="true" />
            {d.authority?.name ?? t.allowance.unknownAuthority}
            <Mono className="text-xs text-text-muted">{short(d.record.delegate.toBase58())}</Mono>
          </span>
          <span className="text-xs text-text-muted" data-testid="delegation-state">
            {d.status === "active" ? t.allowance.active(left, date(d.record.expiresAt)) : d.status === "expired" ? t.allowance.expired(date(d.record.expiresAt)) : t.allowance.used}
          </span>
        </span>
        <span className="flex gap-2">
          {delegate && d.record.delegate.equals(delegate.address) && d.status !== "ended" ? (
            <Button variant="secondary" disabled={!!busy} onClick={() => prefill(d, dec)} data-testid="delegation-renew">
              {t.allowance.renewNow}
            </Button>
          ) : null}
          {d.status === "active" ? (
            <Button variant="ghost" busy={busy === `revoke:${key}`} disabled={!!busy} onClick={() => void revoke(d)} data-testid="delegation-revoke">
              {t.allowance.revoke}
            </Button>
          ) : (
            <Button variant="ghost" busy={busy === `end:${key}`} disabled={!!busy} onClick={() => void end(d)} data-testid="delegation-end">
              {t.allowance.end}
            </Button>
          )}
        </span>
      </li>
    );
  };

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageTitle sub={t.allowance.intro}>{t.allowance.title}</PageTitle>
      <AllowanceRenewalBanner session={session} />
      {error ? <Notice kind="error">{error}</Notice> : null}
      {done ? (
        <Notice kind="success">
          <span data-testid="delegation-done">{done.text}</span> · <TxLink signature={done.sig} />
        </Notice>
      ) : null}
      {pending ? <CosignPanel pending={pending} /> : null}

      <Card>
        {list === null ? (
          <p className="text-sm">{t.common.loading}</p>
        ) : mine.length === 0 ? (
          <p className="text-sm text-text-muted" data-testid="delegations-empty">
            {t.allowance.none}
          </p>
        ) : (
          <ul className="space-y-2" data-testid="delegations" data-count={mine.length}>
            {mine.map(row)}
          </ul>
        )}
      </Card>

      <Card title={existing ? t.allowance.renew : t.allowance.grant}>
        {delegate === undefined ? (
          <p className="text-sm">{t.common.loading}</p>
        ) : delegate === null ? (
          <Notice kind="info">{t.allowance.noExchange}</Notice>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-text-secondary">
              {t.allowance.delegate}: {delegate.name} <Mono className="text-xs text-text-muted" data-testid="allowance-delegate">{delegate.address.toBase58()}</Mono>
            </p>
            <Field label={t.allowance.token}>
              <select className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm" value={choice} onChange={(e) => setChoice(e.target.value)} data-testid="allowance-token">
                {chargeCurrencies().map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.code} · {c.name}
                  </option>
                ))}
                <option value={CUSTOM}>{t.allowance.otherToken}</option>
              </select>
            </Field>
            {choice === CUSTOM ? (
              <Field label={t.allowance.otherToken} hint={tokenError ?? undefined}>
                <Input value={customMint} onChange={(e) => setCustomMint(e.target.value)} placeholder={t.allowance.mintPlaceholder} data-testid="allowance-mint" />
              </Field>
            ) : tokenError ? (
              <Notice kind="error">{tokenError}</Notice>
            ) : null}
            <Field label={t.allowance.amount}>
              <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="100" data-testid="delegation-amount" />
            </Field>
            <Field label={t.allowance.days} hint={daysN !== null ? t.allowance.daysHelp(ALLOWANCE_DEFAULT_DAYS, ALLOWANCE_MAX_DAYS) : t.allowance.invalidDays(ALLOWANCE_MAX_DAYS)}>
              <Input inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} data-testid="delegation-days" />
            </Field>
            {ready ? (
              <p className="text-sm" data-testid="allowance-summary">
                {t.allowance.summary(amountText, date(until))}
              </p>
            ) : null}
            <Notice kind="warning">
              <span className="block" data-testid="delegation-warning">
                {t.allowance.warning}
              </span>
              <span className="mt-1 block text-xs" data-testid="allowance-outside-limits">
                {t.allowance.outsideLimits}
              </span>
            </Notice>
            <Button onClick={() => void grant()} busy={busy === "grant"} disabled={!ready || !!busy} data-testid="delegation-grant">
              {existing ? t.allowance.renew : t.allowance.grant}
            </Button>
          </div>
        )}
      </Card>

      {others.length ? (
        <Card title={t.allowance.otherDelegations}>
          <ul className="space-y-2" data-testid="other-delegations">
            {others.map(row)}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}
