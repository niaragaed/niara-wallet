"use client";

// /cosign#<request>: a request started on another device of this wallet.
// Shows exactly what will happen and who already approved, re-checks every
// approval locally, then adds this device's approval and either sends the
// transaction or hands the link to the next device.
import { rotateAfterRemoval } from "@/lib/contacts-client";
import { useEffect, useMemo, useState } from "react";
import { ShieldCheck } from "lucide-react";
import type { PublicKey } from "@solana/web3.js";
import { SOL_DECIMALS } from "@/lib/config";
import { formatAmount, formatAsset } from "@/lib/currencies";
import { aliasesOf, configInfo, fetchMint } from "@/lib/chain";
import type { WalletAccount } from "@/lib/accounts";
import { equalBytes, hex } from "@/lib/bytes";
import { CosignError, decodeCosign, type CosignRequest } from "@/lib/cosign";
import { errorText } from "@/lib/error-text";
import { checkCosign, cosign } from "@/lib/owner";
import { connection } from "@/lib/chain";
import { chargeBlock, paidSignatureOf, referenceMisused, type RefState } from "@/lib/approval-gate";
import { expectedForTransfer, verifyPayment } from "@/lib/payment-proof";
import { settlementAuthority, type WalletAction } from "@/lib/niara";
import type { Session } from "@/lib/session";
import Link from "next/link";
import { usePendingSetup } from "@/lib/setup";
import { formatWhen } from "@/lib/display-name";
import { useI18n } from "./providers";
import { CosignPanel } from "./share";
import { Button, Card, Mono, Notice, PageTitle, Row, TxLink, short } from "./ui";
import { AliasWarningNotice } from "./AliasWarning";

/** Decimals of every mint the action mentions (SOL is 9). */
function mintsOf(a: WalletAction): PublicKey[] {
  if (a.kind === "transferToken") return [a.mint];
  if (a.kind === "addAgent" || a.kind === "updateAgentLimits") return a.limits.mints.map((m) => m.mint);
  if (a.kind === "setPolicy") return a.allowances.map((h) => h.mint);
  return [];
}

