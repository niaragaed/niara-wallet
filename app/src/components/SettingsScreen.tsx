"use client";

// Devices (passkeys) of the wallet and its approval policy: how many devices
// protected actions and transfers above the daily allowance need, and the
// daily single-device allowances. Changing the policy needs the current
// threshold of devices.
//
// Removing a device: the open charges it created are first signed again by THIS device (one
// passkey tap at most, then the 12-hour session key), so payers can still verify them once the
// device is gone; only then is the removal sent. If that step fails, nothing is removed.
import { useCallback, useEffect, useState } from "react";
import { MonitorSmartphone, Plus, Trash2 } from "lucide-react";
import { fetchWallet } from "@/lib/chain";
import type { WalletAccount } from "@/lib/accounts";
import { equalBytes, hex } from "@/lib/bytes";
import { errorText } from "@/lib/error-text";
import { MAX_PASSKEYS, type WalletAction } from "@/lib/niara";
import { NeedsApproval, prepareRemoval, runOwnerAction } from "@/lib/owner";
import type { Session } from "@/lib/session";
import { useI18n } from "./providers";
import { PolicyForm, SetupBanner, type SetPolicy } from "./policy";
import { CosignPanel, ShareLink } from "./share";
import { Button, Card, Mono, Notice, PageTitle, TxLink, short } from "./ui";

export function SettingsScreen({ session }: { session: Session }) {
  const { t } = useI18n();
  const [wallet, setWallet] = useState<WalletAccount | null>(null);
  /** Re-mounts the policy form with fresh values after each change. */
  const [version, setVersion] = useState(0);
  const [showJoin, setShowJoin] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ text: string; sig: string } | null>(null);
  const [pending, setPending] = useState<NeedsApproval | null>(null);
  /** Open charges of the removed device signed again by this one (null: not done in this view). */
  const [resigned, setResigned] = useState<number | null>(null);
  const [resigning, setResigning] = useState(false);

  const apply = useCallback((w: WalletAccount | null) => {
    setWallet(w);
    setVersion((v) => v + 1);
  }, []);
  const load = useCallback(async () => apply(await fetchWallet(session.wallet)), [apply, session.wallet]);

  useEffect(() => {
    let live = true;
    fetchWallet(session.wallet)
      .then((w) => live && apply(w))
      .catch((e) => live && setError(errorText(e, t)));
    return () => {
      live = false;
    };
  }, [apply, session.wallet, t]);

  async function run(key: string, action: WalletAction, text: string, removal?: { device: string }) {
    setBusy(key);
    setError(null);
    setDone(null);
    setPending(null);
    try {
      const sig = await runOwnerAction(session, action, { removal });
      setDone({ text, sig });
      await load();
    } catch (e) {
      if (e instanceof NeedsApproval) setPending(e);
      else setError(errorText(e, t));
    } finally {
      setBusy(null);
    }
  }

  /** Signs the device's open charges again with this device (prepareRemoval), then removes it. Never this device. */
  async function removeDevice(pubkey: Uint8Array) {
    if (!window.confirm(t.settings.removeConfirm)) return;
    const key = hex(pubkey);
    setBusy(key);
    setError(null);
    setDone(null);
    setResigned(null);
    let removal: { device: string };
    try {
      setResigning(true);
      const prepared = await prepareRemoval(session, pubkey);
      setResigned(prepared.resigned);
      removal = { device: prepared.device };
    } catch (e) {
      setError(`${t.settings.resignFailed} ${errorText(e, t)}`);
      setBusy(null);
      return;
    } finally {
      setResigning(false);
    }
    await run(key, { kind: "removePasskey", pubkey }, t.settings.removed, removal);
  }

  async function savePolicy(action: SetPolicy) {
    await run("policy", action, t.settings.policySaved);
  }

  if (!wallet) return <p className="text-sm">{error ?? t.common.loading}</p>;
  const joinUrl = `${window.location.origin}/join#w=${session.wallet.toBase58()}`;

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageTitle sub={t.settings.intro}>{t.settings.title}</PageTitle>
      <SetupBanner wallet={session.wallet} />

      {error ? <Notice kind="error">{error}</Notice> : null}
      {done ? (
        <Notice kind="success">
          <span data-testid="settings-done">{done.text}</span> · <TxLink signature={done.sig} />
        </Notice>
      ) : null}
      {pending ? <CosignPanel pending={pending} /> : null}
      {resigning ? <Notice kind="info">{t.settings.resigning}</Notice> : null}
      {resigned !== null && resigned > 0 ? (
        <Notice kind="info">
          <span data-testid="settings-resigned" data-count={resigned}>{t.settings.resigned(resigned)}</span>
        </Notice>
      ) : null}
      {wallet.legacy ? <Notice kind="info">{t.settings.legacy}</Notice> : null}

      <Card title={t.settings.devices}>
        <ul className="space-y-2" data-testid="devices" data-count={wallet.passkeys.length}>
          {wallet.passkeys.map((p, i) => {
            const me = equalBytes(p.pubkey, session.passkeyPubkey);
            return (
              <li key={hex(p.pubkey)} className="flex items-center justify-between gap-3 rounded-md border border-border/60 px-3 py-2">
                <span className="flex min-w-0 items-center gap-2">
                  <MonitorSmartphone className="h-4 w-4 shrink-0 text-accent-cyan" aria-hidden="true" />
                  <span className="text-sm">{t.settings.device(i + 1)}</span>
                  <Mono className="truncate text-xs text-text-muted">{short(hex(p.pubkey), 6)}</Mono>
                  {me ? <span className="text-xs text-positive">({t.settings.thisDevice})</span> : null}
                </span>
                {wallet.passkeys.length > 1 && me ? (
                  <span className="text-xs text-text-muted" data-testid={`device-self-${i + 1}`}>
                    {t.settings.removeSelfBlocked}
                  </span>
                ) : wallet.passkeys.length > 1 ? (
                  <Button
                    variant="ghost"
                    busy={busy === hex(p.pubkey)}
                    disabled={!!busy}
                    onClick={() => void removeDevice(p.pubkey)}
                    data-testid={`device-remove-${i + 1}`}
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                    {t.settings.remove}
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
        <div className="mt-4 space-y-3">
          {wallet.passkeys.length >= MAX_PASSKEYS ? (
            <Notice kind="info">{t.settings.maxDevices(MAX_PASSKEYS)}</Notice>
          ) : showJoin ? (
            <>
              <p className="text-sm text-text-secondary">{t.settings.addDeviceText}</p>
              <ShareLink url={joinUrl} message={t.settings.addDeviceText} testId="join-link" />
            </>
          ) : (
            <Button variant="secondary" onClick={() => setShowJoin(true)} data-testid="add-device">
              <Plus className="h-4 w-4" aria-hidden="true" />
              {t.settings.addDevice}
            </Button>
          )}
        </div>
      </Card>

      <Card title={t.settings.policy}>
        <p className="mb-2 text-sm" data-testid="policy-current">
          {t.settings.current}: {t.policy.nOfM(wallet.approvalThreshold, wallet.passkeys.length)}
        </p>
        <PolicyForm
          key={version}
          wallet={wallet}
          defaultThreshold={wallet.approvalThreshold}
          prefill
          busy={busy === "policy"}
          submitLabel={t.settings.savePolicy}
          onSubmit={savePolicy}
        />
      </Card>
    </div>
  );
}
