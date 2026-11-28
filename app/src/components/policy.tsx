"use client";

// The approval policy form, used at wallet setup and in Settings: how many
// devices protected actions and transfers above the daily allowance need, and
// the daily single-device allowance per asset (typed by the user, no default).
import { useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import Link from "next/link";
import { SOL_DECIMALS, USDT_DECIMALS, USDT_MINT } from "@/lib/config";
import type { WalletAccount } from "@/lib/accounts";
import { fetchWallet } from "@/lib/chain";
import { validatePolicy, type DailyAllowance, type WalletAction } from "@/lib/niara";
import { usePendingSetup } from "@/lib/setup";
import { formatUnits, toBaseUnits } from "@/lib/units";
import type { PublicKey } from "@solana/web3.js";
import { useI18n } from "./providers";
import { Button, Field, Input, Notice } from "./ui";

const plain = (v: bigint, d: number) => formatUnits(v, d).replace(/,/g, "");

/** "" -> null; otherwise an amount >= 0 in base units (throws). */
function amount(s: string, decimals: number): bigint | null {
  if (s.trim() === "") return null;
  return toBaseUnits(s.replace(",", "."), decimals);
}

export type SetPolicy = Extract<WalletAction, { kind: "setPolicy" }>;

export function PolicyForm({
  wallet,
  defaultThreshold,
  prefill,
  busy,
  submitLabel,
  onSubmit,
}: {
  wallet: WalletAccount;
  defaultThreshold: number;
  /** Start from the wallet's current allowances (Settings) or empty (setup). */
  prefill: boolean;
  busy: boolean;
  submitLabel: string;
  onSubmit: (action: SetPolicy) => void;
}) {
  const { t } = useI18n();
  const current = wallet.allowances.find((a) => a.mint.equals(USDT_MINT));
  const [threshold, setThreshold] = useState(defaultThreshold);
  const [usdt, setUsdt] = useState(prefill && wallet.approvalThreshold > 1 ? plain(current?.amount ?? 0n, USDT_DECIMALS) : "");
  const [sol, setSol] = useState(prefill && wallet.approvalThreshold > 1 ? plain(wallet.solDailyAllowance, SOL_DECIMALS) : "");
  const [error, setError] = useState<string | null>(null);
  const devices = wallet.passkeys.length;
  const others = wallet.allowances.filter((a) => !a.mint.equals(USDT_MINT));

  let usdtV: bigint | null = null;
  let solV: bigint | null = null;
  try {
    usdtV = amount(usdt, USDT_DECIMALS);
    solV = amount(sol, SOL_DECIMALS);
  } catch {
    // shown on submit
  }

  function submit() {
    setError(null);
    let u: bigint | null;
    let s: bigint | null;
    try {
      u = amount(usdt, USDT_DECIMALS);
      s = amount(sol, SOL_DECIMALS);
    } catch {
      return setError(t.policy.invalidAmount);
    }
    if (threshold > 1 && (u === null || s === null)) return setError(t.policy.typeAllowances);
    const allowances: DailyAllowance[] = [
      ...(u ? [{ mint: USDT_MINT, amount: u }] : []),
      ...others.map((a) => ({ mint: a.mint, amount: a.amount })),
    ];
    const action: SetPolicy = { kind: "setPolicy", threshold, solDailyAllowance: s ?? 0n, allowances };
    try {
      validatePolicy(devices, action);
    } catch (e) {
      return setError(e instanceof Error ? e.message : t.errors.generic);
    }
    onSubmit(action);
  }

  return (
    <div className="space-y-4">
      <Field label={t.policy.devicesRequired}>
        <select
          value={threshold}
          onChange={(e) => setThreshold(Number(e.target.value))}
          className="w-full rounded-md border border-border bg-bg-base px-3 py-2.5 text-text-primary"
          data-testid="policy-threshold"
        >
          {Array.from({ length: devices }, (_, i) => (
            <option key={i} value={i + 1}>
              {t.policy.nOfM(i + 1, devices)}
            </option>
          ))}
        </select>
      </Field>

      {threshold > 1 ? (
        <>
          <Field label={t.policy.allowanceUsdt} hint={t.policy.allowanceHelp}>
            <Input inputMode="decimal" value={usdt} onChange={(e) => setUsdt(e.target.value)} placeholder="" data-testid="policy-usdt" />
          </Field>
          <Field label={t.policy.allowanceSol} hint={t.policy.allowanceHelp}>
            <Input inputMode="decimal" value={sol} onChange={(e) => setSol(e.target.value)} placeholder="" data-testid="policy-sol" />
          </Field>
          {others.length ? <p className="text-xs text-text-muted">{t.policy.otherAllowances(others.length)}</p> : null}
        </>
      ) : null}

      <Notice kind="info">
        <span data-testid="policy-rule">
          {threshold > 1
            ? t.policy.rule(
                usdtV === null ? "…" : formatUnits(usdtV, USDT_DECIMALS),
                solV === null ? "…" : formatUnits(solV, SOL_DECIMALS),
                threshold,
              )
            : t.policy.oneDevice}
        </span>
        {threshold > 1 ? <span className="mt-1 block text-xs">{t.policy.protectedNote(threshold)}</span> : null}
      </Notice>
      {threshold > 1 && threshold === devices ? (
        <Notice kind="warning">
          <span data-testid="policy-warning">{t.policy.allDevicesWarning(threshold)}</span>
        </Notice>
      ) : null}

      {error ? <Notice kind="error">{error}</Notice> : null}
      <Button onClick={submit} busy={busy} disabled={busy} data-testid="policy-save">
        {busy ? t.common.signing : submitLabel}
      </Button>
    </div>
  );
}

/** Shown while a multi-device setup started at creation is not finished. */
export function SetupBanner({ wallet }: { wallet: PublicKey }) {
  const { t } = useI18n();
  const devices = usePendingSetup(wallet);
  const [threshold, setThreshold] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    fetchWallet(wallet)
      .then((w) => live && setThreshold(w?.approvalThreshold ?? 1))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [wallet]);
  if (!devices || threshold === null || threshold > 1) return null;
  return (
    <div data-testid="setup-banner">
      <Notice kind="warning">
        <span className="flex flex-wrap items-center gap-2">
          <AlertTriangle className="h-4 w-4" aria-hidden="true" />
          <strong>{t.setup.stillOneDevice}</strong> {t.setup.stillOneDeviceText(devices)}
          <Link href="/setup" className="text-accent-cyan underline" data-testid="setup-continue">
            {t.setup.continue}
          </Link>
        </span>
      </Notice>
    </div>
  );
}
