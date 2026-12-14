"use client";

// Settings > Account history: what changed on the wallet that is not a payment, newest first, each row
// with the icon of its kind (key for devices, shield for the approval policy, @ for payment keys, the
// receipt for charges sessions) and the date and time in the app's language, whole (it wraps, it is
// never cut). These rows used to sit in Activity; Activity now lists value movements and agent acts only.
import { useEffect, useState } from "react";
import { AtSign, Handshake, History, KeyRound, ReceiptText, ShieldCheck, Wallet } from "lucide-react";
import type { PublicKey } from "@solana/web3.js";
import { fetchAccountHistory, type ActivityItem } from "@/lib/activity";
import { accountIcon, type AccountIcon } from "@/lib/activity-view";
import { formatWhen } from "@/lib/display-name";
import { useI18n } from "./providers";
import { Card } from "./ui";

const GLYPH: Record<AccountIcon, typeof History> = {
  key: KeyRound,
  shield: ShieldCheck,
  at: AtSign,
  charges: ReceiptText,
  delegation: Handshake,
  wallet: Wallet,
  other: History,
};

export function AccountHistory({ wallet }: { wallet: PublicKey }) {
  const { t, lang } = useI18n();
  const [rows, setRows] = useState<Extract<ActivityItem, { type: "action" | "created" }>[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    fetchAccountHistory(wallet).then(
      (r) => live && setRows(r),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [wallet]);

  return (
    <Card title={t.settings.accountHistory}>
      <p className="mb-3 text-sm text-text-secondary">{t.settings.accountHistoryIntro}</p>
      {failed ? (
        <p className="text-sm text-negative" data-testid="account-history-error">
          {t.settings.accountHistoryFailed}
        </p>
      ) : rows === null ? (
        <p className="text-sm text-text-muted">{t.common.loading}</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-text-muted" data-testid="account-history-empty">
          {t.settings.accountHistoryEmpty}
        </p>
      ) : (
        <ul className="space-y-2" data-testid="account-history" data-count={rows.length}>
          {rows.map((r, i) => {
            const icon = accountIcon(r);
            const Glyph = GLYPH[icon];
            return (
              <li key={`${r.signature}-${i}`} className="flex items-center gap-3 rounded-md border border-border/60 px-3 py-2" data-testid="account-history-item" data-icon={icon} data-kind={r.type === "created" ? "created" : r.kind}>
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-bg-elevated text-accent-cyan">
                  <Glyph className="h-4 w-4" aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm text-text-primary">{r.type === "created" ? t.activity.created : t.activity.actions[r.kind]}</span>
                  <span className="block text-xs text-text-muted" data-testid="account-history-when">
                    {formatWhen(r.time, lang)}
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
