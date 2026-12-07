"use client";

// /sign: the passkey signs one Niara Exchange order intent or cancellation for niaraglobal.com
// (E4b task A, W5 task B; exchange decisions W1, W2, W8). TESTNET ONLY. The protocol is in
// lib/sign-request.ts and the text rules in lib/exchange-sign.ts.
//
// The page runs only as a top-level window: in a frame it renders a refusal and never talks to its
// parent (the server also sends frame-ancestors 'none' and X-Frame-Options: DENY). It signs only a
// text that parses under the engine's spec and rebuilds to the same bytes, for the request's
// `wallet` (the text must name the same one; a device holding another wallet refuses); the screen
// shows the parsed summary and the exact text. Two ways to sign, userVerification "required":
// - this device's passkey (first choice when this device holds the wallet): the session's rpId,
//   allowCredentials = this device's credential, the device still on the wallet;
// - "Use a passkey on another device": allowCredentials empty (the wallet's passkeys are
//   discoverable), so the browser offers its cross-device prompt; the answer is kept only if the
//   credential's id hash is an active device of the wallet on-chain (lib/sign-device.ts).
// Either way the assertion is checked like the program checks it, under the device's on-chain
// public key, before it is sent back.
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { PenLine } from "lucide-react";
import { PublicKey } from "@solana/web3.js";
import { equalBytes, toBase64Url } from "@/lib/bytes";
import { configInfo, connection, fetchMint, fetchWallet } from "@/lib/chain";
import { acceptedRpIds } from "@/lib/config";
import { currencyOfMint, formatAsset } from "@/lib/currencies";
import { fetchDelegations } from "@/lib/delegations";
import { errorText } from "@/lib/error-text";
import { SignTextError, parseSignText, signChallenge, wireSignature, type ParsedIntent, type ParsedText } from "@/lib/exchange-sign";
import { sha256 } from "@/lib/niara";
import { PasskeyError, getAssertion } from "@/lib/passkey";
import type { Session } from "@/lib/session";
import {
  READY_TYPE,
  RESULT_TYPE,
  SIGN_ORIGINS,
  SIGN_PROTOCOL_VERSION,
  echoNonce,
  isSignOrigin,
  parseRedirectRequest,
  parseRequestMessage,
  resultUrl,
  type SignError,
  type SignRequest,
  type SignResult,
} from "@/lib/sign-request";
import { crossDeviceRpIds, signWithAnyDevice } from "@/lib/sign-device";
import { exchangeDelegate, tradingAllowances } from "@/lib/trading-allowance";
import { checkAssertion } from "@/lib/webauthn-check";
import { useI18n, useSession } from "./providers";
import { Button, Card, Mono, Notice, PageTitle, short } from "./ui";

/** How the answer goes back: postMessage to the opener at its exact origin, or a redirect. */
type Channel = { kind: "popup"; origin: string } | { kind: "redirect"; returnUrl: URL };

type Phase =
  | { at: "framed" }
  | { at: "no-opener" }
  | { at: "unanswerable" } // a redirect request whose return_url is not allowlisted
  | { at: "waiting" }
  | { at: "review"; req: SignRequest; parsed: ParsedText; channel: Channel }
  | { at: "done"; outcome: "signed" | Outcome; channel: Channel | null; nonce: string; why?: string };

type Outcome = "rejected" | SignError;

/**
 * Where this window is, read once per page load: inside a frame (refused), opened by a page (popup
 * form), sent here with a request in the fragment (redirect form; "unanswerable" when its
 * return_url is not allowlisted), or none of these. The fragment is frozen at that first read: a
 * page that opened this window can still change its fragment (a same-document navigation), and
 * that must never swap the request under review.
 */