/** `mint`: the token of an approveDelegation, from the request's accounts (its amount is named in that token). */
export function ActionDetails({ action, wallet, mint }: { action: WalletAction; wallet: WalletAccount | null; mint?: PublicKey | null }) {
  const { t, lang } = useI18n();
  const [decimals, setDecimals] = useState<Map<string, number>>(new Map());
  const [alias, setAlias] = useState<string | null>(null);
  /** The cluster's chain tag, to name an allowlisted settlement authority (approveDelegation). */
  const [chainTag, setChainTag] = useState("");
  useEffect(() => {
    let live = true;
    if (action.kind === "approveDelegation") {
      configInfo()
        .then((c) => live && setChainTag(c.chainTag))
        .catch(() => {});
    }
    Promise.all(mintsOf(action).map(async (m) => [m.toBase58(), (await fetchMint(m)).decimals] as const))
      .then((list) => live && setDecimals(new Map(list)))
      .catch(() => {});
    if (action.kind === "transferSol" || action.kind === "transferToken") {
      aliasesOf(action.recipient)
        .then((al) => live && setAlias(al[0]?.handle ?? null))
        .catch(() => {});
    }
    return () => {
      live = false;
    };
  }, [action]);

  const amount = (m: PublicKey, v: bigint) => {
    const d = decimals.get(m.toBase58());
    return d === undefined ? `${v} (base units) ${short(m.toBase58())}` : formatAsset(v, d, m, lang);
  };
  const deviceName = (pubkey: Uint8Array) => {
    const i = wallet?.passkeys.findIndex((p) => equalBytes(p.pubkey, pubkey)) ?? -1;
    return i >= 0 ? `${t.settings.device(i + 1)} (${short(hex(pubkey), 6)})` : short(hex(pubkey), 6);
  };
  const date = (sec: bigint) => formatWhen(sec, lang);

  const a = action;
  return (
    <dl data-testid="cosign-action" data-kind={a.kind}>
      <Row label={t.cosign.whatHappens}>
        <span className="font-semibold" data-testid="cosign-action-label">
          {t.cosign.actionLabels[a.kind]}
        </span>
      </Row>
      {a.kind === "transferSol" || a.kind === "transferToken" ? (
        <>
          <Row label={t.common.amount}>
            <Mono data-testid="cosign-amount">{a.kind === "transferSol" ? formatAsset(a.lamports, SOL_DECIMALS, null, lang) : amount(a.mint, a.amount)}</Mono>
          </Row>
          <Row label={t.common.recipient}>
            {alias ? <span className="block font-mono">{alias}</span> : null}
            <AliasWarningNotice handle={alias} testId="cosign-alias-warning" />
            <Mono className="text-xs" data-testid="cosign-recipient">
              {a.recipient.toBase58()}
            </Mono>
          </Row>
          {a.reference ? (
            <Row label={t.common.reference}>
              <Mono className="text-xs">{a.reference.toBase58()}</Mono>
            </Row>
          ) : null}
        </>
      ) : null}
      {a.kind === "approve" ? (
        <>
          <Row label={t.cosign.tokenAccount}><Mono className="text-xs">{a.tokenAccount.toBase58()}</Mono></Row>
          <Row label={t.cosign.delegate}><Mono className="text-xs">{a.delegate.toBase58()}</Mono></Row>
          <Row label={t.common.amount}><Mono>{a.amount.toString()} (base units)</Mono></Row>
        </>
      ) : null}
      {a.kind === "approveDelegation" ? (
        <>
          <Row label={t.cosign.delegate}>
            {chainTag ? <span className="block">{settlementAuthority(chainTag, a.delegate)?.name ?? t.allowance.unknownAuthority}</span> : null}
            <Mono className="text-xs" data-testid="cosign-delegate">{a.delegate.toBase58()}</Mono>
          </Row>
          <Row label={t.cosign.tokenAccount}><Mono className="text-xs">{a.tokenAccount.toBase58()}</Mono></Row>
          <Row label={t.common.amount}><Mono data-testid="cosign-amount">{mint ? formatAsset(a.amount, a.decimals, mint, lang) : formatAmount(a.amount, a.decimals, lang)}</Mono></Row>
          <Row label={t.cosign.delegationUntil}><Mono data-testid="cosign-delegation-until">{date(a.expiresAt)}</Mono></Row>
          <Notice kind="warning">{t.cosign.delegationOutside}</Notice>
        </>
      ) : null}
      {a.kind === "revoke" ? <Row label={t.cosign.tokenAccount}><Mono className="text-xs">{a.tokenAccount.toBase58()}</Mono></Row> : null}
      {a.kind === "addPasskey" ? (
        <Row label={t.cosign.newDevice}>
          <Mono className="text-xs" data-testid="cosign-device-key">{hex(a.passkey.pubkey)}</Mono>
        </Row>
      ) : null}
      {a.kind === "removePasskey" ? <Row label={t.cosign.deviceKey}><Mono className="text-xs">{deviceName(a.pubkey)}</Mono></Row> : null}
      {a.kind === "addAgent" || a.kind === "updateAgentLimits" || a.kind === "revokeAgent" ? (
        <Row label={t.cosign.agent}><Mono className="text-xs">{a.agent.toBase58()}</Mono></Row>
      ) : null}
      {a.kind === "addAgent" || a.kind === "updateAgentLimits" ? (
        <Row label={t.cosign.limits}>
          {a.limits.mints.map((m) => (
            <span key={m.mint.toBase58()} className="block">
              {t.agents.perPayment}: <Mono>{amount(m.mint, m.maxPerPayment)}</Mono> · {t.agents.dailyCap}: <Mono>{amount(m.mint, m.dailyCap)}</Mono>
            </span>
          ))}
          <span className="block text-xs text-text-muted">
            {t.agents.recipients}: {a.limits.recipients.length ? a.limits.recipients.map((r) => short(r.toBase58())).join(", ") : t.agents.anyRecipient} ·{" "}
            {t.agents.expiresAt(date(a.limits.expiresAt))}
          </span>
        </Row>
      ) : null}
      {a.kind === "registerAlias" || a.kind === "releaseAlias" ? <Row label={t.cosign.handle}><Mono>{a.handle}</Mono></Row> : null}
      {a.kind === "setPolicy" ? (
        <>
          <Row label={t.cosign.threshold}>
            <Mono data-testid="cosign-threshold">{t.settings.thresholdOf(a.threshold, wallet?.passkeys.length ?? a.threshold)}</Mono>
          </Row>
          <Row label={t.cosign.allowances}>
            <span className="block"><Mono>{formatAsset(a.solDailyAllowance, SOL_DECIMALS, null, lang)}</Mono></span>
            {a.allowances.map((h) => (
              <span key={h.mint.toBase58()} className="block"><Mono>{amount(h.mint, h.amount)}</Mono></span>
            ))}
            <span className="block text-xs text-text-muted">{t.cosign.allowancesNote}</span>
          </Row>
        </>
      ) : null}
    </dl>
  );
}

