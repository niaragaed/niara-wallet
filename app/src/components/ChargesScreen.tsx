"use client";

// /charges: the owner's charges. They live on-chain (lib/charge-chain.ts); the list in the store
// only says which references this wallet has, with their label and message. For every entry the
// state comes from the chain: the charge account exists = Open (polled while this screen is open);
// closed = Paid or Revoked, read once from the ChargePaid or ChargeRevoked event found through the
// reference. The label and message are shown only when they match the label hash the creator put
// on-chain; otherwise the row says so.
//
// Revoking closes the charge on-chain (the session key signs, or one passkey tap). Removing hides a
// paid, revoked or old charge from the list. A charge from before charges moved on-chain ("Old
// charge: create it again") cannot be paid; the owner can create it again as a new on-chain charge.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Keypair, PublicKey } from "@solana/web3.js";
import { connection, fetchMint } from "@/lib/chain";
import { SOL_DECIMALS } from "@/lib/config";
import { currencyOfMint, formatAsset, formatMoney } from "@/lib/currencies";
import { isOldCharge, type StoredCharge } from "@/lib/charges";
import { chargeHistory, chargeState, labelMatches, stepsOfState, type ChargeState, type ChargeStep } from "@/lib/charge-chain";
import { cachedReader } from "@/lib/charge-verify";
import { ChargesApiError, createCharge, fetchAgentNames, fetchCharges, openChargesSession, removeCharge, resumeListSession, revokeCharge } from "@/lib/charges-client";
import { errorText } from "@/lib/error-text";
import { startPolling } from "@/lib/rpc/poll";
import type { Session } from "@/lib/session";
import { formatWhen } from "@/lib/display-name";
import { NiaOrb } from "./icons/NiaOrb";
import { useI18n } from "./providers";
import { Button, Card, CopyButton, Mono, Notice, PageTitle, TxLink, short } from "./ui";
import { ReceiveTabs } from "./ReceiveTabs";

/** `decimals`: read from the mint account; null when the mint is not an allowlisted currency (never shown as one). */
type Row = { state: ChargeState; labelOk: boolean; decimals: number | null; steps: ChargeStep[] } | "error";

