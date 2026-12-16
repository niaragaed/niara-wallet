"use client";

// /approve: an agent's signed request for something its limits do not allow. What the page shows is
// built from the exact bytes the passkey will sign (lib/approval-view.ts): the action is encoded to
// borsh and decoded back, the challenge is recomputed with the wallet's nonce, the expiry and the
// config's chain tag, and Approve stays off when the decoded action is not the proposal or when the
// signed decimals are not the mint's on-chain decimals. The agent's note is shown as unverified text.
import { useEffect, useMemo, useState } from "react";
import { ShieldAlert } from "lucide-react";
import { SOL_DECIMALS } from "@/lib/config";
import { formatAsset } from "@/lib/currencies";
import { aliasesOf, connection, fetchMint } from "@/lib/chain";
import { decodeAgentPolicy } from "@/lib/accounts";
import { buildApprovalView, checkDecimals, mintsOf, type ApprovalView } from "@/lib/approval-view";
import { toBase64Url } from "@/lib/bytes";
import { ApprovalError, decodeProposal, type Proposal } from "@/lib/approval";
import { agentStatusOf, approveBlock, paidSignatureOf, referenceMisused, type AgentStatus, type RefState } from "@/lib/approval-gate";
import { expectedForTransfer, verifyPayment } from "@/lib/payment-proof";
import { errorText } from "@/lib/error-text";
import { PROGRAM_ID, agentPda } from "@/lib/niara";
import { NeedsApproval, OwnerActionError, prepareOwnerAction, runOwnerAction, tokenTransferPlan, type PreparedOwnerAction } from "@/lib/owner";
import type { Session } from "@/lib/session";
import type { PublicKey } from "@solana/web3.js";
import { formatWhen } from "@/lib/display-name";
import { useI18n } from "./providers";
import { NiaOrb } from "./icons/NiaOrb";
import { CosignPanel, ShareLink } from "./share";
import { AliasWarningNotice } from "./AliasWarning";
import { Button, Card, Mono, Notice, PageTitle, Row, TxLink, short } from "./ui";