type Where = "server" | "framed" | "redirect" | "unanswerable" | "popup" | "no-opener";
let first: { where: Where; fragment: string } | null = null;
function firstLoad() {
  if (first) return first;
  const fragment = window.location.hash.replace(/^#/, "");
  let where: Where;
  if (window.top !== window.self) where = "framed";
  else {
    const redirect = parseRedirectRequest(fragment);
    if (redirect) where = redirect.returnUrl ? "redirect" : "unanswerable";
    else where = window.opener ? "popup" : "no-opener";
  }
  return (first = { where, fragment });
}
const whereNow = () => firstLoad().where;
const noSubscribe = () => () => {};

const READY_EVERY_MS = 1000;
const READY_FOR_MS = 60_000;

function send(channel: Channel, result: SignResult) {
  if (channel.kind === "popup") {
    // Exact origin only, never "*": the result goes to the page that asked, or nowhere.
    window.opener?.postMessage(result, channel.origin);
  } else {
    window.location.replace(resultUrl(channel.returnUrl, result));
  }
}

/** What a request leads to on this device: review, or an answer at once (nothing to sign). */
function evaluate(req: SignRequest, channel: Channel, session: Session | null): Phase {
  let parsed: ParsedText;
  try {
    parsed = parseSignText(req.kind, req.text);
  } catch (e) {
    return { at: "done", outcome: "invalid_text", channel, nonce: req.nonce, why: e instanceof SignTextError ? e.message : "unreadable" };
  }
  // The request names its wallet; the text must sign for that same one.
  if (parsed.wallet !== req.wallet) return { at: "done", outcome: "invalid_request", channel, nonce: req.nonce };
  // A device that holds another wallet refuses; a device with no wallet may use another device's passkey.
  if (session && session.wallet.toBase58() !== req.wallet) return { at: "done", outcome: "wrong_wallet", channel, nonce: req.nonce };
  return { at: "review", req, parsed, channel };
}

/** The redirect form, read from the URL the window opened with (pure: the answer is sent by an effect). */
function redirectPhase(session: Session | null): Phase {
  const { fragment } = firstLoad();
  const redirect = parseRedirectRequest(fragment)!;
  const channel: Channel = { kind: "redirect", returnUrl: redirect.returnUrl! };
  if (!redirect.request) return { at: "done", outcome: "invalid_request", channel, nonce: echoNonce(new URLSearchParams(fragment).get("nonce")) };
  return evaluate(redirect.request, channel, session);
}

function failure(nonce: string, outcome: Outcome): SignResult {
  return { type: RESULT_TYPE, nonce, ok: false, error: outcome === "rejected" ? "cancelled" : (outcome as SignError) };
}

export function SignScreen() {
  const { t } = useI18n();
  const { ready, session } = useSession();
  const where = useSyncExternalStore(noSubscribe, whereNow, () => "server" as const);
  /** Set once the user acts, or when a popup request arrives; before that the phase is derived. */
  const [acted, setActed] = useState<Phase | null>(null);
  const derived = useMemo<Phase>(() => {
    if (where === "framed" || where === "no-opener" || where === "unanswerable") return { at: where };
    if (where === "redirect" && ready) return redirectPhase(session);
    return { at: "waiting" };
  }, [where, ready, session]);
  const phase = acted ?? derived;

  const finish = useCallback((channel: Channel | null, nonce: string, outcome: Outcome, why?: string) => {
    if (channel) send(channel, failure(nonce, outcome));
    setActed({ at: "done", outcome, channel, nonce, why });
  }, []);

  // A redirect request refused at once (bad text, other wallet, no wallet) is answered at once.
  const answered = useRef(false);
  useEffect(() => {
    if (acted || answered.current || derived.at !== "done" || derived.outcome === "signed" || !derived.channel) return;
    answered.current = true;
    send(derived.channel, failure(derived.nonce, derived.outcome));
  }, [acted, derived]);

  // The popup form: READY to the opener, then one REQUEST from an allowlisted origin.
  const started = useRef(false);
  useEffect(() => {
    if (!ready || started.current || where !== "popup") return;
    started.current = true;
    const opener = window.opener as Window;
    let done = false;
    const onMessage = (e: MessageEvent) => {
      if (done || e.source !== opener || !isSignOrigin(e.origin)) return;
      const req = parseRequestMessage(e.data);
      const channel: Channel = { kind: "popup", origin: e.origin };
      done = true;
      cleanup();
      if (!req) {
        const raw = e.data as { nonce?: unknown } | null;
        return finish(channel, echoNonce(typeof raw === "object" && raw !== null ? raw.nonce : undefined), "invalid_request");
      }
      const next = evaluate(req, channel, session);
      if (next.at === "done" && next.outcome !== "signed") return finish(channel, next.nonce, next.outcome, next.why);
      setActed(next);
    };
    // The browser delivers READY only to the allowlisted origin the opener really is.
    const hello = () => {
      for (const origin of SIGN_ORIGINS) {
        try {
          opener.postMessage({ type: READY_TYPE, version: SIGN_PROTOCOL_VERSION }, origin);
        } catch {
          // the opener went away
        }
      }
    };
    window.addEventListener("message", onMessage);
    hello();
    const timer = window.setInterval(hello, READY_EVERY_MS);
    const stop = window.setTimeout(() => window.clearInterval(timer), READY_FOR_MS);
    function cleanup() {
      window.removeEventListener("message", onMessage);
      window.clearInterval(timer);
      window.clearTimeout(stop);
    }
    return cleanup;
    // Runs once, when the session is known: a later request is never accepted by this window.
  }, [ready, where, session, finish]);

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <PageTitle sub={t.sign.intro}>
        <span className="inline-flex items-center gap-2">
          <PenLine className="h-6 w-6" aria-hidden />
          {t.sign.title}
        </span>
      </PageTitle>
      <Body phase={phase} session={session} finish={finish} setPhase={setActed} />
    </div>
  );
}

