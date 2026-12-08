"use client";

// The owner's contacts (docs/contacts-e2e-design.md): end-to-end encrypted, opened on this device
// only. Every state of the encrypted store is explained here: off in this browser, needs the
// charges session, no key on this device yet, waiting for another device, ready.
import { useState } from "react";
import Link from "next/link";
import { resolveAlias } from "@/lib/chain";
import { ChargesApiError } from "@/lib/charges-client";
import { MAX_CONTACT_NAME_LEN, newContactId, parseContactTarget, validateContactName } from "@/lib/contacts";
import { ContactsCryptoError, type ContactEntry } from "@/lib/contacts-crypto";
import { errorText } from "@/lib/error-text";
import type { Session } from "@/lib/session";
import { AliasWarningNotice } from "./AliasWarning";
import { LegacyContactsSync } from "./LegacyContactsSync";
import { useI18n } from "./providers";
import { Button, Card, Field, Input, Mono, Notice } from "./ui";
import { ContactsPendingError, type ContactsState } from "./use-contacts";

/** A contacts error as text for the owner (never the list itself). */
export function contactsErrorText(e: unknown, t: ReturnType<typeof useI18n>["t"]): string {
  if (e instanceof ContactsCryptoError && (e.code === "bad-signature" || e.code === "bad-tag" || e.code === "rollback" || e.code === "malformed")) return t.contacts.checkFailed;
  if (e instanceof ContactsPendingError) return t.contacts.pending;
  if (e instanceof ChargesApiError && e.status === 401) return t.contacts.openHint;
  return errorText(e, t);
}

