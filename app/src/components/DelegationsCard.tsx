"use client";

// Token delegations to Niara settlement services (spec §4, D3). The program only accepts the
// settlement authorities compiled into it, an amount, and an expiry at most 30 days away; granting
// needs the wallet's approval threshold (another device may have to approve through a /cosign
// link), revoking needs one device. Before the passkey signs, the warning says who can take what,
// until when, and that it is outside the daily allowance and every agent's limits. After the
// expiry, "End it now" sends the permissionless expire_delegation through the relayer.
import { useCallback, useEffect, useState } from "react";
import { Handshake } from "lucide-react";
import { configInfo, connection, fetchMint, relay } from "@/lib/chain";
import { defaultCurrency, formatAsset } from "@/lib/currencies";
import { fetchDelegations, type WalletDelegation } from "@/lib/delegations";
import { errorText } from "@/lib/error-text";
import { MAX_DELEGATION_SEC, expireDelegationIx, settlementAuthorities, type SettlementAuthority, type WalletAction } from "@/lib/niara";
import { NeedsApproval, runOwnerAction } from "@/lib/owner";
import type { Session } from "@/lib/session";
import { associatedTokenAddress } from "@/lib/spl";
import { toBaseUnits } from "@/lib/units";
import { useI18n } from "./providers";
import { CosignPanel } from "./share";
import { Button, Card, Field, Input, Mono, Notice, TxLink, short } from "./ui";

const MAX_DAYS = MAX_DELEGATION_SEC / 86_400;
const nowSec = () => Math.floor(Date.now() / 1000);

/** Settlement (Niara's own fees and services): USDT, the preferred fee currency (lib/currencies.ts). */
const SETTLEMENT_MINT = defaultCurrency().mint;

/** The wallet's delegation records, the cluster's allowlist, and the settlement mint (decimals and token program from the chain). */
async function loadDelegations(wallet: Session["wallet"]) {
  const { chainTag } = await configInfo();
  const [list, token] = await Promise.all([fetchDelegations(connection(), wallet, chainTag, nowSec()), fetchMint(SETTLEMENT_MINT)]);
  return { authorities: settlementAuthorities(chainTag), list, token };
}

