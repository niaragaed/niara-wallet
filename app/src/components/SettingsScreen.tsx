"use client";

// Devices (passkeys) of the wallet and its approval policy: how many devices
// protected actions and transfers above the daily allowance need, and the
// daily single-device allowances. Changing the policy needs the current
// threshold of devices.
//
// Removing a device: the open charges it created are first signed again by THIS device (one
// passkey tap at most, then the 12-hour session key), so payers can still verify them once the
// device is gone; only then is the removal sent. If that step fails, nothing is removed.
// Once the removal is confirmed, the end-to-end encrypted contacts get a new key that the removed
// device does not have (contacts-client.ts rotateAfterRemoval; deferred to the next open if needed).
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { History, MonitorSmartphone, Plus, Trash2 } from "lucide-react";
import { connection, fetchWallet } from "@/lib/chain";
import type { DeviceHistoryEntry, WalletAccount } from "@/lib/accounts";
import { deviceHistory } from "@/lib/charge-verify";
import { equalBytes, hex } from "@/lib/bytes";
import { errorText } from "@/lib/error-text";
import { MAX_PASSKEYS, type WalletAction } from "@/lib/niara";
import { NeedsApproval, prepareRemoval, runOwnerAction } from "@/lib/owner";
import { rotateAfterRemoval } from "@/lib/contacts-client";
import type { Session } from "@/lib/session";
import { formatWhen } from "@/lib/display-name";
import { useI18n } from "./providers";
import { AccountHistory } from "./AccountHistory";
import { PolicyForm, SetupBanner, type SetPolicy } from "./policy";
import { CosignPanel, ShareLink } from "./share";
import { Button, Card, Mono, Notice, PageTitle, TxLink, buttonClass, short } from "./ui";

export function SettingsScreen({ session }: { session: Session }) {
  const { t, lang } = useI18n();
  const [wallet, setWallet] = useState<WalletAccount | null>(null);
  /** Re-mounts the policy form with fresh values after each change. */
  const [version, setVersion] = useState(0);
  const [showJoin, setShowJoin] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ text: string; sig: string } | null>(null);
  const [pending, setPending] = useState<NeedsApproval | null>(null);
  const [contactsRotation, setContactsRotation] = useState<"rotated" | "deferred" | "none" | null>(null);
  /** The on-chain device history (spec §7): devices removed from the wallet, with when. */
  const [history, setHistory] = useState<DeviceHistoryEntry[] | null>(null);
  const date = (sec: number) => formatWhen(sec, lang);

  const apply = useCallback(
    (w: WalletAccount | null) => {
      setWallet(w);
      setVersion((v) => v + 1);
      // Only informative here: a malformed or missing history leaves the list empty.
      deviceHistory(connection(), session.wallet)
        .then(setHistory)
        .catch(() => setHistory(null));
    },
    [session.wallet],
  );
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
    setContactsRotation(null);
    try {
      const sig = await runOwnerAction(session, action, { removal });
      setDone({ text, sig });
      if (removal) setContactsRotation(await rotateAfterRemoval(session));
      await load();
    } catch (e) {
      if (e instanceof NeedsApproval) setPending(e);
      else setError(errorText(e, t));
    } finally {
      setBusy(null);
    }
  }

  /** Removes another device of the wallet (prepareRemoval refuses this device). */
  async function removeDevice(pubkey: Uint8Array) {
    if (!window.confirm(t.settings.removeConfirm)) return;
    const key = hex(pubkey);
    setError(null);
    setDone(null);
    let removal: { device: string };
    try {
      removal = await prepareRemoval(session, pubkey);
    } catch (e) {
      setError(errorText(e, t));
      return;
    }
    await run(key, { kind: "removePasskey", pubkey }, t.settings.removed, removal);
  }

  async function savePolicy(action: SetPolicy) {
    await run("policy", action, t.settings.policySaved);
  }

  if (!wallet) return <p className="text-sm">{error ?? t.common.loading}</p>;
  const removed = (history ?? []).filter((d) => d.removedAt > 0).sort((a, b) => b.removedAt - a.removedAt);
  // rp: this device's rpId, so the new device's passkey matches the wallet's (T1).
  const joinUrl = `${window.location.origin}/join#w=${session.wallet.toBase58()}&rp=${encodeURIComponent(session.rpId)}`;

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
      {contactsRotation === "rotated" || contactsRotation === "deferred" ? (
        <Notice kind="info">
          <span data-testid="settings-contacts-rotation" data-result={contactsRotation}>
            {contactsRotation === "rotated" ? t.contacts.rotated : t.settings.contactsRotationDeferred}
          </span>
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

      {removed.length ? (
        <Card title={t.settings.history}>
          <p className="mb-3 text-sm text-text-secondary">{t.settings.historyIntro}</p>
          <ul className="space-y-2" data-testid="removed-devices" data-count={removed.length}>
            {removed.map((d) => (
              <li key={`${hex(d.pubkey)}:${d.removedAt}`} className="flex flex-wrap items-center gap-2 rounded-md border border-border/60 px-3 py-2 text-xs text-text-muted">
                <History className="h-4 w-4 shrink-0 text-text-muted" aria-hidden="true" />
                <Mono className="text-xs">{short(hex(d.pubkey), 6)}</Mono>
                <span>{d.addedAt ? t.settings.historyAdded(date(d.addedAt)) : t.settings.historyBefore}</span>
                <span>· {t.settings.historyRemoved(date(d.removedAt))}</span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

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

      <Card title={t.allowance.open}>
        <p className="mb-3 text-sm text-text-secondary">{t.allowance.settingsIntro}</p>
        <Link href="/allowance" className={buttonClass("secondary")} data-testid="allowance-link">
          {t.allowance.open}
        </Link>
      </Card>

      <AccountHistory key={version} wallet={session.wallet} />
    </div>
  );
}