/** Status notices and the open / unlock action; renders nothing once the list is ready. */
export function ContactsStatus({ state, compact = false }: { state: ContactsState; compact?: boolean }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async () => {
    setBusy(true);
    setError(null);
    try {
      await state.open();
    } catch (e) {
      setError(contactsErrorText(e, t));
    } finally {
      setBusy(false);
    }
  };
  const notes = state.notes.map((n, i) => (
    <Notice key={i} kind={n.kind === "legacy-kept" ? "warning" : "info"}>
      <span data-testid={`contacts-note-${n.kind}`}>{n.kind === "rotated" ? t.contacts.rotated : n.kind === "granted" ? t.contacts.granted(n.count) : n.kind === "migrated" ? t.contacts.migrated : t.contacts.legacyKept}</span>
    </Notice>
  ));
  const errorBox = error ?? (state.status === "error" ? contactsErrorText(state.error, t) : null);

  return (
    <div className="space-y-3" data-testid="contacts-status" data-status={state.status}>
      {notes}
      {errorBox ? (
        <Notice kind="error">
          <span data-testid="contacts-error">{errorBox}</span>
        </Notice>
      ) : null}
      {state.status === "disabled" && state.blocker ? (
        <Notice kind="info">
          <span data-testid="contacts-disabled" data-reason={state.blocker}>
            {t.contacts.disabled(state.blocker)}
          </span>
        </Notice>
      ) : null}
      {state.status === "pending" ? (
        <Notice kind="info">
          <span data-testid="contacts-pending">{t.contacts.pendingText}</span>
        </Notice>
      ) : null}
      {state.status === "locked" ? (
        <div className="space-y-2">
          {compact ? null : <p className="text-sm text-text-secondary">{t.contacts.lockedText}</p>}
          <Button variant={compact ? "secondary" : "primary"} onClick={act} busy={busy} data-testid="contacts-unlock">
            {t.contacts.unlock}
          </Button>
        </div>
      ) : null}
      {state.status === "needs-session" || state.status === "error" ? (
        <div className="space-y-2">
          {compact ? null : <p className="text-sm text-text-secondary">{state.contacts ? t.contacts.cached : t.contacts.openHint}</p>}
          <Button variant={compact ? "secondary" : "primary"} onClick={act} busy={busy} data-testid="contacts-open">
            {state.contacts ? t.contacts.sync : t.contacts.open}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** The list with add and delete. `payHref` links a row to a payment (Pay pre-fills it). */
export function ContactsPanel({ session, state }: { session: Session; state: ContactsState }) {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const contacts = state.contacts;
  const usable = state.status !== "disabled" && state.status !== "pending";

  let typed: ReturnType<typeof parseContactTarget> | null = null;
  try {
    typed = target.trim() ? parseContactTarget(target) : null;
  } catch {
    typed = null;
  }

  async function add() {
    setError(null);
    setNotice(null);
    let clean: string;
    try {
      clean = validateContactName(name);
    } catch {
      setError(t.contacts.nameHint);
      return;
    }
    if (!typed) {
      setError(t.contacts.invalidTarget);
      return;
    }
    setBusy("add");
    try {
      let address: string;
      if (typed.kind === "alias") {
        const a = await resolveAlias(typed.handle);
        if (!a) throw new Error(t.contacts.aliasNotFound);
        address = a.wallet.toBase58();
      } else address = typed.address.toBase58();
      if (address === session.wallet.toBase58()) throw new Error(t.contacts.ownWallet);
      const entry: ContactEntry = { id: newContactId(), name: clean, kind: typed.kind, target: typed.kind === "alias" ? typed.handle : address, address, fav: false, at: Math.floor(Date.now() / 1000) };
      await state.change((list) => [...list, entry]);
      setName("");
      setTarget("");
      setNotice(t.contacts.saved);
    } catch (e) {
      setError(contactsErrorText(e, t));
    } finally {
      setBusy(null);
    }
  }

  async function remove(c: ContactEntry) {
    if (!window.confirm(t.contacts.deleteConfirm)) return;
    setBusy(c.id);
    setError(null);
    setNotice(null);
    try {
      await state.change((list) => list.filter((x) => x.id !== c.id));
      setNotice(t.contacts.deleted);
    } catch (e) {
      setError(contactsErrorText(e, t));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-4" data-testid="contacts-panel">
      <ContactsStatus state={state} />
      {error ? <Notice kind="error"><span data-testid="contacts-error">{error}</span></Notice> : null}
      {notice ? <Notice kind="success"><span data-testid="contacts-notice">{notice}</span></Notice> : null}
      {usable ? <LegacyContactsSync session={session} state={state} /> : null}

      {usable ? (
        <Card>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void add();
            }}
          >
            <Field label={t.contacts.name} hint={t.contacts.nameHint}>
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={MAX_CONTACT_NAME_LEN} data-testid="contact-name" />
            </Field>
            <Field label={t.contacts.target}>
              <Input
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                placeholder={t.contacts.targetPlaceholder}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                className="font-mono text-sm"
                data-testid="contact-target"
              />
            </Field>
            <AliasWarningNotice handle={typed?.kind === "alias" ? typed.handle : null} testId="contact-alias-warning" />
            <Button type="submit" busy={busy === "add"} disabled={!name.trim() || !typed || busy !== null} data-testid="contact-save">
              {t.contacts.add}
            </Button>
          </form>
        </Card>
      ) : null}

      {contacts === null ? null : contacts.length === 0 ? (
        <p className="text-sm text-text-secondary" data-testid="contacts-empty">{t.contacts.empty}</p>
      ) : (
        <ul className="space-y-3" data-testid="contacts-list">
          {contacts.map((c) => (
            <li key={c.id} data-testid="contact-row" data-id={c.id}>
              <Card>
                <p className="font-semibold" data-testid="contact-row-name">{c.name}</p>
                {c.kind === "alias" ? (
                  <p className="text-sm">
                    {t.contacts.paymentKey}: <Mono>{c.target}</Mono>
                  </p>
                ) : null}
                <p className="text-xs">
                  {t.contacts.address}: <Mono className="break-all" data-testid="contact-row-address">{c.address}</Mono>
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Link href={`/pay?contact=${encodeURIComponent(c.id)}`} className="rounded-md border border-border px-3 py-1.5 text-sm hover:text-text-primary" data-testid="contact-pay">
                    {t.contacts.pay}
                  </Link>
                  {usable ? (
                    <Button variant="ghost" onClick={() => remove(c)} busy={busy === c.id} disabled={busy !== null} data-testid="contact-delete">
                      {t.contacts.delete}
                    </Button>
                  ) : null}
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