export function DelegationsCard({ session }: { session: Session }) {
  const { t, lang } = useI18n();
  const [authorities, setAuthorities] = useState<readonly SettlementAuthority[]>([]);
  const [list, setList] = useState<WalletDelegation[] | null>(null);
  const [token, setToken] = useState<Awaited<ReturnType<typeof fetchMint>> | null>(null);
  const [delegate, setDelegate] = useState("");
  const [amount, setAmount] = useState("");
  const [days, setDays] = useState("7");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ text: string; sig: string } | null>(null);
  const [pending, setPending] = useState<NeedsApproval | null>(null);
  /** When the page opened: the warning's "until" date (the signed expiry is computed when signing). */
  const [openedAt] = useState(nowSec);
  const date = (sec: number) => new Date(sec * 1000).toLocaleString(lang === "pt" ? "pt-BR" : "en-US");

  const apply = useCallback((r: Awaited<ReturnType<typeof loadDelegations>>) => {
    setAuthorities(r.authorities);
    setDelegate((d) => d || (r.authorities[0]?.address.toBase58() ?? ""));
    setList(r.list);
    setToken(r.token);
  }, []);
  const load = useCallback(async () => apply(await loadDelegations(session.wallet)), [apply, session.wallet]);

  useEffect(() => {
    let live = true;
    loadDelegations(session.wallet)
      .then((r) => live && apply(r))
      .catch((e) => live && setError(errorText(e, t)));
    return () => {
      live = false;
    };
  }, [apply, session.wallet, t]);

  async function run(key: string, text: string, send: () => Promise<string>) {
    setBusy(key);
    setError(null);
    setDone(null);
    setPending(null);
    try {
      setDone({ text, sig: await send() });
      await load();
    } catch (e) {
      if (e instanceof NeedsApproval) setPending(e);
      else setError(errorText(e, t));
    } finally {
      setBusy(null);
    }
  }

  const chosen = authorities.find((a) => a.address.toBase58() === delegate) ?? null;
  const daysN = Number(days);
  const daysOk = Number.isInteger(daysN) && daysN >= 1 && daysN <= MAX_DAYS;
  let units: bigint | null = null;
  try {
    units = amount.trim() && token ? toBaseUnits(amount.trim(), token.decimals) : null;
  } catch {
    units = null;
  }
  const until = openedAt + (daysOk ? daysN : 0) * 86_400;
  const ready = !!chosen && daysOk && units !== null && units > 0n;

  async function grant() {
    if (!chosen || !daysOk || units === null || units <= 0n || !token) return;
    if (!window.confirm(t.settings.delegationWarning(chosen.name, formatAsset(units, token.decimals, token.mint, lang), date(until)))) return;
    const action: WalletAction = {
      kind: "approveDelegation",
      tokenAccount: associatedTokenAddress(session.wallet, token.mint, token.tokenProgram),
      delegate: chosen.address,
      amount: units,
      decimals: token.decimals,
      // Fixed when signed: the program checks it is at most 30 days after the transaction lands.
      expiresAt: BigInt(nowSec() + daysN * 86_400 - 60),
    };
    await run("grant", t.settings.delegationGranted, () =>
      runOwnerAction(session, action, { accounts: { mint: token.mint, tokenProgram: token.tokenProgram } }),
    );
  }

  async function revoke(d: WalletDelegation) {
    if (!d.tokenProgram) return;
    const tokenProgram = d.tokenProgram;
    await run(`revoke:${d.address.toBase58()}`, t.settings.delegationRevoked, () =>
      runOwnerAction(session, { kind: "revoke", tokenAccount: d.record.tokenAccount }, { accounts: { tokenProgram, delegation: d.address, rentPayer: d.record.rentPayer } }),
    );
  }

  async function end(d: WalletDelegation) {
    // A closed token account has no program left: any token program does for the record alone.
    const tokenProgram = d.tokenProgram ?? (await fetchMint(d.record.mint)).tokenProgram;
    await run(`end:${d.address.toBase58()}`, t.settings.delegationEnded, async () =>
      relay([
        await expireDelegationIx({ delegation: d.address, wallet: session.wallet, tokenAccount: d.record.tokenAccount, rentPayer: d.record.rentPayer, tokenProgram }),
      ]),
    );
  }

  return (
    <Card title={t.settings.delegations}>
      <p className="mb-3 text-sm text-text-secondary">{t.settings.delegationsIntro}</p>
      {error ? <Notice kind="error">{error}</Notice> : null}
      {done ? (
        <Notice kind="success">
          <span data-testid="delegation-done">{done.text}</span> · <TxLink signature={done.sig} />
        </Notice>
      ) : null}
      {pending ? <CosignPanel pending={pending} /> : null}

      {list === null ? (
        <p className="text-sm">{t.common.loading}</p>
      ) : list.length === 0 ? (
        <p className="text-sm text-text-muted" data-testid="delegations-empty">
          {t.settings.noDelegations}
        </p>
      ) : (
        <ul className="space-y-2" data-testid="delegations" data-count={list.length}>
          {list.map((d) => {
            const key = d.address.toBase58();
            return (
              <li key={key} className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border/60 px-3 py-2" data-testid="delegation" data-status={d.status}>
                <span className="flex min-w-0 flex-col gap-1">
                  <span className="flex items-center gap-2 text-sm">
                    <Handshake className="h-4 w-4 shrink-0 text-accent-cyan" aria-hidden="true" />
                    {d.authority?.name ?? t.settings.unknownAuthority}
                    <Mono className="text-xs text-text-muted">{short(d.record.delegate.toBase58())}</Mono>
                  </span>
                  <span className="text-xs text-text-muted">
                    {d.status === "active"
                      ? t.settings.delegationActive(token ? formatAsset(d.left, token.decimals, token.mint, lang) : "…", date(d.record.expiresAt))
                      : d.status === "expired"
                        ? t.settings.delegationExpired(date(d.record.expiresAt))
                        : t.settings.delegationUsed}
                  </span>
                </span>
                {d.status === "active" ? (
                  <Button variant="ghost" busy={busy === `revoke:${key}`} disabled={!!busy} onClick={() => void revoke(d)} data-testid="delegation-revoke">
                    {t.settings.revokeDelegation}
                  </Button>
                ) : (
                  <Button variant="ghost" busy={busy === `end:${key}`} disabled={!!busy} onClick={() => void end(d)} data-testid="delegation-end">
                    {t.settings.endDelegation}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <div className="mt-4 space-y-3">
        {authorities.length === 0 ? (
          <Notice kind="info">{t.settings.noAuthorities}</Notice>
        ) : (
          <>
            <Field label={t.settings.delegateTo}>
              <select
                className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm"
                value={delegate}
                onChange={(e) => setDelegate(e.target.value)}
                data-testid="delegation-authority"
              >
                {authorities.map((a) => (
                  <option key={a.address.toBase58()} value={a.address.toBase58()}>
                    {a.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t.settings.delegationAmount}>
              <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="10" data-testid="delegation-amount" />
            </Field>
            <Field label={t.settings.delegationDays} hint={daysOk ? t.settings.delegationDaysHelp(MAX_DAYS) : t.settings.invalidDays(MAX_DAYS)}>
              <Input inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} data-testid="delegation-days" />
            </Field>
            {ready && chosen ? (
              <Notice kind="warning">
                <span data-testid="delegation-warning">{t.settings.delegationWarning(chosen.name, formatAsset(units!, token!.decimals, token!.mint, lang), date(until))}</span>
              </Notice>
            ) : null}
            <Button onClick={() => void grant()} busy={busy === "grant"} disabled={!ready || !!busy} data-testid="delegation-grant">
              {t.settings.grantDelegation}
            </Button>
          </>
        )}
      </div>
    </Card>
  );
}
