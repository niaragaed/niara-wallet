"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import { Fingerprint, KeyRound, ShieldCheck } from "lucide-react";
import { CONFIGURED_ORIGINS, rpIdForHost } from "@/lib/config";
import { defaultCurrency } from "@/lib/currencies";
import { fetchMint, fetchWallet, relay, relayerPubkey, resolveAlias } from "@/lib/chain";
import { aliasWarning } from "@/lib/alias-warning";
import { equalBytes } from "@/lib/bytes";
import { errorText } from "@/lib/error-text";
import { createWalletIx, normalizeHandle, walletPda } from "@/lib/niara";
import { createPasskey, getAssertion, recoverPasskeyCandidates } from "@/lib/passkey";
import { runOwnerAction } from "@/lib/owner";
import type { Session } from "@/lib/session";
import { createAtaIdempotentIx } from "@/lib/spl";
import { useI18n, useSession } from "./providers";
import { useRouter } from "next/navigation";
import { saveSetup } from "@/lib/setup";
import { Button, Card, Field, Input, Mono, Notice, TxLink } from "./ui";

type Step = "intro" | "passkey" | "wallet" | "alias" | "done";

const noSubscribe = () => () => {};

/** The page's origin and the WebAuthn rpId it maps to ("" on the server). */
function useHost(): { rpId: string | null; origin: string; supported: boolean } {
  const origin = useSyncExternalStore(noSubscribe, () => window.location.origin, () => "");
  return useMemo(() => {
    if (!origin) return { rpId: null, origin, supported: true };
    return {
      rpId: rpIdForHost(new URL(origin).hostname),
      origin,
      supported: (CONFIGURED_ORIGINS as readonly string[]).includes(origin),
    };
  }, [origin]);
}

export function HostWarning() {
  const { t } = useI18n();
  const host = useHost();
  if (!host.origin || host.supported) return null;
  return (
    <Notice kind="warning">
      <strong>{t.host.unsupportedTitle}.</strong> {t.host.unsupportedText(host.origin)}
    </Notice>
  );
}