function Body({
  phase,
  session,
  finish,
  setPhase,
}: {
  phase: Phase;
  session: Session | null;
  finish: (channel: Channel | null, nonce: string, outcome: Outcome, why?: string) => void;
  setPhase: (p: Phase) => void;
}) {
  const { t } = useI18n();
  switch (phase.at) {
    case "framed":
      return <Notice kind="error">{t.sign.framed}</Notice>;
    case "no-opener":
    case "unanswerable":
      return <Notice kind="info">{t.sign.noOpener}</Notice>;
    case "waiting":
      return (
        <p className="text-sm text-text-secondary" data-testid="sign-waiting">
          {t.sign.waiting}
        </p>
      );
    case "done":
      return <Done phase={phase} />;
    case "review":
      return <Review phase={phase} session={session} finish={finish} setPhase={setPhase} />;
  }
}

function Done({ phase }: { phase: Extract<Phase, { at: "done" }> }) {
  const { t } = useI18n();
  const returning = phase.channel?.kind === "redirect";
  const text: Record<string, string> = {
    signed: t.sign.signed,
    rejected: t.sign.rejected,
    cancelled: t.sign.rejected,
    invalid_request: t.sign.invalidRequest,
    invalid_text: t.sign.invalidText(phase.why ?? "text"),
    wrong_wallet: t.sign.wrongWallet,
    device_removed: t.sign.deviceRemoved,
    unknown_device: t.sign.unknownDevice,
    failed: t.sign.failed(phase.why ?? "failed"),
  };
  return (
    <div className="space-y-2" data-testid="sign-done" data-outcome={phase.outcome}>
      <Notice kind={phase.outcome === "signed" ? "success" : phase.outcome === "rejected" ? "info" : "error"}>{text[phase.outcome]}</Notice>
      {returning && <p className="text-sm text-text-secondary">{t.sign.returning}</p>}
    </div>
  );
}

const nowSec = () => Math.floor(Date.now() / 1000);

