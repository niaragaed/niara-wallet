"use client";

import { useEffect, useMemo, useState } from "react";
import { Bot, ShieldAlert } from "lucide-react";
import { SOL_DECIMALS, USDT_MINT, USDT_SYMBOL } from "@/lib/config";
import { aliasesOf, connection, fetchMint } from "@/lib/chain";
import { decodeAgentPolicy } from "@/lib/accounts";
import { ApprovalError, decodeProposal, type Proposal } from "@/lib/approval";
import { agentStatusOf, approveBlock, paidSignatureOf, referenceMisused, type AgentStatus, type RefState } from "@/lib/approval-gate";
import { expectedForTransfer, verifyPayment } from "@/lib/payment-proof";
import { errorText } from "@/lib/error-text";
import { PROGRAM_ID, agentPda } from "@/lib/niara";
import { NeedsApproval, runOwnerAction, tokenTransferPlan } from "@/lib/owner";
import { formatUnits } from "@/lib/units";
import type { Session } from "@/lib/session";
import type { PublicKey } from "@solana/web3.js";
import { useI18n } from "./providers";
import { CosignPanel, ShareLink } from "./share";
import { Button, Card, Mono, Notice, PageTitle, Row, TxLink, short } from "./ui";

export function ApproveScreen({ session, encoded }: { session: Session; encoded: string | null }) {
  const { t, lang } = useI18n();
  // Read once when the page opens; the link's expiry is checked against it.
  const [openedAt] = useState(() => Math.floor(Date.now() / 1000));
  const [agentStatus, setAgentStatus] = useState<AgentStatus | null>(null);
  const [decimals, setDecimals] = useState<number | null>(null);
  const [recipientAlias, setRecipientAlias] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ kind: "approved"; sig: string } | { kind: "declined" } | null>(null);
  const [pending, setPending] = useState<NeedsApproval | null>(null);
  const [recheck, setRecheck] = useState(0);

  const { proposal, linkError } = useMemo((): { proposal: Proposal | null; linkError: string | null } => {
    if (!encoded) return { proposal: null, linkError: t.approve.noLink };
    try {
      const p = decodeProposal(encoded, openedAt);
      if (!p.wallet.equals(session.wallet)) return { proposal: null, linkError: t.approve.wrongWallet };
      return { proposal: p, linkError: null };
    } catch (e) {
      return { proposal: null, linkError: e instanceof ApprovalError ? e.message : t.approve.noLink };
    }
  }, [encoded, openedAt, session.wallet, t]);

  // The payment reference (an account of the execute transaction): the chain says whether it was already paid.
  const reference = useMemo(() => {
    const a = proposal?.action;
    return a && a.kind !== "updateAgentLimits" ? a.reference ?? null : null;
  }, [proposal]);
  const isTransfer = proposal ? proposal.action.kind !== "updateAgentLimits" : false;
  // The answer is stored with the lookup it belongs to, so a retry (or another request) reads as "checking" until it answers.
  const lookupKey = `${reference?.toBase58() ?? ""}:${recheck}`;
  const [lookup, setLookup] = useState<{ key: string; value: RefState } | null>(null);
  const looked: RefState = lookup && lookup.key === lookupKey ? lookup.value : { kind: "checking" };
  const ref: RefState = !proposal ? { kind: "checking" } : !isTransfer ? { kind: "na" } : !reference ? { kind: "none" } : looked;

  useEffect(() => {
    if (!reference) return;
    let live = true;
    const a = proposal!.action;
    (async () => {
      if (a.kind === "updateAgentLimits") throw new Error("not a transfer");
      const tokenProgram = a.kind === "transferToken" ? (await fetchMint(a.mint)).tokenProgram : null;
      return verifyPayment(connection(), expectedForTransfer(a, tokenProgram)!);
    })().then(
      (r) => live && setLookup({ key: lookupKey, value: { kind: "result", ...r } }),
      () => live && setLookup({ key: lookupKey, value: { kind: "error" } }), // fail closed: Approve stays off
    );
    return () => {
      live = false;
    };
  }, [reference, lookupKey, proposal]);

  useEffect(() => {
    if (!proposal) return;
    let live = true;
    (async () => {
      const info = await connection().getAccountInfo(agentPda(session.wallet, proposal.agent));
      const status = agentStatusOf(info && info.owner.equals(PROGRAM_ID) ? decodeAgentPolicy(info.data) : null, Math.floor(Date.now() / 1000));
      if (live) setAgentStatus(status);
      const a = proposal.action;
      if (a.kind === "transferToken") {
        const m = await fetchMint(a.mint);
        if (live) setDecimals(m.decimals);
      } else if (a.kind === "transferSol") {
        if (live) setDecimals(SOL_DECIMALS);
      } else if (a.limits.mints[0]) {
        const m = await fetchMint(a.limits.mints[0].mint);
        if (live) setDecimals(m.decimals);
      }
      if (a.kind !== "updateAgentLimits") {
        const al = await aliasesOf(a.recipient).catch(() => []);
        if (live) setRecipientAlias(al[0]?.handle ?? null);
      }
    })().catch((e) => live && setError(errorText(e, t)));
    return () => {
      live = false;
    };
  }, [proposal, session.wallet, t]);

  const symbol = (mint: PublicKey) => (mint.equals(USDT_MINT) ? USDT_SYMBOL : short(mint.toBase58()));
  const date = (sec: bigint) => new Date(Number(sec) * 1000).toLocaleString(lang === "pt" ? "pt-BR" : "en-US");

  async function approve() {
    if (!proposal) return;
    setBusy(true);
    setError(null);
    try {
      const a = proposal.action;
      let sig: string;
      if (a.kind === "transferToken") {
        const plan = await tokenTransferPlan(session.wallet, a.recipient, a.mint);
        sig = await runOwnerAction(session, a, { accounts: plan.accounts, before: plan.before });
      } else {
        sig = await runOwnerAction(session, a);
      }
      setResult({ kind: "approved", sig });
      if (reference) {
        // Best effort: lets /a/<id> answer "already paid" without an RPC call. The chain stays the source of truth.
        fetch("/api/short/used", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ a: encoded }),
        }).catch(() => {});
      }
    } catch (e) {
      if (e instanceof NeedsApproval) {
        // Carry the agent's note so the next device sees who asked.
        e.request.note = `${t.approve.askedBy}: ${proposal.agent.toBase58()}${proposal.note ? ` — ${proposal.note}` : ""}`.slice(0, 140);
        setPending(e);
      } else setError(errorText(e, t));
    } finally {
      setBusy(false);
    }
  }

  if (linkError) {
    return (
      <div className="mx-auto max-w-xl">
        <PageTitle>{t.approve.title}</PageTitle>
        <Notice kind="error">
          <span data-testid="approve-error">{linkError}</span>
        </Notice>
      </div>
    );
  }
  if (!proposal) return <p className="text-sm">{t.common.loading}</p>;

  const a = proposal.action;
  let headline = "";
  if (a.kind === "transferToken" && decimals !== null) {
    headline = t.approve.payTo(`${formatUnits(a.amount, decimals)} ${symbol(a.mint)}`, recipientAlias ?? short(a.recipient.toBase58()));
  } else if (a.kind === "transferSol") {
    headline = t.approve.payTo(`${formatUnits(a.lamports, SOL_DECIMALS)} SOL`, recipientAlias ?? short(a.recipient.toBase58()));
  } else if (a.kind === "updateAgentLimits") {
    headline = t.approve.kinds.updateAgentLimits;
  }

  const block = approveBlock({ ref, agent: agentStatus, decimalsReady: decimals !== null });
  const paidSignature = paidSignatureOf(ref);

  const statusNotice: Record<AgentStatus, { kind: "success" | "warning" | "error"; text: string }> = {
    registered: { kind: "success", text: t.approve.agentRegistered },
    revoked: { kind: "error", text: t.approve.agentRevoked },
    expired: { kind: "warning", text: t.approve.agentExpired },
    unknown: { kind: "warning", text: t.approve.agentUnknown },
  };

  return (
    <div className="mx-auto max-w-xl space-y-6">
      <PageTitle sub={t.approve.intro}>{t.approve.title}</PageTitle>

      <Card title={t.approve.whatHappens}>
        <p className="mb-4 text-xl font-semibold text-text-primary" data-testid="approve-headline">
          {headline}
        </p>
        <dl>
          <Row label={t.common.token}>{t.approve.kinds[a.kind]}</Row>
          {a.kind === "transferToken" && decimals !== null ? (
            <Row label={t.common.amount}>
              <Mono data-testid="approve-amount">
                {formatUnits(a.amount, decimals)} {symbol(a.mint)}
              </Mono>
            </Row>
          ) : null}
          {a.kind === "transferSol" ? (
            <Row label={t.common.amount}>
              <Mono data-testid="approve-amount">{formatUnits(a.lamports, SOL_DECIMALS)} SOL</Mono>
            </Row>
          ) : null}
          {a.kind !== "updateAgentLimits" ? (
            <Row label={t.common.recipient}>
              {recipientAlias ? <span className="block font-mono">{recipientAlias}</span> : null}
              <Mono className="text-xs" data-testid="approve-recipient">
                {a.recipient.toBase58()}
              </Mono>
            </Row>
          ) : (
            <Row label={t.approve.newLimits}>
              {a.limits.mints.map((m) => (
                <span key={m.mint.toBase58()} className="block">
                  {t.agents.perPayment}: <Mono>{formatUnits(m.maxPerPayment, decimals ?? 0)} {symbol(m.mint)}</Mono> · {t.agents.dailyCap}:{" "}
                  <Mono>{formatUnits(m.dailyCap, decimals ?? 0)} {symbol(m.mint)}</Mono>
                </span>
              ))}
              <span className="block text-xs text-text-muted">
                {t.agents.recipients}: {a.limits.recipients.length ? a.limits.recipients.map((r) => short(r.toBase58())).join(", ") : t.agents.anyRecipient} ·{" "}
                {t.agents.expiresAt(date(a.limits.expiresAt))}
              </span>
            </Row>
          )}
          {"reference" in a && a.reference ? (
            <Row label={t.common.reference}>
              <Mono className="text-xs">{a.reference.toBase58()}</Mono>
            </Row>
          ) : null}
          <Row label={t.approve.askedBy}>
            <span className="inline-flex items-center gap-1">
              <Bot className="h-4 w-4 text-accent-cyan" aria-hidden="true" />
              <Mono className="text-xs" data-testid="approve-agent">
                {proposal.agent.toBase58()}
              </Mono>
            </span>
          </Row>
          {proposal.note ? <Row label={t.approve.note}>“{proposal.note}”</Row> : null}
          <Row label={t.approve.expires}>{date(proposal.expiresAt)}</Row>
        </dl>

        {agentStatus ? (
          <div className="mt-4" data-testid="approve-agent-status" data-status={agentStatus}>
            <Notice kind={statusNotice[agentStatus].kind}>{statusNotice[agentStatus].text}</Notice>
          </div>
        ) : null}

        <div className="mt-5 space-y-3">
          {error ? <Notice kind="error">{error}</Notice> : null}
          {!result && block === "paid" && paidSignature ? (
            <Notice kind="warning">
              <span data-testid="approve-paid">
                <strong>{t.common.alreadyPaid}.</strong> {t.approve.alreadyPaidText} <TxLink signature={paidSignature} />
              </span>
            </Notice>
          ) : null}
          {!result && block === "agent-revoked" ? (
            <Notice kind="error">
              <span data-testid="approve-agent-blocked">{t.approve.agentRevokedBlocked}</span>
            </Notice>
          ) : null}
          {!result && block === "agent-expired" ? (
            <Notice kind="warning">
              <span data-testid="approve-agent-blocked">{t.approve.agentExpiredBlocked}</span>
            </Notice>
          ) : null}
          {!result && block === "check-failed" ? (
            <Notice kind="error">
              <span data-testid="approve-ref-error">{t.approve.checkFailed}</span>{" "}
              <Button variant="ghost" onClick={() => setRecheck((n) => n + 1)} data-testid="approve-retry">
                {t.approve.checkAgain}
              </Button>
            </Notice>
          ) : null}
          {!result && block === "loading" && ref.kind === "checking" ? <p className="text-sm text-text-muted">{t.approve.checkingPaid}</p> : null}
          {!result && referenceMisused(ref) ? (
            <Notice kind="warning">
              <span data-testid="approve-reference-misused">{t.common.referenceMisused}</span>
            </Notice>
          ) : null}
          {!result && ref.kind === "none" ? (
            <Notice kind="warning">
              <span data-testid="approve-no-reference">{t.approve.noReference}</span>
            </Notice>
          ) : null}
          {result?.kind === "approved" ? (
            <Notice kind="success">
              <span data-testid="approve-done">{t.approve.approved}</span> · <TxLink signature={result.sig} />
            </Notice>
          ) : result?.kind === "declined" ? (
            <Notice>{t.approve.declined}</Notice>
          ) : pending ? (
            <CosignPanel pending={pending} />
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button onClick={approve} busy={busy} disabled={block !== null} data-testid="approve-confirm">
                <ShieldAlert className="h-4 w-4" aria-hidden="true" />
                {busy ? t.common.signing : t.approve.approveButton}
              </Button>
              <Button variant="ghost" onClick={() => setResult({ kind: "declined" })} disabled={busy} data-testid="approve-decline">
                {t.approve.decline}
              </Button>
            </div>
          )}
        </div>
      </Card>

      {!result && !pending ? (
        <Card title={t.approve.shareRequest}>
          <ShareLink url={window.location.href} message={t.approve.title} qr={false} shorten testId="approve-share" />
        </Card>
      ) : null}
    </div>
  );
}