export function Onboarding() {
  const { t } = useI18n();
  const { setSession } = useSession();
  const host = useHost();
  const [step, setStep] = useState<Step>("intro");
  const [mode, setMode] = useState<"create" | "signin" | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Session | null>(null);
  const [walletSig, setWalletSig] = useState<string | null>(null);
  const [alias, setAlias] = useState("");
  const [aliasSig, setAliasSig] = useState<string | null>(null);
  /** Devices that will approve protected actions (1 = this one only). */
  const [devices, setDevices] = useState(1);
  const router = useRouter();

  /** Leaves onboarding: home, or the multi-device setup if more than 1 device was chosen. */
  function finish(s: Session) {
    setSession(s);
    if (devices > 1) router.push("/setup");
  }

  const canUsePasskeys = host.rpId !== null && host.supported;

  async function create() {
    if (!host.rpId) return;
    setBusy(true);
    setError(null);
    try {
      setStep("passkey");
      const pk = await createPasskey(host.rpId, name.trim() || t.onboarding.namePlaceholder);
      setStep("wallet");
      const wallet = await walletPda(pk.pubkey);
      const [payer, usdt] = await Promise.all([relayerPubkey(), fetchMint(defaultCurrency().mint)]);
      const sig = await relay([
        await createWalletIx({ payer, passkey: { pubkey: pk.pubkey, credentialIdHash: pk.credentialIdHash } }),
        createAtaIdempotentIx({ payer, owner: wallet, mint: usdt.mint, tokenProgram: usdt.tokenProgram }),
      ]);
      // Kept pending until the payment key step is done or skipped. If the tab
      // closes now, "I already have a wallet" finds it again from the passkey.
      setPending({ wallet, passkeyPubkey: pk.pubkey, credentialId: pk.credentialId, rpId: host.rpId });
      if (devices > 1) saveSetup(wallet, devices);
      setWalletSig(sig);
      setStep("alias");
    } catch (e) {
      setError(errorText(e, t));
      setStep(pending ? "alias" : "intro");
    } finally {
      setBusy(false);
    }
  }

  async function registerAlias() {
    if (!pending) return;
    setError(null);
    let handle: string;
    try {
      handle = normalizeHandle(alias.trim());
    } catch {
      setError(t.onboarding.aliasInvalid);
      return;
    }
    setBusy(true);
    try {
      if (await resolveAlias(handle)) {
        setError(t.onboarding.aliasTaken);
        return;
      }
      setAliasSig(await runOwnerAction(pending, { kind: "registerAlias", handle }));
      setStep("done");
    } catch (e) {
      setError(errorText(e, t));
    } finally {
      setBusy(false);
    }
  }

  async function signIn() {
    if (!host.rpId) return;
    setBusy(true);
    setError(null);
    try {
      const assertion = await getAssertion(host.rpId, crypto.getRandomValues(new Uint8Array(32)));
      for (const candidate of await recoverPasskeyCandidates(assertion)) {
        const wallet = await walletPda(candidate);
        const account = await fetchWallet(wallet);
        if (account?.passkeys.some((p) => equalBytes(p.pubkey, candidate))) {
          setSession({ wallet, passkeyPubkey: candidate, credentialId: assertion.credentialId, rpId: host.rpId });
          return;
        }
      }
      setError(t.onboarding.signInNotFound);
    } catch (e) {
      setError(errorText(e, t));
    } finally {
      setBusy(false);
    }
  }

  const steps: { key: Step; label: string }[] = [
    { key: "passkey", label: t.onboarding.stepPasskey },
    { key: "wallet", label: t.onboarding.stepWallet },
    { key: "alias", label: t.onboarding.stepAlias },
    { key: "done", label: t.onboarding.stepDone },
  ];
  const order: Step[] = ["intro", "passkey", "wallet", "alias", "done"];

  return (
    <div className="mx-auto max-w-xl space-y-6">
      <div className="space-y-3 text-center">
        <h1 className="text-3xl font-semibold sm:text-4xl">{t.onboarding.title}</h1>
        <p className="text-text-secondary">{t.onboarding.subtitle}</p>
      </div>

      <HostWarning />

      {mode === "create" ? (
        <ol className="grid grid-cols-4 gap-2 text-xs" aria-label="progress">
          {steps.map((s) => {
            const reached = order.indexOf(step) >= order.indexOf(s.key);
            return (
              <li key={s.key} className={`border-t-2 pt-2 ${reached ? "border-accent-blue text-text-primary" : "border-border text-text-muted"}`}>
                {s.label}
              </li>
            );
          })}
        </ol>
      ) : null}

      {error ? <Notice kind="error">{error}</Notice> : null}

      {mode === null ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <Button onClick={() => setMode("create")} disabled={!canUsePasskeys} data-testid="start-create">
            <Fingerprint className="h-4 w-4" aria-hidden="true" />
            {t.onboarding.create}
          </Button>
          <Button variant="secondary" onClick={() => setMode("signin")} disabled={!canUsePasskeys} data-testid="start-signin">
            <KeyRound className="h-4 w-4" aria-hidden="true" />
            {t.onboarding.existing}
          </Button>
        </div>
      ) : null}

      {mode === "signin" ? (
        <Card title={t.onboarding.signInTitle}>
          <p className="mb-4 text-sm text-text-secondary">{t.onboarding.signInText}</p>
          <div className="flex gap-2">
            <Button onClick={signIn} busy={busy} data-testid="signin">
              {t.onboarding.signIn}
            </Button>
            <Button variant="ghost" onClick={() => setMode(null)}>
              {t.common.back}
            </Button>
          </div>
        </Card>
      ) : null}

      {mode === "create" && (step === "intro" || step === "passkey" || step === "wallet") ? (
        <Card title={t.onboarding.stepPasskey}>
          <div className="space-y-4">
            <Field label={t.onboarding.nameLabel} hint={t.onboarding.passkeyHelp}>
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t.onboarding.namePlaceholder} maxLength={64} />
            </Field>
            <Field label={t.onboarding.devicesLabel} hint={t.onboarding.devicesHelp}>
              <select
                value={devices}
                onChange={(e) => setDevices(Number(e.target.value))}
                disabled={busy}
                className="w-full rounded-md border border-border bg-bg-base px-3 py-2.5 text-text-primary"
                data-testid="devices-select"
              >
                {[1, 2, 3, 4].map((n) => (
                  <option key={n} value={n}>
                    {t.onboarding.devicesOption(n)}
                  </option>
                ))}
              </select>
            </Field>
            {step === "wallet" ? <Notice>{t.onboarding.creatingWallet}</Notice> : null}
            <p className="flex items-start gap-2 text-xs text-text-muted">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              {t.onboarding.relayerNote}
            </p>
            <div className="flex gap-2">
              <Button onClick={create} busy={busy} data-testid="create-wallet">
                {busy ? (step === "passkey" ? t.common.signing : t.common.sending) : t.onboarding.create}
              </Button>
              {!busy ? (
                <Button variant="ghost" onClick={() => setMode(null)}>
                  {t.common.back}
                </Button>
              ) : null}
            </div>
          </div>
        </Card>
      ) : null}

      {mode === "create" && step === "alias" && pending ? (
        <Card title={t.onboarding.aliasTitle}>
          <div className="space-y-4">
            <Notice kind="success">
              {t.onboarding.walletCreated}: <Mono>{pending.wallet.toBase58()}</Mono>
              {walletSig ? (
                <>
                  {" · "}
                  <TxLink signature={walletSig} />
                </>
              ) : null}
            </Notice>
            <p className="text-sm text-text-secondary">{t.onboarding.aliasText}</p>
            <Field label={t.home.paymentKey}>
              <Input
                value={alias}
                onChange={(e) => setAlias(e.target.value)}
                placeholder={t.onboarding.aliasPlaceholder}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                maxLength={32}
                data-testid="alias-input"
              />
            </Field>
            {(() => {
              const w = aliasWarning(alias);
              // The program refuses these handles (spec §6, A1/A2): the button stays off.
              return w ? (
                <Notice kind="error">
                  <span data-testid="alias-register-warning" data-kind={w.kind}>
                    {w.kind === "domain" ? t.aliasWarning.registerDomain(w.suffix) : t.aliasWarning.registerReserved}
                  </span>
                </Notice>
              ) : null;
            })()}
            <div className="flex flex-wrap gap-2">
              <Button onClick={registerAlias} busy={busy} disabled={alias.trim().length < 3 || !!aliasWarning(alias)} data-testid="alias-register">
                {busy ? t.common.signing : t.onboarding.aliasRegister}
              </Button>
              <Button variant="ghost" onClick={() => finish(pending)} disabled={busy} data-testid="alias-skip">
                {t.onboarding.aliasSkip}
              </Button>
            </div>
          </div>
        </Card>
      ) : null}

      {mode === "create" && step === "done" && pending ? (
        <Card title={t.onboarding.stepDone}>
          <div className="space-y-4">
            {aliasSig ? (
              <Notice kind="success">
                {t.home.paymentKey}: <Mono>{normalizeHandle(alias.trim())}</Mono> · <TxLink signature={aliasSig} />
              </Notice>
            ) : null}
            {devices > 1 ? <Notice kind="warning">{t.setup.stillOneDeviceText(devices)}</Notice> : null}
            <Button onClick={() => finish(pending)} data-testid="go-home">
              {devices > 1 ? t.setup.continue : t.onboarding.goHome}
            </Button>
          </div>
        </Card>
      ) : null}
    </div>
  );
}
