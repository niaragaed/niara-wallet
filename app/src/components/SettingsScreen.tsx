"use client";

// Devices (passkeys) of the wallet and its approval policy: how many devices
// protected actions need, and the high-value amounts for SOL and USDT.
import { useCallback, useEffect, useState } from "react";
import { MonitorSmartphone, Plus, Trash2 } from "lucide-react";
import { SOL_DECIMALS, USDT_DECIMALS, USDT_MINT } from "@/lib/config";
import { fetchWallet } from "@/lib/chain";
import type { WalletAccount } from "@/lib/accounts";
import { equalBytes, hex } from "@/lib/bytes";
import { errorText } from "@/lib/error-text";
import { MAX_PASSKEYS, validatePolicy, type HighValue, type WalletAction } from "@/lib/niara";
import { NeedsApproval, runOwnerAction } from "@/lib/owner";
import { formatUnits, toBaseUnits } from "@/lib/units";
import type { Session } from "@/lib/session";
import { useI18n } from "./providers";
import { CosignPanel, ShareLink } from "./share";
import { Button, Card, Field, Input, Mono, Notice, PageTitle, TxLink, short } from "./ui";

/** "" -> null; otherwise a positive amount in base units (throws). */
function optionalAmount(s: string, decimals: number): bigint | null {
  if (s.trim() === "") return null;
  const v = toBaseUnits(s.replace(",", "."), decimals);
  if (v <= 0n) throw new Error("zero");
  return v;
}

export function SettingsScreen({ session }: { session: Session }) {
  const { t } = useI18n();
  const [wallet, setWallet] = useState<WalletAccount | null>(null);
  const [threshold, setThreshold] = useState(1);
  const [solHigh, setSolHigh] = useState("");
  const [usdtHigh, setUsdtHigh] = useState("");
  const [showJoin, setShowJoin] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ text: string; sig: string } | null>(null);
  const [pending, setPending] = useState<NeedsApproval | null>(null);

  const apply = useCallback((w: WalletAccount | null) => {
    setWallet(w);
    if (w) {
      setThreshold(w.approvalThreshold);
      setSolHigh(w.solHighValue === null ? "" : formatUnits(w.solHighValue, SOL_DECIMALS).replace(/,/g, ""));
      const usdt = w.highValues.find((h) => h.mint.equals(USDT_MINT));
      setUsdtHigh(usdt ? formatUnits(usdt.amount, USDT_DECIMALS).replace(/,/g, "") : "");
    }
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

  async function run(key: string, action: WalletAction, text: string) {
    setBusy(key);
    setError(null);
    setDone(null);
    setPending(null);
    try {
      const sig = await runOwnerAction(session, action);
      setDone({ text, sig });
      await load();
    } catch (e) {
      if (e instanceof NeedsApproval) setPending(e);
      else setError(errorText(e, t));
    } finally {
      setBusy(null);
    }
  }

  async function savePolicy() {
    if (!wallet) return;
    let sol: bigint | null;
    let usdt: bigint | null;
    try {
      sol = optionalAmount(solHigh, SOL_DECIMALS);
      usdt = optionalAmount(usdtHigh, USDT_DECIMALS);
    } catch {
      setError(t.settings.invalidAmount);
      return;
    }
    // Keep limits for other mints that were set elsewhere.
    const others = wallet.highValues.filter((h) => !h.mint.equals(USDT_MINT));
    const highValues: HighValue[] = [...(usdt === null ? [] : [{ mint: USDT_MINT, amount: usdt }]), ...others];
    const action = { kind: "setPolicy", threshold, solHighValue: sol, highValues } as const;
    try {
      validatePolicy(wallet.passkeys.length, action);
    } catch (e) {
      setError(errorText(e, t));
      return;
    }
    await run("policy", action, t.settings.policySaved);
  }

  if (!wallet) return <p className="text-sm">{error ?? t.common.loading}</p>;
  const joinUrl = `${window.location.origin}/join#w=${session.wallet.toBase58()}`;
  const others = wallet.highValues.filter((h) => !h.mint.equals(USDT_MINT)).length;

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageTitle sub={t.settings.intro}>{t.settings.title}</PageTitle>

      {error ? <Notice kind="error">{error}</Notice> : null}
      {done ? (
        <Notice kind="success">
          <span data-testid="settings-done">{done.text}</span> · <TxLink signature={done.sig} />
        </Notice>
      ) : null}
      {pending ? <CosignPanel pending={pending} /> : null}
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
                {wallet.passkeys.length > 1 ? (
                  <Button
                    variant="ghost"
                    busy={busy === hex(p.pubkey)}
                    disabled={!!busy}
                    onClick={() => window.confirm(t.settings.removeConfirm) && run(hex(p.pubkey), { kind: "removePasskey", pubkey: p.pubkey }, t.settings.removed)}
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
        <p className="mb-4 text-sm text-text-secondary">{t.settings.policyText}</p>
        <div className="space-y-4">
          <Field label={t.settings.threshold} hint={`${t.settings.current}: ${t.settings.thresholdOf(wallet.approvalThreshold, wallet.passkeys.length)}`}>
            <select
              value={threshold}
              onChange={(e) => setThreshold(Number(e.target.value))}
              className="w-full rounded-md border border-border bg-bg-base px-3 py-2.5 text-text-primary"
              data-testid="policy-threshold"
            >
              {wallet.passkeys.map((_, i) => (
                <option key={i} value={i + 1}>
                  {t.settings.thresholdOf(i + 1, wallet.passkeys.length)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t.settings.highValueUsdt} hint={t.settings.highValueHelp}>
            <Input inputMode="decimal" value={usdtHigh} onChange={(e) => setUsdtHigh(e.target.value)} placeholder="100" data-testid="policy-usdt" />
          </Field>
          <Field label={t.settings.highValueSol} hint={t.settings.highValueHelp}>
            <Input inputMode="decimal" value={solHigh} onChange={(e) => setSolHigh(e.target.value)} placeholder="1" data-testid="policy-sol" />
          </Field>
          {others ? <p className="text-xs text-text-muted">{t.settings.otherHighValues(others)}</p> : null}
          <Button onClick={savePolicy} busy={busy === "policy"} disabled={!!busy} data-testid="policy-save">
            {busy === "policy" ? t.common.signing : t.settings.savePolicy}
          </Button>
        </div>
      </Card>
    </div>
  );
}
