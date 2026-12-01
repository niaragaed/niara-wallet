"use client";

// /charges: the owner's charges (lib/charges.ts), from the registry. Open and revoked charges are
// checked against the chain only while this screen is open, through the /api/rpc proxy; a final
// state (paid, paid after revocation) is then verified and cached by the server, and never
// queried again. An invalid payment (other amount, mint or recipient) does not close a charge:
// it stays Open and the invalid payment is shown next to it.
//
// Every record is checked here against the wallet's on-chain keys (lib/charge-verify.ts): a record
// whose creation does not verify is flagged "could not be verified", a revocation or removal whose
// proof does not verify is ignored (with a warning), and a record from before proofs (no proof at
// all) is "must be created again": no payer can pay it.
//
// A cached final state (Paid, Paid after revocation) is stored with the transaction that paid it,
// unsigned. When the owner opens a charge's details, that transaction is checked again against the
// paid rule (charge-verify.ts, verifyCachedFinal); a cached Paid without a signature, or one whose
// transaction does not prove it, is shown as "Paid (not verified)".
//
// An open charge whose agent was revoked can no longer be verified (the chain keeps no revocation
// time), so payers are refused: it shows "Blocked: agent revoked". For it, and for a record with no
// proof, the owner gets "Create again": the same amount, asset, label and message under a new
// reference, signed by the owner (session key), with a new link to send.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Keypair, PublicKey } from "@solana/web3.js";
import { connection, fetchMint } from "@/lib/chain";
import { SOL_DECIMALS, USDT_MINT, USDT_SYMBOL } from "@/lib/config";
import { chargeStatus, checkPlan, type ChargeRecord } from "@/lib/charges";
import { cachedReader, checkRecord, verifiedStatus, verifyCachedFinal, type RecordCheck } from "@/lib/charge-verify";
import { ChargesApiError, changeCharge, checkChargesOnServer, fetchAgentNames, fetchCharges, openChargesSession, registerCharge } from "@/lib/charges-client";
import { errorText } from "@/lib/error-text";
import { verifyPayment, type PaymentVerdict } from "@/lib/payment-proof";
import { startPolling } from "@/lib/rpc/poll";
import { formatUnits } from "@/lib/units";
import type { Session } from "@/lib/session";
import { useI18n } from "./providers";
import { Button, Card, CopyButton, Mono, Notice, PageTitle, TxLink, short } from "./ui";
import { ReceiveTabs } from "./ReceiveTabs";

type Live = Record<string, PaymentVerdict>;
type FinalCheck = "checking" | "verified" | "unverified" | "error";

/** A cached final state names a transaction signature (base58), or it cannot be proved at all. */
const hasSignature = (c: ChargeRecord) => typeof c.final?.signature === "string" && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(c.final.signature);

async function checkFinal(c: ChargeRecord): Promise<"verified" | "unverified"> {
  const tokenProgram = c.mint === null ? null : (await fetchMint(new PublicKey(c.mint))).tokenProgram;
  return verifyCachedFinal(connection(), c, tokenProgram);
}

async function liveVerdict(c: ChargeRecord): Promise<PaymentVerdict> {
  const asset = c.mint === null ? ({ kind: "sol" } as const) : { kind: "token" as const, mint: new PublicKey(c.mint), tokenProgram: (await fetchMint(new PublicKey(c.mint))).tokenProgram };
  return verifyPayment(connection(), { reference: new PublicKey(c.reference), recipient: new PublicKey(c.wallet), asset, amount: BigInt(c.amount) });
}