export function ApproveScreen({ session, encoded }: { session: Session; encoded: string | null }) {
  const { t, lang } = useI18n();
  // Read once when the page opens; the link's expiry is checked against it.
  const [openedAt] = useState(() => Math.floor(Date.now() / 1000));
  const [agentStatus, setAgentStatus] = useState<AgentStatus | null>(null);
  /** Each mint's decimals as read on-chain (base58 -> decimals). */
  const [mintDecimals, setMintDecimals] = useState<Map<string, number>>(new Map());
  /** What the passkey will sign (nonce, expiry, chain tag, challenge) and the view decoded from it. */
  const [signing, setSigning] = useState<{ prepared: PreparedOwnerAction; view: ApprovalView } | null>(null);
  const [planRound, setPlanRound] = useState(0);
  const [refreshed, setRefreshed] = useState(false);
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
      // Every mint's own decimals, read on-chain (an agent-limits change may list several mints).
      const metas = await Promise.all(mintsOf(a).map((m) => fetchMint(m)));
      if (live) setMintDecimals(new Map(metas.map((m) => [m.mint.toBase58(), m.decimals])));
      if (a.kind !== "updateAgentLimits") {
        const al = await aliasesOf(a.recipient).catch(() => []);
        if (live) setRecipientAlias(al[0]?.handle ?? null);
      }
    })().catch((e) => live && setError(errorText(e, t)));
    return () => {
      live = false;
    };
  }, [proposal, session.wallet, t]);

  // The exact request the passkey will sign, rebuilt when the owner must review it again.
  // An agent of this wallet that may act is recorded on-chain as the origin (execute_proposal, W7j): the
  // program checks it is active and the passkey signs it. A key that is not an agent of this wallet is
  // only warned about, and its request runs as the owner's own (no origin). Revoked and expired agents
  // are blocked (approveBlock). So the plan waits for the agent's status.
  const origin = agentStatus === "registered" ? proposal?.agent ?? null : null;
  const statusKnown = agentStatus !== null;
  useEffect(() => {
    if (!proposal || !statusKnown) return;
    let live = true;
    (async () => {
      const prepared = await prepareOwnerAction(session, proposal.action, origin);
      const view = await buildApprovalView(proposal, { wallet: session.wallet, chainTag: prepared.chainTag, nonce: prepared.nonce, expiresAt: prepared.expiresAt, origin: prepared.origin });
      if (live) setSigning({ prepared, view });
    })().catch((e) => live && setError(errorText(e, t)));
    return () => {
      live = false;
    };
  }, [proposal, session, planRound, t, origin, statusKnown]);

  const date = (sec: bigint) => formatWhen(sec, lang);

  async function approve() {
    if (!proposal) return;
    setBusy(true);
    setError(null);
    try {
      if (!signing) return;
      const a = proposal.action;
      const prepared = signing.prepared;
      let sig: string;
      if (a.kind === "transferToken") {
        const plan = await tokenTransferPlan(session.wallet, a.recipient, a.mint);
        sig = await runOwnerAction(session, a, { accounts: plan.accounts, before: plan.before, prepared, origin: prepared.origin });
      } else {
        sig = await runOwnerAction(session, a, { prepared, origin: prepared.origin });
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
      if (e instanceof OwnerActionError && e.code === "stale") {
        // Nothing was sent (the request shown went stale, or another device's action used the nonce
        // first): rebuild what the passkey would sign and let the owner review it again.
        setSigning(null);
        setRefreshed(true);
        setPlanRound((n) => n + 1);
      } else if (e instanceof NeedsApproval) {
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

  // Every line below comes from the action decoded from the signed bytes, never from the agent's JSON.
  const a = signing?.view.action ?? null;
  const decimalsCheck = a ? checkDecimals(a, mintDecimals) : ({ state: "loading" } as const);
  const signed: "ok" | "action-mismatch" | "decimals-mismatch" | null = !signing
    ? null
    : !signing.view.matches || !a
      ? "action-mismatch"
      : decimalsCheck.state === "mismatch"
        ? "decimals-mismatch"
        : "ok";
  const decimalsOf = (mint: PublicKey) => mintDecimals.get(mint.toBase58()) ?? null;
  const amountOf = (mint: PublicKey, units: bigint) => {
    const d = decimalsOf(mint);
    return d === null ? `${units} (${t.common.loading})` : formatAsset(units, d, mint, lang);
  };
  let headline = "";
  if (a?.kind === "transferToken" && decimalsCheck.state === "ok") {
    headline = t.approve.payTo(amountOf(a.mint, a.amount), recipientAlias ?? short(a.recipient.toBase58()));
  } else if (a?.kind === "transferSol") {
    headline = t.approve.payTo(formatAsset(a.lamports, SOL_DECIMALS, null, lang), recipientAlias ?? short(a.recipient.toBase58()));
  } else if (a?.kind === "updateAgentLimits") {
    headline = t.approve.kinds.updateAgentLimits;
  }

  const block = approveBlock({ ref, agent: agentStatus, decimalsReady: decimalsCheck.state !== "loading", signed });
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
        {!signing && !error ? <p className="mb-4 text-sm text-text-muted" data-testid="approve-preparing">{t.approve.preparing}</p> : null}
        <p className="mb-4 text-xl font-semibold text-text-primary" data-testid="approve-headline">
          {headline}
        </p>
        {a && (a.kind === "transferToken" || a.kind === "transferSol" || a.kind === "updateAgentLimits") ? (
          <dl data-testid="approve-decoded" data-kind={a.kind}>
            <Row label={t.common.token}>{t.approve.kinds[a.kind]}</Row>
            <Row label={t.approve.payerWallet}>
              <Mono className="text-xs" data-testid="approve-payer">
                {session.wallet.toBase58()}
              </Mono>
            </Row>
            {a.kind === "transferToken" ? (
              <>
                <Row label={t.common.amount}>
                  <Mono data-testid="approve-amount">{decimalsCheck.state === "ok" ? amountOf(a.mint, a.amount) : `${a.amount}`}</Mono>
                </Row>
                <Row label={t.approve.mint}>
                  <Mono className="text-xs" data-testid="approve-mint">
                    {a.mint.toBase58()}
                  </Mono>
                </Row>
              </>
            ) : null}
            {a.kind === "transferSol" ? (
              <Row label={t.common.amount}>
                <Mono data-testid="approve-amount">{formatAsset(a.lamports, SOL_DECIMALS, null, lang)}</Mono>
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
                  <span key={m.mint.toBase58()} className="mb-1 block" data-testid="approve-limit">
                    <Mono className="block text-xs">{m.mint.toBase58()}</Mono>
                    {t.agents.perPayment}: <Mono>{amountOf(m.mint, m.maxPerPayment)}</Mono> · {t.agents.dailyCap}: <Mono>{amountOf(m.mint, m.dailyCap)}</Mono>
                  </span>
                ))}
                <span className="block text-xs text-text-muted">
                  {t.agents.recipients}:{" "}
                  {a.limits.recipients.length ? a.limits.recipients.map((r) => <Mono key={r.toBase58()} className="block">{r.toBase58()}</Mono>) : t.agents.anyRecipient}
                </span>
                <span className="block text-xs text-text-muted">{t.agents.expiresAt(date(a.limits.expiresAt))}</span>
              </Row>
            )}
            {(a.kind === "transferToken" || a.kind === "transferSol") && a.reference ? (
              <Row label={t.common.reference}>
                <Mono className="text-xs">{a.reference.toBase58()}</Mono>
              </Row>
            ) : null}
            <Row label={t.approve.askedBy}>
              <span className="inline-flex items-center gap-1">
                <NiaOrb title={t.activity.agent} className="h-7 w-7 shrink-0" data-testid="approve-agent-orb" />
                <Mono className="text-xs" data-testid="approve-agent">
                  {proposal.agent.toBase58()}
                </Mono>
              </span>
            </Row>
            {proposal.note ? (
              <Row label={t.approve.note}>
                <span data-testid="approve-note">“{proposal.note}”</span>
              </Row>
            ) : null}
            <Row label={t.approve.linkExpires}>{date(proposal.expiresAt)}</Row>
          </dl>
        ) : null}

        {signing ? (
          <div className="mt-4 rounded-md border border-border/60 p-3" data-testid="approve-signed">
            <p className="text-sm font-semibold">{t.approve.signedTitle}</p>
            <p className="mb-2 text-xs text-text-muted">{t.approve.signedIntro}</p>
            <dl className="text-xs">
              <Row label={t.approve.nonce}>
                <Mono data-testid="approve-nonce">{signing.prepared.nonce.toString()}</Mono>
              </Row>
              <Row label={t.approve.signedExpires}>
                <span data-testid="approve-signed-expires">{date(signing.prepared.expiresAt)}</span>
              </Row>
              <Row label={t.approve.chainTag}>
                <Mono data-testid="approve-chain-tag">{signing.prepared.chainTag}</Mono>
              </Row>
              <Row label={t.approve.origin}>
                <span data-testid="approve-origin" data-origin={signing.prepared.origin?.toBase58() ?? ""}>
                  {signing.prepared.origin ? t.approve.originAgent : t.approve.originNone}
                </span>
              </Row>
              <Row label={t.approve.challenge}>
                <Mono className="break-all" data-testid="approve-challenge">
                  {toBase64Url(signing.view.challenge)}
                </Mono>
              </Row>
            </dl>
          </div>
        ) : null}

        <div className="mt-4">
          <AliasWarningNotice handle={a && a.kind !== "updateAgentLimits" ? recipientAlias : null} testId="approve-alias-warning" />
        </div>
        {agentStatus ? (
          <div className="mt-4" data-testid="approve-agent-status" data-status={agentStatus}>
            <Notice kind={statusNotice[agentStatus].kind}>{statusNotice[agentStatus].text}</Notice>
          </div>
        ) : null}

        <div className="mt-5 space-y-3">
          {error ? (
            <Notice kind="error">
              <span data-testid="approve-problem">{error}</span>
            </Notice>
          ) : null}
          {refreshed && !result ? (
            <Notice kind="info">
              <span data-testid="approve-refreshed">{t.approve.refreshed}</span>
            </Notice>
          ) : null}
          {!result && block === "action-mismatch" ? (
            <Notice kind="error">
              <span data-testid="approve-action-mismatch">{t.approve.actionMismatch}</span>
            </Notice>
          ) : null}
          {!result && block === "decimals-mismatch" && decimalsCheck.state === "mismatch" ? (
            <Notice kind="error">
              <span data-testid="approve-decimals-mismatch">{t.approve.decimalsMismatch(decimalsCheck.mint, decimalsCheck.signed, decimalsCheck.onChain)}</span>
            </Notice>
          ) : null}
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
              <Button onClick={approve} busy={busy} disabled={block !== null || !signing} data-testid="approve-confirm">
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