function Review({
  phase,
  session,
  finish,
  setPhase,
}: {
  phase: Extract<Phase, { at: "review" }>;
  /** This device's session: null, or for the request's wallet (evaluate refused any other). */
  session: Session | null;
  finish: (channel: Channel | null, nonce: string, outcome: Outcome, why?: string) => void;
  setPhase: (p: Phase) => void;
}) {
  const { t, lang } = useI18n();
  const { req, parsed, channel } = phase;
  const [busy, setBusy] = useState<"here" | "elsewhere" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const origin = channel.kind === "popup" ? channel.origin : channel.returnUrl.origin;
  const wallet = useMemo(() => new PublicKey(req.wallet), [req.wallet]);
  const local = session !== null && session.wallet.equals(wallet) ? session : null;

  /** A dismissed passkey prompt is not an answer: the user may try again or reject. */
  function failed(e: unknown) {
    setError(e instanceof PasskeyError && e.code === "cancelled" ? t.sign.rejected : errorText(e, t));
  }

  async function sign(session: Session) {
    setBusy("here");
    setError(null);
    try {
      // The device must still be on the wallet (a removed passkey's orders are cancelled by the engine).
      const account = await fetchWallet(session.wallet);
      if (!account || !account.passkeys.some((p) => equalBytes(p.pubkey, session.passkeyPubkey))) {
        return finish(channel, req.nonce, "device_removed");
      }
      const challenge = await signChallenge(req.kind, req.text);
      const a = await getAssertion(session.rpId, challenge, session.credentialId);
      const problem = equalBytes(a.credentialId, session.credentialId) ? await checkAssertion(a, session.passkeyPubkey, toBase64Url(challenge)) : "other-request";
      if (problem) return finish(channel, req.nonce, "failed", problem);
      const signature = wireSignature({ publicKey: session.passkeyPubkey, authenticatorData: a.authenticatorData, clientDataJSON: a.clientDataJSON, derSignature: a.signature });
      send(channel, { type: RESULT_TYPE, nonce: req.nonce, ok: true, kind: req.kind, wallet: parsed.wallet, signature });
      setPhase({ at: "done", outcome: "signed", channel, nonce: req.nonce });
    } catch (e) {
      failed(e);
    } finally {
      setBusy(null);
    }
  }

  /** Any discoverable passkey (this device or another); kept only if it is an active device of the wallet. */
  async function signElsewhere() {
    setBusy("elsewhere");
    setError(null);
    try {
      const challenge = await signChallenge(req.kind, req.text);
      const here = window.location.origin;
      const accepted = await configInfo()
        .then((c) => acceptedRpIds(here, c.relyingParties, sha256))
        .catch(() => acceptedRpIds(here, null, sha256));
      const out = await signWithAnyDevice({
        rpIds: crossDeviceRpIds(local?.rpId ?? null, accepted),
        challenge,
        ask: (rpId, c) => getAssertion(rpId, c), // no credential id: allowCredentials empty
        isCancel: (e) => e instanceof PasskeyError && e.code === "cancelled",
        devices: async () => (await fetchWallet(wallet))?.passkeys ?? null,
      });
      if (!out.ok) return out.error === "unknown_device" ? finish(channel, req.nonce, "unknown_device") : finish(channel, req.nonce, "failed", out.why);
      const { device, assertion: a } = out;
      const signature = wireSignature({ publicKey: device.pubkey, authenticatorData: a.authenticatorData, clientDataJSON: a.clientDataJSON, derSignature: a.signature });
      send(channel, { type: RESULT_TYPE, nonce: req.nonce, ok: true, kind: req.kind, wallet: parsed.wallet, signature });
      setPhase({ at: "done", outcome: "signed", channel, nonce: req.nonce });
    } catch (e) {
      failed(e);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-text-secondary" data-testid="sign-origin">
        {t.sign.from(origin)}
      </p>
      <Card title={parsed.kind === "intent" ? t.sign.order : t.sign.cancel}>
        {parsed.kind === "intent" ? <IntentSummary intent={parsed} lang={lang} /> : <CancelSummary nonce={parsed.nonce} wallet={parsed.wallet} />}
      </Card>
      {parsed.kind === "intent" && <AllowanceCheck intent={parsed} wallet={wallet} />}
      <Card title={t.sign.exactText}>
        <pre className="overflow-x-auto whitespace-pre-wrap break-all font-mono text-xs" data-testid="sign-text">
          {req.text}
        </pre>
      </Card>
      {!local && (
        <Notice kind="info">
          <span data-testid="sign-no-local">{t.sign.noLocalWallet(short(req.wallet))}</span>
        </Notice>
      )}
      {error && <Notice kind="error">{error}</Notice>}
      <div className="flex flex-wrap gap-3">
        {local && (
          <Button onClick={() => sign(local)} busy={busy === "here"} disabled={busy !== null} data-testid="sign-confirm">
            {t.sign.signButton}
          </Button>
        )}
        <Button
          variant={local ? "secondary" : "primary"}
          onClick={signElsewhere}
          busy={busy === "elsewhere"}
          disabled={busy !== null}
          data-testid="sign-other-device"
        >
          {t.sign.otherDevice}
        </Button>
        <Button variant="secondary" onClick={() => finish(channel, req.nonce, "rejected")} disabled={busy !== null} data-testid="sign-reject">
          {t.sign.reject}
        </Button>
      </div>
      <p className="text-xs text-text-secondary">{t.sign.otherDeviceHelp}</p>
    </div>
  );
}

function Row({ label, children, testId }: { label: string; children: React.ReactNode; testId?: string }) {
  return (
    <div className="flex flex-col gap-0.5 py-1 sm:flex-row sm:gap-3">
      <dt className="w-44 shrink-0 text-sm text-text-secondary">{label}</dt>
      <dd className="text-sm" data-testid={testId}>
        {children}
      </dd>
    </div>
  );
}

function useDecimals(mints: string[]): Map<string, number> {
  const [decimals, setDecimals] = useState(new Map<string, number>());
  const key = mints.join(",");
  useEffect(() => {
    let live = true;
    Promise.all(
      key.split(",").map(async (m) => {
        try {
          return [m, (await fetchMint(new PublicKey(m))).decimals] as const;
        } catch {
          return null; // shown in base units
        }
      }),
    ).then((found) => {
      if (live) setDecimals(new Map(found.filter((x): x is readonly [string, number] => x !== null)));
    });
    return () => {
      live = false;
    };
  }, [key]);
  return decimals;
}

function IntentSummary({ intent, lang }: { intent: ParsedIntent; lang: "en" | "pt" }) {
  const { t } = useI18n();
  const decimals = useDecimals([intent.asset, intent.paymentAsset]);
  const fmt = (units: bigint, mint: string) => {
    const d = decimals.get(mint);
    return d === undefined ? `${units} (base units) ${mint}` : formatAsset(units, d, mint, lang);
  };
  const total = (intent.quantity / intent.lotSize) * intent.limitPrice;
  return (
    <dl data-testid="sign-summary">
      <Row label={t.sign.side} testId="sign-side">
        {intent.side === "buy" ? t.sign.buy : t.sign.sell}
      </Row>
      <Row label={t.sign.market}>
        <Mono className="break-all">{intent.asset}</Mono> / <Mono className="break-all">{intent.paymentAsset}</Mono>
      </Row>
      <Row label={t.sign.quantity} testId="sign-quantity">
        {fmt(intent.quantity, intent.asset)}
      </Row>
      <Row label={t.sign.limitPrice} testId="sign-price">
        {t.sign.perLot(fmt(intent.limitPrice, intent.paymentAsset), fmt(intent.lotSize, intent.asset))}
      </Row>
      <Row label={intent.side === "buy" ? t.sign.totalBuy : t.sign.totalSell} testId="sign-total">
        {fmt(total, intent.paymentAsset)}
      </Row>
      <Row label={t.sign.timeInForce}>{intent.timeInForce === "GTC" ? t.sign.gtc : t.sign.ioc}</Row>
      {intent.displayQuantity !== null && <Row label={t.sign.display}>{fmt(intent.displayQuantity, intent.asset)}</Row>}
      <Row label={t.sign.expires}>{new Date(intent.expiresAt * 1000).toLocaleString(lang === "pt" ? "pt-BR" : "en-US")}</Row>
      <Row label={t.sign.wallet}>
        <Mono className="break-all">{intent.wallet}</Mono>
      </Row>
      <Row label={t.sign.nonce}>
        <Mono>{intent.nonce}</Mono>
      </Row>
    </dl>
  );
}

function CancelSummary({ nonce, wallet }: { nonce: string; wallet: string }) {
  const { t } = useI18n();
  return (
    <dl data-testid="sign-summary">
      <p className="pb-2 text-sm">{t.sign.cancelWhich}</p>
      <Row label={t.sign.nonce}>
        <Mono>{nonce}</Mono>
      </Row>
      <Row label={t.sign.wallet}>
        <Mono className="break-all">{wallet}</Mono>
      </Row>
    </dl>
  );
}

/**
 * Advisory only: the token the order spends (the payment asset for a buy, the asset for a sell)
 * needs a trading allowance to the Exchange that outlives the order. It never blocks signing.
 */
function AllowanceCheck({ intent, wallet }: { intent: ParsedIntent; wallet: PublicKey }) {
  const { t, lang } = useI18n();
  const [warning, setWarning] = useState<string | null>(null);
  const spent = intent.side === "buy" ? intent.paymentAsset : intent.asset;
  useEffect(() => {
    let live = true;
    (async () => {
      const { chainTag } = await configInfo();
      const delegate = exchangeDelegate(chainTag);
      if (!delegate) return;
      const list = await fetchDelegations(connection(), wallet, chainTag, nowSec());
      const mine = tradingAllowances(list, delegate.address).filter((d) => d.status === "active" && d.record.mint.toBase58() === spent);
      const token = currencyOfMint(spent)?.code ?? short(spent);
      if (!live) return;
      if (mine.length === 0) return setWarning(t.sign.allowanceMissing(token));
      const until = Math.max(...mine.map((d) => d.record.expiresAt));
      if (until < intent.expiresAt) setWarning(t.sign.allowanceShort(token, new Date(until * 1000).toLocaleString(lang === "pt" ? "pt-BR" : "en-US")));
    })().catch(() => {}); // advisory: a read failure shows nothing
    return () => {
      live = false;
    };
  }, [intent.expiresAt, lang, wallet, spent, t]);
  if (!warning) return null;
  return (
    <Notice kind="warning">
      <span data-testid="sign-allowance-warning">
        {warning}{" "}
        <Link href={`/allowance#renew=${spent}`} target="_blank" className="underline">
          {t.sign.allowanceLink}
        </Link>
      </span>
    </Notice>
  );
}