export function ChargesScreen({ session }: { session: Session }) {
  const { t, lang } = useI18n();
  const [charges, setCharges] = useState<ChargeRecord[] | null>(null);
  const [needsSession, setNeedsSession] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [live, setLive] = useState<Live>({});
  const [checkFailed, setCheckFailed] = useState(false);
  /** The owner's names for its agents whose signature verifies; otherwise the short key is shown. */
  const [agentNames, setAgentNames] = useState<Map<string, string>>(new Map());
  /** Proof checks by reference; "error" when the chain could not be read (shown as not checked yet). */
  const [proofs, setProofs] = useState<Record<string, RecordCheck | "error">>({});
  /** The charge whose details are open, and the checks of cached final states (run when details open). */
  const [details, setDetails] = useState<string | null>(null);
  const [finalChecks, setFinalChecks] = useState<Record<string, FinalCheck>>({});
  /** The link of the charge just created again (old reference -> new short link). */
  const [recreated, setRecreated] = useState<{ from: string; link: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const list = await fetchCharges();
      setCharges(list.filter((c) => c.wallet === session.wallet.toBase58()));
      setNeedsSession(false);
    } catch (e) {
      if (e instanceof ChargesApiError && e.status === 401) setNeedsSession(true);
      else setError(errorText(e, t));
    }
  }, [session.wallet, t]);

  useEffect(() => {
    let live = true;
    fetchCharges().then(
      (list) => {
        if (!live) return;
        setCharges(list.filter((c) => c.wallet === session.wallet.toBase58()));
        setNeedsSession(false);
      },
      (e) => {
        if (!live) return;
        if (e instanceof ChargesApiError && e.status === 401) setNeedsSession(true);
        else setError(errorText(e, t));
      },
    );
    return () => {
      live = false;
    };
  }, [session.wallet, t]);

  // Every record's proofs, checked once per list (the wallet and agent accounts are read once).
  const listKey = (charges ?? []).map((c) => `${c.reference}:${c.revokedAt ?? ""}:${c.deletedAt ?? ""}`).join(",");
  useEffect(() => {
    if (!charges) return;
    let live = true;
    const reader = cachedReader(connection());
    Promise.all(
      charges.map(async (c) => [c.reference, await checkRecord(reader, c).catch(() => "error" as const)] as const),
    ).then((rows) => live && setProofs((cur) => ({ ...cur, ...Object.fromEntries(rows) })));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listKey]);
  const hasAgentCharges = (charges ?? []).some((c) => c.createdBy.kind === "agent");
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
  const checkOf = (c: ChargeRecord): RecordCheck | null => {
    const v = proofs[c.reference];
    return v && v !== "error" ? v : null;
  };
  /** The status the owner may act on: a revocation whose proof does not verify is ignored. */
  const statusOf = (c: ChargeRecord) => {
    const k = checkOf(c);
    return k ? verifiedStatus(chargeStatus(c), k) : chargeStatus(c);
  };
  // A removal is honoured once its proof verifies (or for a record from before proofs).
  const shown = (charges ?? []).filter((c) => c.deletedAt === null || checkOf(c)?.deletion === "invalid");

  // Fewer RPC calls: Open charges are polled while this screen is open; Revoked ones are checked
  // once when it opens and when the owner presses "Check again"; final states are cached (checkPlan).
  const plan = checkPlan(shown, statusOf);
  const lookUp = useCallback(async (todo: ChargeRecord[]) => {
    try {
      const results = await Promise.all(todo.map(async (c) => [c.reference, await liveVerdict(c)] as const));
      setLive((cur) => ({ ...cur, ...Object.fromEntries(results) }));
      setCheckFailed(false);
      const paid = results.filter(([, v]) => v.state === "paid").map(([r]) => r);
      if (paid.length) {
        // The server checks the chain itself before caching a final state.
        const checked = await checkChargesOnServer(paid);
        setCharges((cur) => (cur ?? []).map((c) => checked.find((x) => x.reference === c.reference)?.charge ?? c));
      }
    } catch {
      setCheckFailed(true);
    }
  }, []);
  const pollKey = plan.poll.map((c) => c.reference).join(",");
  useEffect(() => {
    if (!pollKey) return;
    const todo = plan.poll;
    return startPolling(() => lookUp(todo), 10_000);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pollKey, lookUp]);
  const [revokedRound, setRevokedRound] = useState(0);
  const [checkingRevoked, setCheckingRevoked] = useState(false);
  const onceKey = plan.once.map((c) => c.reference).join(",");
  useEffect(() => {
    if (!onceKey) return;
    let live = true;
    const todo = plan.once;
    // Deferred like a polling tick, so the effect itself sets no state.
    const id = setTimeout(() => void lookUp(todo).finally(() => live && setCheckingRevoked(false)), 0);
    return () => {
      live = false;
      clearTimeout(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onceKey, revokedRound, lookUp]);

  /** Same amount, asset, label and message under a new reference, signed by the owner; the old one stays refused. */
  async function createAgain(c: ChargeRecord) {
    if (!window.confirm(t.charges.createAgainConfirm(amountText(c), c.label || c.message || short(c.reference, 6)))) return;
    setBusy(c.reference);
    setError(null);
    setNotice(null);
    setRecreated(null);
    try {
      const fresh = await registerCharge(session, { reference: Keypair.generate().publicKey.toBase58(), amount: c.amount, mint: c.mint, decimals: c.decimals, label: c.label, message: c.message });
      setCharges((cur) => [fresh, ...(cur ?? [])]);
      setRecreated({ from: c.reference, link: `${window.location.origin}/c/${fresh.reference}` });
    } catch (e) {
      setError(errorText(e, t));
    } finally {
      setBusy(null);
    }
  }

  async function toggleDetails(c: ChargeRecord) {
    if (details === c.reference) {
      setDetails(null);
      return;
    }
    setDetails(c.reference);
    if (!c.final || !hasSignature(c) || finalChecks[c.reference] === "verified" || finalChecks[c.reference] === "checking") return;
    setFinalChecks((cur) => ({ ...cur, [c.reference]: "checking" }));
    const result: FinalCheck = await checkFinal(c).catch(() => "error" as const);
    setFinalChecks((cur) => ({ ...cur, [c.reference]: result }));
  }

  /** "Paid (not verified)" for a cached final state without a signature, or whose transaction does not prove it. */
  const finalUnverified = (c: ChargeRecord) => !!c.final && (!hasSignature(c) || finalChecks[c.reference] === "unverified");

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

  async function act(c: ChargeRecord, action: "revoke" | "delete") {
    setBusy(c.reference);
    setError(null);
    setNotice(null);
    try {
      const updated = await changeCharge(session, c.reference, action);
      setCharges((cur) => (action === "delete" ? (cur ?? []).filter((x) => x.reference !== c.reference) : (cur ?? []).map((x) => (x.reference === c.reference ? updated : x))));
      setNotice(action === "revoke" ? t.charges.revoked : t.charges.removed);
    } catch (e) {
      setError(errorText(e, t));
    } finally {
      setBusy(null);
    }
  }

  const amountText = (c: ChargeRecord) => {
    const symbol = c.mint === null ? "SOL" : c.mint === USDT_MINT.toBase58() ? USDT_SYMBOL : short(c.mint);
    return `${formatUnits(BigInt(c.amount), c.mint === null ? SOL_DECIMALS : c.decimals)} ${symbol}`;
  };
  const date = (sec: number) => new Date(sec * 1000).toLocaleString(lang === "pt" ? "pt-BR" : "en-US");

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
      {checkFailed ? <Notice kind="warning">{t.charges.checkFailed}</Notice> : null}
      {recreated ? (
        <Notice kind="success">
          <span data-testid="charge-recreated">{t.charges.createdAgain}</span>{" "}
          <Mono className="text-xs" data-testid="charge-recreated-link">{recreated.link}</Mono> <CopyButton value={recreated.link} label={t.common.copy} />
        </Notice>
      ) : null}
      {plan.once.length > 0 ? (
        <p className="flex flex-wrap items-center gap-2 text-xs text-text-muted">
          <span data-testid="charges-revoked-note">{t.charges.revokedChecked}</span>
          <Button variant="ghost" onClick={() => {
              setCheckingRevoked(true);
              setRevokedRound((n) => n + 1);
            }} busy={checkingRevoked} data-testid="charges-check-revoked">
            {t.charges.checkAgain}
          </Button>
        </p>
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
            const status = statusOf(c);
            const proof = checkOf(c);
            /** Created by an agent revoked since then: no payer can verify it any more. */
            const agentRevoked = c.createdBy.kind === "agent" && proof?.create === "invalid" && proof.problemCode === "agent-revoked";
            const canCreateAgain = status === "open" && (agentRevoked || proof?.create === "unsigned");
            const v = live[c.reference];
            const invalid = v && v.state !== "unpaid" ? v.invalid : [];
            return (
              <li
                key={c.reference}
                data-testid="charge-row"
                data-reference={c.reference}
                data-status={status}
                data-proof={proof?.create ?? "checking"}
                data-final-check={c.final ? (hasSignature(c) ? (finalChecks[c.reference] ?? "not-opened") : "unverified") : "none"}
              >
                <Card>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="text-lg font-semibold">
                        <Mono>{amountText(c)}</Mono>
                      </p>
                      <p className="text-sm text-text-secondary">
                        {c.label}
                        {c.message ? ` · ${c.message}` : ""}
                      </p>
                      <p className="text-xs text-text-muted">
                        {date(c.createdAt)} · {c.createdBy.kind === "owner"
                          ? t.charges.byYou
                          : agentNames.get(c.createdBy.agent)
                            ? <span data-testid="charge-agent-name">{t.charges.byNamedAgent(agentNames.get(c.createdBy.agent)!, short(c.createdBy.agent))}</span>
                            : t.charges.byAgent(short(c.createdBy.agent))}
                      </p>
                    </div>
                    <span className="rounded-sm bg-bg-base px-2 py-1 text-xs font-semibold" data-testid="charge-status">
                      {agentRevoked && status === "open" ? t.charges.blockedAgentRevoked : finalUnverified(c) ? t.charges.paidUnverified : t.charges.status[status]}
                    </span>
                  </div>
                  {agentRevoked ? (
                    <div className="mt-2">
                      <Notice kind="error">
                        <span data-testid="charge-agent-revoked">
                          <strong>{t.charges.blockedAgentRevoked}.</strong> {t.charges.blockedAgentRevokedText}
                        </span>
                      </Notice>
                    </div>
                  ) : proof?.create === "invalid" ? (
                    <div className="mt-2">
                      <Notice kind="error">
                        <span data-testid="charge-record-invalid">
                          <strong>{t.common.recordInvalid}.</strong> {t.charges.recordInvalidOwner}
                        </span>
                      </Notice>
                    </div>
                  ) : proof?.create === "unsigned" ? (
                    <div className="mt-2">
                      <Notice kind="error">
                        <span data-testid="charge-record-unsigned">
                          <strong>{t.common.recordUnsigned}.</strong> {t.charges.recordUnsignedOwner}
                        </span>
                      </Notice>
                    </div>
                  ) : null}
                  {proof?.revocation === "invalid" ? (
                    <div className="mt-2">
                      <Notice kind="warning">
                        <span data-testid="charge-revocation-invalid">{t.charges.revocationInvalid}</span>
                      </Notice>
                    </div>
                  ) : null}
                  {proof?.deletion === "invalid" ? (
                    <div className="mt-2">
                      <Notice kind="warning">
                        <span data-testid="charge-removal-invalid">{t.charges.removalInvalid}</span>
                      </Notice>
                    </div>
                  ) : null}
                  {c.final && hasSignature(c) ? (
                    <p className="mt-2 text-sm">
                      <TxLink signature={c.final.signature} />
                      {c.final.payments > 1 ? <span className="block text-xs text-text-muted" data-testid="charge-payments">{t.charges.payments(c.final.payments)}</span> : null}
                    </p>
                  ) : null}
                  {invalid.length > 0 ? (
                    <div className="mt-2">
                      <Notice kind="warning">
                        <span data-testid="charge-invalid">{t.charges.invalid(invalid.length)}</span> <TxLink signature={invalid[0]!} />
                      </Notice>
                    </div>
                  ) : null}
                  <div className="mt-3 flex flex-wrap gap-2">
                    {canCreateAgain ? (
                      <Button onClick={() => createAgain(c)} busy={busy === c.reference} disabled={busy !== null} data-testid="charge-create-again">
                        {t.charges.createAgain}
                      </Button>
                    ) : null}
                    {status === "open" ? (
                      <Button variant="secondary" onClick={() => act(c, "revoke")} busy={busy === c.reference} disabled={busy !== null} data-testid="charge-revoke">
                        {t.charges.revoke}
                      </Button>
                    ) : (
                      <Button variant="ghost" onClick={() => act(c, "delete")} busy={busy === c.reference} disabled={busy !== null} data-testid="charge-delete">
                        {t.charges.remove}
                      </Button>
                    )}
                    <Button variant="ghost" onClick={() => void toggleDetails(c)} aria-expanded={details === c.reference} data-testid="charge-details-toggle">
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
                        <dt className="text-text-muted">{t.charges.signedAt}</dt>
                        <dd>{date(c.createdAt)}</dd>
                      </div>
                      {c.resignedAt ? (
                        <div>
                          <dt className="text-text-muted">{t.charges.resignedAt}</dt>
                          <dd data-testid="charge-resigned-at">{date(c.resignedAt)}</dd>
                        </div>
                      ) : null}
                      {c.final ? (
                        <div>
                          <dt className="text-text-muted">{t.charges.paymentProof}</dt>
                          <dd data-testid="charge-final-check" data-state={hasSignature(c) ? (finalChecks[c.reference] ?? "checking") : "unverified"}>
                            {!hasSignature(c)
                              ? t.charges.finalNoSignature
                              : finalChecks[c.reference] === "verified"
                                ? t.charges.finalVerified
                                : finalChecks[c.reference] === "unverified"
                                  ? t.charges.finalUnverified
                                  : finalChecks[c.reference] === "error"
                                    ? t.charges.finalCheckFailed
                                    : t.charges.finalChecking}
                          </dd>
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