export function ChargesScreen({ session }: { session: Session }) {
  const { t, lang } = useI18n();
  const [charges, setCharges] = useState<StoredCharge[] | null>(null);
  const [needsSession, setNeedsSession] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** On-chain state by reference ("error": the chain could not be read yet). */
  const [rows, setRows] = useState<Record<string, Row>>({});
  /** The owner's names for its agents whose signature verifies; otherwise the short key is shown. */
  const [agentNames, setAgentNames] = useState<Map<string, string>>(new Map());
  /** The link of the charge just created again (old reference -> new short link). */
  const [recreated, setRecreated] = useState<{ from: string; link: string } | null>(null);
  const [details, setDetails] = useState<string | null>(null);

  const mine = useCallback((list: StoredCharge[]) => list.filter((c) => c.wallet === session.wallet.toBase58()), [session.wallet]);

  const load = useCallback(async () => {
    try {
      setCharges(mine(await fetchCharges()));
      setNeedsSession(false);
    } catch (e) {
      if (e instanceof ChargesApiError && e.status === 401) {
        // This device may still hold a valid session key: it reopens the list without a passkey.
        if (await resumeListSession(session).catch(() => false)) {
          setCharges(mine(await fetchCharges()));
          setNeedsSession(false);
        } else setNeedsSession(true);
      } else setError(errorText(e, t));
    }
  }, [mine, session, t]);

  useEffect(() => {
    const id = setTimeout(() => void load(), 0);
    return () => clearTimeout(id);
  }, [load]);

  const shown = (charges ?? []).filter((c) => c.deletedAt === null);
  const current = shown.filter((c) => !isOldCharge(c));

  const readOne = useCallback(async (c: StoredCharge): Promise<[string, Row]> => {
    try {
      const state = await chargeState(connection(), new PublicKey(c.wallet), new PublicKey(c.reference));
      const labelOk = state.state === "none" ? false : await labelMatches(state.labelHash, c.label, c.message);
      const decimals = state.state !== "none" && currencyOfMint(state.mint) ? (await fetchMint(state.mint)).decimals : null;
      // Created, then paid or cancelled (W6f): an open charge says it itself; a closed one is read from its events once.
      const steps = state.state === "open" || state.state === "none" ? stepsOfState(state) : await chargeHistory(connection(), new PublicKey(c.wallet), new PublicKey(c.reference)).catch(() => stepsOfState(state));
      return [c.reference, { state, labelOk, decimals, steps }];
    } catch {
      return [c.reference, "error"];
    }
  }, []);

  // Every current entry once; then the open ones are polled while this screen is open.
  const listKey = current.map((c) => c.reference).join(",");
  useEffect(() => {
    if (!listKey) return;
    let live = true;
    const todo = current;
    Promise.all(todo.map(readOne)).then((r) => live && setRows((cur) => ({ ...cur, ...Object.fromEntries(r) })));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listKey, readOne]);
  const openRefs = current.filter((c) => {
    const r = rows[c.reference];
    return r && r !== "error" && r.state.state === "open";
  });
  const pollKey = openRefs.map((c) => c.reference).join(",");
  useEffect(() => {
    if (!pollKey) return;
    const todo = openRefs;
    return startPolling(async () => {
      const r = await Promise.all(todo.map(readOne));
      setRows((cur) => ({ ...cur, ...Object.fromEntries(r) }));
    }, 10_000);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pollKey, readOne]);

  const agentKeys = current.flatMap((c) => {
    const r = rows[c.reference];
    return r && r !== "error" ? r.steps.flatMap((st) => (st.step === "created" && st.byAgent ? [st.by.toBase58()] : [])) : [];
  });
  const hasAgentCharges = agentKeys.length > 0;
  useEffect(() => {
    if (!hasAgentCharges) return;
    let live = true;
    fetchAgentNames(session, cachedReader(connection())).then(
      (m) => live && setAgentNames(m),
      () => live && setAgentNames(new Map()),
    );
    return () => {
      live = false;
    };
  }, [hasAgentCharges, session]);

  async function openList() {
    setBusy("session");
    setError(null);
    try {
      await openChargesSession(session);
      await load();
    } catch (e) {
      setError(errorText(e, t));
    } finally {
      setBusy(null);
    }
  }

  async function revoke(c: StoredCharge, rentPayer: PublicKey) {
    setBusy(c.reference);
    setError(null);
    setNotice(null);
    try {
      await revokeCharge(session, new PublicKey(c.reference), rentPayer);
      const [, row] = await readOne(c);
      setRows((cur) => ({ ...cur, [c.reference]: row }));
      setNotice(t.charges.revoked);
    } catch (e) {
      setError(errorText(e, t));
    } finally {
      setBusy(null);
    }
  }

  async function remove(c: StoredCharge) {
    setBusy(c.reference);
    setError(null);
    setNotice(null);
    try {
      await removeCharge(c.reference);
      setCharges((cur) => (cur ?? []).filter((x) => x.reference !== c.reference));
      setNotice(t.charges.removed);
    } catch (e) {
      setError(errorText(e, t));
    } finally {
      setBusy(null);
    }
  }

  /** An old charge in an allowlisted currency, created again on-chain under a new reference with the same amount, label and message. */
  async function createAgain(c: StoredCharge) {
    const currency = isOldCharge(c) && c.mint !== null ? currencyOfMint(c.mint) : null;
    if (!isOldCharge(c) || !currency) return;
    if (!window.confirm(t.charges.createAgainConfirm(amountOld(c), c.label || c.message || short(c.reference, 6)))) return;
    setBusy(c.reference);
    setError(null);
    setNotice(null);
    setRecreated(null);
    try {
      const { decimals } = await fetchMint(currency.mint);
      // The stored amount was written with the mint's decimals of the time: they must still match.
      if (decimals !== c.decimals) throw new Error(t.charges.decimalsChanged);
      const fresh = await createCharge(session, { reference: Keypair.generate().publicKey, currency, decimals, amount: BigInt(c.amount), label: c.label, message: c.message });
      setRecreated({ from: c.reference, link: `${window.location.origin}/c/${fresh.reference.toBase58()}` });
      await load();
    } catch (e) {
      setError(errorText(e, t));
    } finally {
      setBusy(null);
    }
  }

  // Old (store-only) records: SOL or a token with the decimals stored then; a mint outside the allowlist is not named as a currency.
  const amountOld = (c: StoredCharge) => {
    if (!isOldCharge(c)) return "";
    if (c.mint === null) return formatAsset(BigInt(c.amount), SOL_DECIMALS, null, lang);
    const currency = currencyOfMint(c.mint);
    return currency ? formatMoney(BigInt(c.amount), c.decimals, currency, lang) : t.charges.notAccepted;
  };
  const amountOf = (s: Exclude<ChargeState, { state: "none" }>, decimals: number | null) => {
    const currency = currencyOfMint(s.mint);
    return currency && decimals !== null ? formatMoney(s.amount, decimals, currency, lang) : t.charges.notAccepted;
  };
  const date = (sec: number) => formatWhen(sec, lang);

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <ReceiveTabs />
      <PageTitle sub={t.charges.intro}>{t.charges.title}</PageTitle>
      <Notice kind="info">
        <span data-testid="charges-transfer-note">{t.charges.transferNote}</span>
      </Notice>
      {error ? <Notice kind="error">{error}</Notice> : null}
      {notice ? (
        <Notice kind="success">
          <span data-testid="charges-notice">{notice}</span>
        </Notice>
      ) : null}
      {recreated ? (
        <Notice kind="success">
          <span data-testid="charge-recreated">{t.charges.createdAgain}</span>{" "}
          <Mono className="text-xs" data-testid="charge-recreated-link">{recreated.link}</Mono> <CopyButton value={recreated.link} label={t.common.copy} />
        </Notice>
      ) : null}

      {needsSession ? (
        <Card>
          <p className="mb-4 text-sm text-text-secondary">{t.charges.openHint}</p>
          <Button onClick={openList} busy={busy === "session"} data-testid="charges-open">
            {t.charges.openList}
          </Button>
        </Card>
      ) : charges === null ? (
        <p className="text-sm">{t.common.loading}</p>
      ) : shown.length === 0 ? (
        <Card>
          <p className="text-sm text-text-secondary" data-testid="charges-empty">
            {t.charges.empty} <Link href="/receive" className="text-accent-cyan hover:underline">{t.nav.receive}</Link>
          </p>
        </Card>
      ) : (
        <ul className="space-y-3" data-testid="charges-list">
          {shown.map((c) => {
            if (isOldCharge(c)) {
              return (
                <li key={c.reference} data-testid="charge-row" data-reference={c.reference} data-status="old">
                  <Card>
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="text-lg font-semibold">
                          <Mono>{amountOld(c)}</Mono>
                        </p>
                        <p className="text-sm text-text-secondary">
                          {c.label}
                          {c.message ? ` · ${c.message}` : ""}
                        </p>
                        <p className="text-xs text-text-muted">{date(c.createdAt)}</p>
                      </div>
                      <span className="rounded-sm bg-bg-base px-2 py-1 text-xs font-semibold" data-testid="charge-status">
                        {t.charges.status.old}
                      </span>
                    </div>
                    <div className="mt-2">
                      <Notice kind="warning">
                        <span data-testid="charge-old">{t.charges.oldText}</span>
                      </Notice>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2">
                      {c.mint !== null && currencyOfMint(c.mint) ? (
                        <Button onClick={() => createAgain(c)} busy={busy === c.reference} disabled={busy !== null} data-testid="charge-create-again">
                          {t.charges.createAgain}
                        </Button>
                      ) : null}
                      <Button variant="ghost" onClick={() => remove(c)} busy={busy === c.reference} disabled={busy !== null} data-testid="charge-delete">
                        {t.charges.remove}
                      </Button>
                    </div>
                  </Card>
                </li>
              );
            }
            const row = rows[c.reference];
            const s = row && row !== "error" ? row.state : null;
            const status = s ? s.state : "checking";
            return (
              <li
                key={c.reference}
                data-testid="charge-row"
                data-reference={c.reference}
                data-status={status}
                data-code={s && s.state !== "none" ? (currencyOfMint(s.mint)?.code ?? "not-accepted") : undefined}
                data-label={row && row !== "error" ? (row.labelOk ? "ok" : "mismatch") : "checking"}>
                <Card>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="text-lg font-semibold">
                        <Mono data-testid="charge-amount-text">{s && s.state !== "none" && row !== "error" && row ? amountOf(s, row.decimals) : "…"}</Mono>
                      </p>
                      {row && row !== "error" && !row.labelOk ? (
                        <p className="text-sm text-text-secondary" data-testid="charge-label-mismatch">{t.charges.labelMismatch}</p>
                      ) : (
                        <p className="text-sm text-text-secondary">
                          {c.label}
                          {c.message ? ` · ${c.message}` : ""}
                        </p>
                      )}
                      {row && row !== "error" && row.steps.length > 0 ? (
                        <ol className="mt-1 space-y-1" data-testid="charge-steps">
                          {row.steps.map((st, n) => (
                            <li key={`${st.step}-${n}`} className="flex items-center gap-2 text-xs text-text-muted" data-testid="charge-step" data-step={st.step} data-agent={st.byAgent ? "true" : "false"}>
                              {st.byAgent && st.step !== "paid" ? <NiaOrb title={t.activity.agent} className="h-6 w-6 shrink-0" data-testid="charge-step-orb" /> : null}
                              <span>
                                <span className="font-semibold text-text-secondary" data-testid="charge-step-name">
                                  {st.step === "created" ? (st.byAgent ? t.charges.steps.createdByAgent : t.charges.steps.created) : st.step === "paid" ? t.charges.steps.paid : st.byAgent ? t.charges.steps.cancelledByAgent : t.charges.steps.cancelled}
                                </span>
                                {" · "}
                                <span data-testid="charge-step-when">{date(st.at)}</span>
                                {st.step === "created" && st.byAgent ? (
                                  <>
                                    {" · "}
                                    {agentNames.get(st.by.toBase58()) ? (
                                      <span data-testid="charge-agent-name">{t.charges.byNamedAgent(agentNames.get(st.by.toBase58())!, short(st.by.toBase58()))}</span>
                                    ) : (
                                      t.charges.byAgent(short(st.by.toBase58()))
                                    )}
                                  </>
                                ) : null}
                              </span>
                            </li>
                          ))}
                        </ol>
                      ) : (
                        <p className="text-xs text-text-muted">{date(c.listedAt)}</p>
                      )}
                    </div>
                    <span className="rounded-sm bg-bg-base px-2 py-1 text-xs font-semibold" data-testid="charge-status">
                      {row === "error" ? t.charges.checkFailed : s ? t.charges.status[s.state] : t.common.loading}
                    </span>
                  </div>
                  {s && (s.state === "paid" || s.state === "revoked") ? (
                    <p className="mt-2 text-sm">
                      <TxLink signature={s.signature} />
                    </p>
                  ) : null}
                  <div className="mt-3 flex flex-wrap gap-2">
                    {s?.state === "open" ? (
                      <Button variant="secondary" onClick={() => revoke(c, s.rentPayer)} busy={busy === c.reference} disabled={busy !== null} data-testid="charge-revoke">
                        {t.charges.revoke}
                      </Button>
                    ) : s ? (
                      <Button variant="ghost" onClick={() => remove(c)} busy={busy === c.reference} disabled={busy !== null} data-testid="charge-delete">
                        {t.charges.remove}
                      </Button>
                    ) : null}
                    <Button variant="ghost" onClick={() => setDetails(details === c.reference ? null : c.reference)} aria-expanded={details === c.reference} data-testid="charge-details-toggle">
                      {details === c.reference ? t.charges.hideDetails : t.charges.details}
                    </Button>
                    <Mono className="self-center text-xs text-text-muted">{short(c.reference, 6)}</Mono>
                  </div>
                  {details === c.reference ? (
                    <dl className="mt-3 space-y-1 border-t border-border/60 pt-3 text-xs" data-testid="charge-details">
                      <div>
                        <dt className="text-text-muted">{t.common.reference}</dt>
                        <dd><Mono>{c.reference}</Mono></dd>
                      </div>
                      <div>
                        <dt className="text-text-muted">{t.charges.link}</dt>
                        <dd><Mono>{`${typeof window !== "undefined" ? window.location.origin : ""}/c/${c.reference}`}</Mono></dd>
                      </div>
                      {s && s.state !== "none" ? (
                        <div>
                          <dt className="text-text-muted">{t.charges.onChain}</dt>
                          <dd data-testid="charge-on-chain">{t.charges.onChainText}</dd>
                        </div>
                      ) : null}
                    </dl>
                  ) : null}
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
