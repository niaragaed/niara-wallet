"use client";

import { useCallback, useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { PublicKey } from "@solana/web3.js";
import { chargeCurrencies, currencyOfCode, currencyOfMint, formatAsset, type CurrencyCode } from "@/lib/currencies";
import { agentsOf, connection, fetchMint, resolveAlias, type AgentEntry } from "@/lib/chain";
import { aliasWarning } from "@/lib/alias-warning";
import { fetchAgentNames, setAgentName } from "@/lib/charges-client";
import { cachedReader } from "@/lib/charge-verify";
import { MAX_AGENT_NAME_LEN, verifiedAgentNames } from "@/lib/agent-names";
import { spentToday } from "@/lib/accounts";
import { errorText } from "@/lib/error-text";
import { normalizeHandle, type AgentLimits } from "@/lib/niara";
import { NeedsApproval, runOwnerAction } from "@/lib/owner";
import { formatUnits, toBaseUnits } from "@/lib/units";
import type { Session } from "@/lib/session";
import { formatWhen } from "@/lib/display-name";
import { useI18n } from "./providers";
import { AgentHistory } from "./AgentHistory";
import { CosignPanel } from "./share";
import { NiaOrb, NiaOrbLarge } from "./icons/NiaOrb";
import { Button, Card, Field, Input, Mono, Notice, PageTitle, SplitKey, TextArea, TxLink, short } from "./ui";

/** The program allows 8; the app offers 4 so the owner transaction stays under 1232 bytes. */
export const MAX_UI_RECIPIENTS = 4;
const EXPIRY_DAYS = [1, 7, 30, 90];

interface FormState {
  editing: PublicKey | null;
  agent: string;
  /** An allowlisted currency, or a custom mint (the policy is per mint, any token). */
  mintChoice: CurrencyCode | "custom";
  customMint: string;
  perPayment: string;
  dailyCap: string;
  recipients: string;
  days: number;
}

const emptyForm: FormState = {
  editing: null,
  agent: "",
  mintChoice: "USDT",
  customMint: "",
  perPayment: "",
  dailyCap: "",
  recipients: "",
  days: 7,
};

function parseKey(s: string): PublicKey | null {
  try {
    const k = new PublicKey(s.trim());
    return k.toBase58() === s.trim() ? k : null;
  } catch {
    return null;
  }
}

export function AgentsScreen({ session }: { session: Session }) {
  const { t, lang } = useI18n();
  const [agents, setAgents] = useState<AgentEntry[] | null>(null);
  const [decimals, setDecimals] = useState<Map<string, number>>(new Map());
  const [form, setForm] = useState<FormState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ text: string; sig: string } | null>(null);
  /** Bumped after the owner saved or revoked an agent: Agent history reads again. */
  const [historyTick, setHistoryTick] = useState(0);
  const [pending, setPending] = useState<NeedsApproval | null>(null);
  /** When the list was read (statuses and today's spending are relative to it). */
  const [now, setNow] = useState(0);
  /** The owner's names for its agents, only those whose signature verifies (lib/agent-names.ts). */
  const [names, setNames] = useState<Map<string, string>>(new Map());
  const [nameDraft, setNameDraft] = useState<Record<string, string>>({});

  useEffect(() => {
    let live = true;
    fetchAgentNames(session, cachedReader(connection())).then(
      (m) => live && setNames(m),
      () => live && setNames(new Map()),
    );
    return () => {
      live = false;
    };
  }, [session]);

  async function saveName(agent: string) {
    setBusy(`name:${agent}`);
    setError(null);
    try {
      const n = await setAgentName(session, agent, nameDraft[agent] ?? names.get(agent) ?? "");
      // Shown only once its signature verifies, like every name read back from the store.
      const ok = await verifiedAgentNames(cachedReader(connection()), session.wallet.toBase58(), [n]);
      setNames((cur) => {
        const m = new Map(cur);
        if (ok.has(agent)) m.set(agent, ok.get(agent)!);
        else m.delete(agent);
        return m;
      });
      setNameDraft((cur) => {
        const d = { ...cur };
        delete d[agent];
        return d;
      });
    } catch (e) {
      setError(errorText(e, t));
    } finally {
      setBusy(null);
    }
  }

  const fetchAgents = useCallback(async () => {
    const list = await agentsOf(session.wallet);
    const d = new Map<string, number>();
    for (const a of list) {
      for (const m of a.policy.mints) {
        const k = m.mint.toBase58();
        if (!d.has(k)) d.set(k, (await fetchMint(m.mint).catch(() => ({ decimals: 0 }))).decimals);
      }
    }
    return { list: list.sort((x, y) => Number(y.policy.expiresAt - x.policy.expiresAt)), decimals: d, now: Math.floor(Date.now() / 1000) };
  }, [session.wallet]);

  const load = useCallback(async () => {
    try {
      const r = await fetchAgents();
      setDecimals(r.decimals);
      setAgents(r.list);
      setNow(r.now);
    } catch (e) {
      setError(errorText(e, t));
    }
  }, [fetchAgents, t]);

  useEffect(() => {
    let live = true;
    fetchAgents().then(
      (r) => {
        if (!live) return;
        setDecimals(r.decimals);
        setAgents(r.list);
        setNow(r.now);
      },
      (e) => live && setError(errorText(e, t)),
    );
    return () => {
      live = false;
    };
  }, [fetchAgents, t]);

  const fmt = (mint: PublicKey, v: bigint) => {
    const d = decimals.get(mint.toBase58());
    return d === undefined ? "…" : formatAsset(v, d, mint, lang);
  };
  const date = (sec: bigint) => formatWhen(sec, lang);

  function edit(a: AgentEntry) {
    const m = a.policy.mints[0]!;
    const d = decimals.get(m.mint.toBase58()) ?? 0;
    const listed = currencyOfMint(m.mint);
    setForm({
      editing: a.policy.agent,
      agent: a.policy.agent.toBase58(),
      mintChoice: listed ? listed.code : "custom",
      customMint: listed ? "" : m.mint.toBase58(),
      perPayment: formatUnits(m.maxPerPayment, d).replace(/,/g, ""),
      dailyCap: formatUnits(m.dailyCap, d).replace(/,/g, ""),
      recipients: a.policy.recipients.map((r) => r.toBase58()).join("\n"),
      days: 7,
    });
    setError(null);
    setDone(null);
  }

  async function save() {
    if (!form) return;
    setError(null);
    setDone(null);
    setPending(null);
    const agent = parseKey(form.agent);
    if (!agent) return setError(t.agents.invalidKey);
    if (!form.editing && !PublicKey.isOnCurve(agent.toBytes())) return setError(t.agents.offCurve);
    const mint = form.mintChoice === "custom" ? parseKey(form.customMint) : (currencyOfCode(form.mintChoice)?.mint ?? null);
    if (!mint) return setError(t.agents.invalidKey);

    setBusy("save");
    try {
      const token = await fetchMint(mint);
      let maxPerPayment: bigint;
      let dailyCap: bigint;
      try {
        maxPerPayment = toBaseUnits(form.perPayment.replace(",", "."), token.decimals);
        dailyCap = toBaseUnits(form.dailyCap.replace(",", "."), token.decimals);
      } catch {
        throw new Error(t.agents.limitsInvalid);
      }
      if (maxPerPayment <= 0n || maxPerPayment > dailyCap) throw new Error(t.agents.limitsInvalid);

      const lines = form.recipients.split(/\s+/).map((l) => l.trim()).filter(Boolean);
      if (lines.length > MAX_UI_RECIPIENTS) throw new Error(t.agents.tooManyRecipients(MAX_UI_RECIPIENTS));
      const recipients: PublicKey[] = [];
      for (const line of lines) {
        const key = parseKey(line);
        if (key) {
          recipients.push(key);
          continue;
        }
        let alias = null;
        try {
          alias = await resolveAlias(normalizeHandle(line.replace(/^@/, "")));
        } catch {
          alias = null;
        }
        if (!alias) throw new Error(t.agents.unknownRecipient(line));
        const w = aliasWarning(alias.handle);
        if (w && !window.confirm(`${line} → ${alias.wallet.toBase58()}\n\n${w.kind === "domain" ? t.aliasWarning.domain(w.suffix) : t.aliasWarning.reserved}\n\n${t.aliasWarning.addAnyway}`)) return;
        recipients.push(alias.wallet);
      }
      const limits: AgentLimits = {
        mints: [{ mint, maxPerPayment, dailyCap }],
        recipients,
        expiresAt: BigInt(Math.floor(Date.now() / 1000) + form.days * 86_400),
      };
      const sig = await runOwnerAction(
        session,
        form.editing ? { kind: "updateAgentLimits", agent, limits } : { kind: "addAgent", agent, limits },
      );
      setDone({ text: t.agents.saved, sig });
      setForm(null);
      await load();
      setHistoryTick((n) => n + 1);
    } catch (e) {
      if (e instanceof NeedsApproval) {
        setPending(e);
        setForm(null);
      } else setError(errorText(e, t));
    } finally {
      setBusy(null);
    }
  }

  async function revoke(agent: PublicKey) {
    if (!window.confirm(t.agents.revokeConfirm)) return;
    setBusy(agent.toBase58());
    setError(null);
    setDone(null);
    setPending(null);
    try {
      const sig = await runOwnerAction(session, { kind: "revokeAgent", agent });
      setDone({ text: t.agents.revoked, sig });
      await load();
      setHistoryTick((n) => n + 1);
    } catch (e) {
      if (e instanceof NeedsApproval) setPending(e);
      else setError(errorText(e, t));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-6">
      <PageTitle sub={t.agents.intro} icon={<NiaOrb title={t.activity.agent} className="h-10 w-10 shrink-0" data-testid="agents-title-orb" />}>{t.agents.title}</PageTitle>
      {pending ? <CosignPanel pending={pending} /> : null}
      <Notice>{t.agents.keyNote}</Notice>
      {error ? <Notice kind="error">{error}</Notice> : null}
      {done ? (
        <Notice kind="success">
          <span data-testid="agent-done">{done.text}</span> · <TxLink signature={done.sig} />
        </Notice>
      ) : null}

      {form ? (
        <Card title={form.editing ? t.agents.update : t.agents.add}>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Field label={t.agents.agentKey}>
                <Input
                  value={form.agent}
                  onChange={(e) => setForm({ ...form, agent: e.target.value })}
                  placeholder={t.agents.agentKeyPlaceholder}
                  disabled={!!form.editing}
                  className="font-mono text-sm"
                  data-testid="agent-key"
                />
              </Field>
            </div>
            <Field label={t.agents.mint}>
              <select
                value={form.mintChoice}
                onChange={(e) => setForm({ ...form, mintChoice: e.target.value as FormState["mintChoice"] })}
                className="w-full rounded-md border border-border bg-bg-base px-3 py-2.5 text-text-primary"
              >
                {chargeCurrencies().map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.name}
                  </option>
                ))}
                <option value="custom">{t.agents.customMint}</option>
              </select>
            </Field>
            {form.mintChoice === "custom" ? (
              <Field label={t.agents.customMint}>
                <Input value={form.customMint} onChange={(e) => setForm({ ...form, customMint: e.target.value })} className="font-mono text-sm" />
              </Field>
            ) : (
              <div />
            )}
            <Field label={t.agents.perPayment}>
              <Input inputMode="decimal" value={form.perPayment} onChange={(e) => setForm({ ...form, perPayment: e.target.value })} placeholder="5" data-testid="agent-max" />
            </Field>
            <Field label={t.agents.dailyCap}>
              <Input inputMode="decimal" value={form.dailyCap} onChange={(e) => setForm({ ...form, dailyCap: e.target.value })} placeholder="20" data-testid="agent-cap" />
            </Field>
            <div className="sm:col-span-2">
              <Field label={t.agents.recipients} hint={t.agents.recipientsHelp(MAX_UI_RECIPIENTS)}>
                <TextArea rows={3} value={form.recipients} onChange={(e) => setForm({ ...form, recipients: e.target.value })} data-testid="agent-recipients" />
              </Field>
            </div>
            <Field label={t.agents.expiry}>
              <select
                value={form.days}
                onChange={(e) => setForm({ ...form, days: Number(e.target.value) })}
                className="w-full rounded-md border border-border bg-bg-base px-3 py-2.5 text-text-primary"
                data-testid="agent-expiry"
              >
                {EXPIRY_DAYS.map((d) => (
                  <option key={d} value={d}>
                    {t.agents.expiryDays(d)}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="mt-5 flex gap-2">
            <Button onClick={save} busy={busy === "save"} data-testid="agent-save">
              {busy === "save" ? t.common.signing : t.agents.save}
            </Button>
            <Button variant="ghost" onClick={() => setForm(null)} disabled={busy === "save"}>
              {t.common.cancel}
            </Button>
          </div>
        </Card>
      ) : (
        <Button
          onClick={() => {
            setForm(emptyForm);
            setError(null);
            setDone(null);
          }}
          data-testid="agent-add"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          {t.agents.add}
        </Button>
      )}

      <Card>
        {agents === null ? (
          <p className="text-sm">{t.common.loading}</p>
        ) : agents.length === 0 ? (
          <div className="flex flex-col items-center gap-3 py-6 text-center" data-testid="agents-empty">
            <NiaOrbLarge title={t.activity.agent} className="h-32 w-32" data-testid="agents-empty-orb" />
            <p className="text-sm text-text-secondary">{t.agents.none}</p>
          </div>
        ) : (
          <ul className="divide-y divide-border/60">
            {agents.map((a) => {
              const p = a.policy;
              const status = p.revoked ? "revoked" : p.expiresAt < BigInt(now) ? "expired" : "active";
              const tone = status === "active" ? "text-positive" : status === "revoked" ? "text-negative" : "text-warning";
              return (
                <li key={a.address.toBase58()} className="space-y-2 py-4" data-testid="agent-item" data-agent={p.agent.toBase58()} data-status={status}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex flex-wrap items-center gap-2">
                      <NiaOrb title={t.activity.agent} className="h-8 w-8 shrink-0" data-testid="agent-orb" />
                      {names.get(p.agent.toBase58()) ? (
                        <span className="text-sm font-semibold" data-testid="agent-name" title={t.agents.nameIsLabel}>
                          “{names.get(p.agent.toBase58())}” <span className="text-xs font-normal text-text-muted">({t.agents.yourLabel})</span>
                        </span>
                      ) : null}
                      <SplitKey value={p.agent.toBase58()} data-testid="agent-address" />
                    </span>
                    <span className={`text-xs font-semibold uppercase ${tone}`}>{t.agents.status[status]}</span>
                  </div>
                  {p.mints.map((m, i) => (
                    <p key={m.mint.toBase58()} className="text-sm text-text-secondary">
                      {t.agents.perPayment}: <Mono>{fmt(m.mint, m.maxPerPayment)}</Mono> · {t.agents.dailyCap}: <Mono>{fmt(m.mint, m.dailyCap)}</Mono> ·{" "}
                      {t.agents.spentToday(fmt(m.mint, spentToday(p, i, now)), fmt(m.mint, m.dailyCap))}
                    </p>
                  ))}
                  <p className="text-xs text-text-muted">
                    {t.agents.recipients}: {p.recipients.length === 0 ? t.agents.anyRecipient : p.recipients.map((r) => short(r.toBase58())).join(", ")} ·{" "}
                    {t.agents.expiresAt(date(p.expiresAt))}
                  </p>
                  <div className="flex flex-wrap items-end gap-2">
                    <Field label={t.agents.nameField} hint={t.agents.nameHint(MAX_AGENT_NAME_LEN)}>
                      <Input
                        value={nameDraft[p.agent.toBase58()] ?? names.get(p.agent.toBase58()) ?? ""}
                        onChange={(e) => setNameDraft((cur) => ({ ...cur, [p.agent.toBase58()]: e.target.value }))}
                        maxLength={MAX_AGENT_NAME_LEN}
                        placeholder={t.agents.namePlaceholder}
                        data-testid="agent-name-input"
                      />
                    </Field>
                    <Button variant="ghost" onClick={() => saveName(p.agent.toBase58())} busy={busy === `name:${p.agent.toBase58()}`} disabled={!!busy} data-testid="agent-name-save">
                      {t.agents.saveName}
                    </Button>
                  </div>
                  {status !== "revoked" ? (
                    <div className="flex gap-2">
                      <Button variant="secondary" onClick={() => edit(a)} disabled={!!busy} data-testid="agent-edit">
                        {t.agents.update}
                      </Button>
                      <Button variant="danger" onClick={() => revoke(p.agent)} busy={busy === p.agent.toBase58()} disabled={!!busy} data-testid="agent-revoke">
                        {t.agents.revoke}
                      </Button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <AgentHistory wallet={session.wallet} reload={historyTick} />
    </div>
  );
}
