"use client";

// Agents > Agent history (W6f): the owner's configuration events for its agents (created, limits
// changed, renewed, revoked), newest first, each with the Nia-Orb, the agent's short key and the date
// and time in the app's language, whole (it wraps, it is never cut). They used to be Statement rows; the
// Statement is money only now. `reload` changes when the owner just saved or revoked an agent.
import { useEffect, useState } from "react";
import type { PublicKey } from "@solana/web3.js";
import { fetchAgentHistory, type ActivityItem } from "@/lib/activity";
import { formatWhen } from "@/lib/display-name";
import { NiaOrb } from "./icons/NiaOrb";
import { useI18n } from "./providers";
import { Card, short } from "./ui";

export function AgentHistory({ wallet, reload }: { wallet: PublicKey; reload: number }) {
  const { t, lang } = useI18n();
  const [rows, setRows] = useState<Extract<ActivityItem, { type: "agentConfig" }>[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    // The chain needs a moment to show a transaction just confirmed: read again a little later.
    const id = setTimeout(() => {
      fetchAgentHistory(wallet).then(
        (r) => live && (setRows(r), setFailed(false)),
        () => live && setFailed(true),
      );
    }, reload === 0 ? 0 : 1500);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [wallet, reload]);

  return (
    <Card title={t.agents.history}>
      <p className="mb-3 text-sm text-text-secondary">{t.agents.historyIntro}</p>
      {failed && rows === null ? (
        <p className="text-sm text-negative" data-testid="agent-history-error">
          {t.agents.historyFailed}
        </p>
      ) : rows === null ? (
        <p className="text-sm text-text-muted">{t.common.loading}</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-text-muted" data-testid="agent-history-empty">
          {t.agents.historyEmpty}
        </p>
      ) : (
        <ul className="space-y-2" data-testid="agent-history" data-count={rows.length}>
          {rows.map((r, i) => (
            <li key={`${r.signature}-${i}`} className="flex items-center gap-3 rounded-md border border-border/60 px-3 py-2" data-testid="agent-history-item" data-kind={r.kind}>
              <NiaOrb title={t.activity.agent} className="h-9 w-9 shrink-0" data-testid="agent-history-orb" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm text-text-primary" data-testid="agent-history-name">
                  {t.activity.agentConfig[r.kind]}
                  {r.agent ? <span className="text-text-muted"> · {short(r.agent.toBase58())}</span> : null}
                </span>
                <span className="block text-xs text-text-muted" data-testid="agent-history-when">
                  {formatWhen(r.time, lang)}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