export function CosignScreen({ session, fragment }: { session: Session; fragment: string }) {
  const { t, lang } = useI18n();
  const [openedAt] = useState(() => Math.floor(Date.now() / 1000));
  const [checked, setChecked] = useState<{ wallet: WalletAccount; required: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ signature: string } | { request: CosignRequest; required: number } | null>(null);
  const setupPending = usePendingSetup(session.wallet) !== null;

  const { req, linkError } = useMemo((): { req: CosignRequest | null; linkError: string | null } => {
    try {
      const r = decodeCosign(fragment);
      if (!r.wallet.equals(session.wallet)) return { req: null, linkError: t.cosign.wrongWallet };
      return { req: r, linkError: null };
    } catch (e) {
      return { req: null, linkError: fragment.replace(/^#/, "") ? (e instanceof Error ? e.message : t.cosign.noLink) : t.cosign.noLink };
    }
  }, [fragment, session.wallet, t]);

  useEffect(() => {
    if (!req) return;
    let live = true;
    checkCosign(req, openedAt)
      .then((c) => live && setChecked(c))
      .catch((e) => live && setError(e instanceof CosignError ? e.message : errorText(e, t)));
    return () => {
      live = false;
    };
  }, [req, openedAt, t]);

  // A transfer with a reference (an agent's request, a charge) may already be paid: the shared rule decides, fail closed.
  const [recheck, setRecheck] = useState(0);
  const reference = req && (req.action.kind === "transferSol" || req.action.kind === "transferToken") ? req.action.reference ?? null : null;
  const lookupKey = `${reference?.toBase58() ?? ""}:${recheck}`;
  const [lookup, setLookup] = useState<{ key: string; value: RefState } | null>(null);
  const ref: RefState = !reference ? { kind: "na" } : lookup && lookup.key === lookupKey ? lookup.value : { kind: "checking" };
  useEffect(() => {
    if (!reference || !req) return;
    const a = req.action;
    if (a.kind !== "transferSol" && a.kind !== "transferToken") return;
    let live = true;
    (async () => {
      const tokenProgram = a.kind === "transferToken" ? (await fetchMint(a.mint)).tokenProgram : null;
      return verifyPayment(connection(), expectedForTransfer(a, tokenProgram)!);
    })().then(
      (v) => live && setLookup({ key: lookupKey, value: { kind: "result", ...v } }),
      () => live && setLookup({ key: lookupKey, value: { kind: "error" } }),
    );
    return () => {
      live = false;
    };
  }, [reference, lookupKey, req]);
  const block = chargeBlock(ref);
  const paidSignature = paidSignatureOf(ref);

  async function approve() {
    if (!req) return;
    setBusy(true);
    setError(null);
    try {
      const r = await cosign(session, req, Math.floor(Date.now() / 1000));
      setResult(r);
      // A removal that this approval completed: re-encrypt the contacts without that device (best
      // effort and never a prompt; otherwise the next open of the contacts does it).
      if ("signature" in r && req.action.kind === "removePasskey") void rotateAfterRemoval(session);
    } catch (e) {
      setError(errorText(e, t));
    } finally {
      setBusy(false);
    }
  }

  if (linkError) {
    return (
      <div className="mx-auto max-w-xl">
        <PageTitle>{t.cosign.title}</PageTitle>
        <Notice kind="error">
          <span data-testid="cosign-error">{linkError}</span>
        </Notice>
      </div>
    );
  }
  if (!req) return <p className="text-sm">{t.common.loading}</p>;

  const mine = req.approvals.some((a) => equalBytes(a.pubkey, session.passkeyPubkey));
  const deviceLabel = (pubkey: Uint8Array) => {
    const i = checked?.wallet.passkeys.findIndex((p) => equalBytes(p.pubkey, pubkey)) ?? -1;
    const name = i >= 0 ? t.settings.device(i + 1) : t.cosign.unknownDevice;
    const me = equalBytes(pubkey, session.passkeyPubkey) ? ` · ${t.settings.thisDevice}` : "";
    return `${name} (${short(hex(pubkey), 6)})${me}`;
  };

  return (
    <div className="mx-auto max-w-xl space-y-6">
      <PageTitle sub={t.cosign.intro}>{t.cosign.title}</PageTitle>
      <Card>
        <ActionDetails action={req.action} wallet={checked?.wallet ?? null} mint={req.accounts.mint ?? null} />
        <dl>
          <Row label={t.cosign.approvedBy}>
            <span data-testid="cosign-approved-by" data-count={req.approvals.length}>
              {req.approvals.length === 0
                ? t.cosign.nobody
                : req.approvals.map((a) => (
                    <span key={hex(a.pubkey)} className="block font-mono text-xs">
                      {deviceLabel(a.pubkey)}
                    </span>
                  ))}
            </span>
          </Row>
          {checked ? (
            <Row label={t.settings.threshold}>
              <span data-testid="cosign-progress">{t.cosign.needs(req.approvals.length, checked.required)}</span>
            </Row>
          ) : null}
          {req.origin ? (
            // W7j: the agent that asked; every device signs it and the network records it with the payment.
            <Row label={t.approve.origin}>
              <span data-testid="cosign-origin" data-origin={req.origin.toBase58()}>
                {t.approve.originAgent}
                <Mono className="block text-xs">{req.origin.toBase58()}</Mono>
              </span>
            </Row>
          ) : null}
          {req.note ? <Row label={t.cosign.note}>“{req.note}”</Row> : null}
          <Row label={t.cosign.expires}>{formatWhen(req.expiresAt, lang)}</Row>
        </dl>

        <div className="mt-5 space-y-3">
          {error ? (
            <Notice kind="error">
              <span data-testid="cosign-error">{error}</span>
            </Notice>
          ) : null}
          {!result && block === "paid" && paidSignature ? (
            <Notice kind="warning">
              <span data-testid="cosign-paid">
                <strong>{t.common.alreadyPaid}.</strong> {t.approve.alreadyPaidText} <TxLink signature={paidSignature} />
              </span>
            </Notice>
          ) : null}
          {!result && referenceMisused(ref) ? <Notice kind="warning">{t.common.referenceMisused}</Notice> : null}
          {!result && block === "check-failed" ? (
            <Notice kind="error">
              <span data-testid="cosign-ref-error">{t.approve.checkFailed}</span>{" "}
              <Button variant="ghost" onClick={() => setRecheck((n) => n + 1)}>
                {t.approve.checkAgain}
              </Button>
            </Notice>
          ) : null}
          {result && "signature" in result ? (
            <>
              <Notice kind="success">
                <span data-testid="cosign-sent">{t.cosign.sent}</span> · <TxLink signature={result.signature} />
              </Notice>
              {setupPending ? (
                <Link href="/setup" data-testid="cosign-back-setup">
                  <Button variant="secondary">{t.setup.continue}</Button>
                </Link>
              ) : null}
            </>
          ) : result ? (
            <>
              <Notice kind="success">{t.cosign.approvedHere}</Notice>
              <CosignPanel pending={result} />
            </>
          ) : mine && checked ? (
            <CosignPanel pending={{ request: req, required: checked.required }} />
          ) : (
            <Button onClick={approve} busy={busy} disabled={!checked || !!error || block !== null} data-testid="cosign-approve">
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              {busy ? t.common.signing : t.cosign.approveButton}
            </Button>
          )}
        </div>
      </Card>
    </div>
  );
}
