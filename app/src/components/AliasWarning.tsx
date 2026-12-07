"use client";

// The warning shown next to a resolved payment key that looks like a domain or a reserved name
// (lib/alias-warning.ts). The full address is always shown next to the alias by the caller.
// A reserved match never echoes the matched name: some reserved names must never appear in UI text.
import { useState } from "react";
import { aliasWarning, warningReason } from "@/lib/alias-warning";
import type { AliasAccount } from "@/lib/accounts";
import { invalidateChainCache, resolveAlias } from "@/lib/chain";
import { errorText } from "@/lib/error-text";
import { normalizeHandle } from "@/lib/niara";
import { NeedsApproval, runOwnerAction } from "@/lib/owner";
import type { Session } from "@/lib/session";
import { useI18n } from "./providers";
import { CosignPanel } from "./share";
import { Button, Input, Notice } from "./ui";

export function AliasWarningNotice({ handle, testId }: { handle: string | null; testId: string }) {
  const { t } = useI18n();
  const w = handle ? aliasWarning(handle) : null;
  if (!w) return null;
  return (
    <Notice kind="warning">
      <span data-testid={testId} data-kind={w.kind}>
        {w.kind === "domain" ? t.aliasWarning.domain(w.suffix) : t.aliasWarning.reserved}
      </span>
    </Notice>
  );
}

/**
 * Under the owner's own payment key that predates the registration rules (lib/alias-warning.ts):
 * says why in plain words, and offers what to do: register a new key and release this one (the
 * program lets the wallet release its own alias, `ReleaseAlias`). A reserved match never echoes
 * the matched name.
 */
export function LegacyAliasPanel({ session, alias, onChanged }: { session: Session; alias: AliasAccount; onChanged: () => void }) {
  const { t } = useI18n();
  const w = aliasWarning(alias.handle);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<"register" | "release" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, setPending] = useState<NeedsApproval | null>(null);
  if (!w) return null;
  const reason = warningReason(w);
  const why = reason.kind === "domain" ? t.aliasWarning.why[reason.service](reason.suffix) : t.aliasWarning.why[reason.category];
  const draftWarning = aliasWarning(draft);

  async function run(kind: "register" | "release", send: () => Promise<string>, message: string) {
    setBusy(kind);
    setError(null);
    setDone(null);
    setPending(null);
    try {
      await send();
      invalidateChainCache();
      setDone(message);
      setOpen(false);
      setDraft("");
      onChanged();
    } catch (e) {
      if (e instanceof NeedsApproval) setPending(e);
      else setError(errorText(e, t));
    } finally {
      setBusy(null);
    }
  }

  async function registerNew() {
    let handle: string;
    try {
      handle = normalizeHandle(draft.trim().replace(/^@/, ""));
    } catch {
      setError(t.onboarding.aliasInvalid);
      return;
    }
    if (aliasWarning(handle)) return;
    setError(null);
    if (await resolveAlias(handle).catch(() => null)) {
      setError(t.onboarding.aliasTaken);
      return;
    }
    await run("register", () => runOwnerAction(session, { kind: "registerAlias", handle }), t.aliasWarning.registeredNew(handle));
  }

  async function release() {
    if (!window.confirm(t.aliasWarning.releaseConfirm(alias.handle))) return;
    await run(
      "release",
      () => runOwnerAction(session, { kind: "releaseAlias", handle: alias.handle }, { accounts: { rentPayer: alias.rentPayer } }),
      t.aliasWarning.released(alias.handle),
    );
  }

  return (
    <div className="mt-2 space-y-3 rounded-md border border-warning/40 bg-warning/10 p-3 text-xs" data-testid="alias-legacy" data-kind={w.kind}>
      <p className="text-text-primary">{t.aliasWarning.ownLegacy}</p>
      <p className="text-text-secondary" data-testid="alias-legacy-why">
        <strong>{t.aliasWarning.whyTitle}.</strong> {why}
      </p>
      <p className="text-text-secondary">{t.aliasWarning.whatToDo}</p>
      {open ? (
        <div className="space-y-2">
          <label className="sr-only" htmlFor={`new-alias-${alias.handle}`}>
            {t.home.paymentKey}
          </label>
          <Input
            id={`new-alias-${alias.handle}`}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={t.aliasWarning.newKeyPlaceholder}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            maxLength={32}
            data-testid="alias-new-input"
          />
          {draftWarning ? (
            <Notice kind="error">
              <span data-testid="alias-new-warning" data-kind={draftWarning.kind}>
                {draftWarning.kind === "domain" ? t.aliasWarning.registerDomain(draftWarning.suffix) : t.aliasWarning.registerReserved}
              </span>
            </Notice>
          ) : null}
          <Button onClick={registerNew} busy={busy === "register"} disabled={busy !== null || draft.trim().length < 3 || !!draftWarning} data-testid="alias-new-register">
            {busy === "register" ? t.aliasWarning.registering : t.onboarding.aliasRegister}
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setOpen(true)} disabled={busy !== null} data-testid="alias-new-open">
            {t.aliasWarning.registerNew}
          </Button>
          <Button variant="secondary" onClick={release} busy={busy === "release"} disabled={busy !== null} data-testid="alias-release">
            {busy === "release" ? t.aliasWarning.releasing : t.aliasWarning.release}
          </Button>
        </div>
      )}
      <p className="text-text-muted">{t.aliasWarning.releaseNote}</p>
      {error ? <Notice kind="error">{error}</Notice> : null}
      {done ? <Notice kind="success">{done}</Notice> : null}
      {pending ? <CosignPanel pending={pending} /> : null}
    </div>
  );
}
