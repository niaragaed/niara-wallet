"use client";

// /setup: finishes a multi-device wallet chosen at creation. The wallet stays
// a 1-device wallet until the last step sends set_policy.
// 1. add the other devices (each opens /join, then this device approves it);
// 2. type the daily single-device allowance per asset;
// 3. send set_policy (one approval: the threshold is still 1).
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2 } from "lucide-react";
import { fetchWallet } from "@/lib/chain";
import type { WalletAccount } from "@/lib/accounts";
import { errorText } from "@/lib/error-text";
import { MAX_PASSKEYS } from "@/lib/niara";
import { runOwnerAction } from "@/lib/owner";
import { startPolling } from "@/lib/rpc/poll";
import { clearSetup, usePendingSetup } from "@/lib/setup";
import type { Session } from "@/lib/session";
import { PolicyForm, type SetPolicy } from "./policy";
import { useI18n } from "./providers";
import { ShareLink } from "./share";
import { isShortLink } from "@/lib/short-link";
import { Button, Card, Input, Notice, PageTitle, TxLink } from "./ui";

export function SetupScreen({ session }: { session: Session }) {
  const { t } = useI18n();
  const router = useRouter();
  const pending = usePendingSetup(session.wallet);
  const [wallet, setWallet] = useState<WalletAccount | null>(null);
  const [pasted, setPasted] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  // Follow the device count on-chain while devices join.
  useEffect(() => {
    let live = true;
    const stop = startPolling(
      () =>
        fetchWallet(session.wallet).then(
          (w) => {
            if (live) setWallet(w);
          },
          (e) => {
            if (live) setError(errorText(e, t));
          },
        ),
      4000,
    );
    return () => {
      live = false;
      stop();
    };
  }, [session.wallet, t]);

  async function save(action: SetPolicy) {
    setBusy(true);
    setError(null);
    try {
      const sig = await runOwnerAction(session, action);
      clearSetup();
      setDone(sig);
    } catch (e) {
      setError(errorText(e, t));
    } finally {
      setBusy(false);
    }
  }

  function openPasted() {
    const s = pasted.trim();
    try {
      const u = new URL(s);
      if (u.origin !== window.location.origin) throw new Error();
      // A short link: the server redirects it to the /cosign link it stands for.
      if (isShortLink(u.href, window.location.origin)) return window.location.assign(u.href);
      if (u.pathname !== "/cosign" || !u.hash) throw new Error();
      router.push(`/cosign${u.hash}`);
    } catch {
      setError(t.setup.badLink);
    }
  }

  if (done) {
    return (
      <div className="mx-auto max-w-xl space-y-6">
        <PageTitle>{t.setup.title}</PageTitle>
        <Notice kind="success">
          <span data-testid="setup-done">{t.setup.done}</span> · <TxLink signature={done} />
        </Notice>
        <Button onClick={() => router.push("/")}>{t.onboarding.goHome}</Button>
      </div>
    );
  }
  if (!wallet) return <p className="text-sm">{error ?? t.common.loading}</p>;
  if (!pending || wallet.approvalThreshold > 1) {
    return (
      <div className="mx-auto max-w-xl space-y-6">
        <PageTitle>{t.setup.title}</PageTitle>
        <Notice kind="info">{t.setup.nothingPending}</Notice>
      </div>
    );
  }

  const have = wallet.passkeys.length;
  // rp: this device's rpId, so the new device's passkey matches the wallet's (T1).
  const joinUrl = `${window.location.origin}/join#w=${session.wallet.toBase58()}&rp=${encodeURIComponent(session.rpId)}`;
  const enough = have >= pending;

  return (
    <div className="mx-auto max-w-xl space-y-6">
      <PageTitle sub={t.setup.intro(pending)}>{t.setup.title}</PageTitle>
      <Notice kind="warning">
        <strong data-testid="setup-one-device">{t.setup.stillOneDevice}</strong> {t.setup.stillOneDeviceText(pending)}
      </Notice>
      {error ? <Notice kind="error">{error}</Notice> : null}

      <Card title={t.setup.step1(have, pending)}>
        <div className="space-y-4" data-testid="setup-devices" data-have={have} data-need={pending}>
          {enough ? (
            <Notice kind="success">
              <span className="inline-flex items-center gap-1">
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                {t.setup.devicesReady(have)}
              </span>
            </Notice>
          ) : (
            <>
              <p className="text-sm text-text-secondary">{t.setup.addDeviceText}</p>
              <ShareLink url={joinUrl} message={t.settings.addDeviceText} testId="join-link" />
              <p className="text-sm text-text-secondary">{t.setup.pasteText}</p>
              <div className="flex gap-2">
                <Input value={pasted} onChange={(e) => setPasted(e.target.value)} placeholder="http…/cosign#…" className="font-mono text-xs" data-testid="setup-paste" />
                <Button variant="secondary" onClick={openPasted} disabled={!pasted.trim()} data-testid="setup-open">
                  {t.setup.open}
                </Button>
              </div>
            </>
          )}
          {have >= MAX_PASSKEYS && !enough ? <Notice kind="warning">{t.settings.maxDevices(MAX_PASSKEYS)}</Notice> : null}
        </div>
      </Card>

      {enough ? (
        <Card title={t.setup.step2}>
          <PolicyForm wallet={wallet} defaultThreshold={Math.min(pending, have)} prefill={false} busy={busy} submitLabel={t.setup.finish} onSubmit={save} />
        </Card>
      ) : null}

      <Button variant="ghost" onClick={() => clearSetup()} data-testid="setup-cancel">
        {t.setup.cancel}
      </Button>
    </div>
  );
}
