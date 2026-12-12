"use client";

// The owner's contacts (docs/contacts-e2e-design.md): end-to-end encrypted, opened on this device
// only. Every state of the encrypted store is explained here: off in this browser, needs the
// charges session, no key on this device yet, waiting for another device, ready.
import { useMemo, useState } from "react";
import { Download, Star, Trash2, UserPlus } from "lucide-react";
import { resolveAlias } from "@/lib/chain";
import { ChargesApiError } from "@/lib/charges-client";
import { MAX_CONTACT_NAME_LEN, newContactId, parseContactTarget, sortContacts, validateContactName } from "@/lib/contacts";
import { ContactsCryptoError, type ContactEntry } from "@/lib/contacts-crypto";
import { buildContactsExport, downloadContactsExport } from "@/lib/contacts-export";
import { errorText } from "@/lib/error-text";
import { DEVNET_CHAIN_TAG } from "@/lib/niara";
import type { Session } from "@/lib/session";
import { AliasWarningNotice } from "./AliasWarning";
import { useI18n } from "./providers";
import { Button, Field, Input, Mono, Notice, short } from "./ui";
import { ContactsPendingError, type ContactsState } from "./use-contacts";

/** A contacts error as text for the owner (never the list itself). */
export function contactsErrorText(e: unknown, t: ReturnType<typeof useI18n>["t"]): string {
  if (e instanceof ContactsCryptoError && (e.code === "bad-signature" || e.code === "bad-tag" || e.code === "rollback" || e.code === "malformed" || e.code === "unknown-alg")) return t.contacts.checkFailed;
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
  const noteText = (n: ContactsState["notes"][number]): string => {
    switch (n.kind) {
      case "rotated":
        return t.contacts.rotated;
      case "granted":
        return t.contacts.granted(n.count);
      case "migrated":
        return t.contacts.migrated;
      case "legacy-kept":
        return t.contacts.legacyKept;
      case "upgraded":
        return t.contacts.upgraded;
      case "rekeyed":
        return t.contacts.rekeyed;
      case "cleared":
        return t.contacts.cleared;
      case "restored":
        return t.contacts.restored(n.count);
    }
  };
  const notes = state.notes.map((n, i) => (
    <Notice key={i} kind={n.kind === "legacy-kept" ? "warning" : "info"}>
      <span data-testid={`contacts-note-${n.kind}`}>{noteText(n)}</span>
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

/**
 * Pay's contacts section: favourites first, then alphabetical (sortContacts); each row has the
 * name, a star, "Pay" (pre-fills the transfer through `onPay`) and remove (with confirmation). A
 * contact is added from the same screen.
 */
export function ContactsPanel({ session, state, onPay }: { session: Session; state: ContactsState; onPay: (c: ContactEntry) => void }) {
  const { t, lang } = useI18n();
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const contacts = useMemo(() => (state.contacts ? sortContacts(state.contacts, lang) : null), [state.contacts, lang]);
  const usable = state.status !== "disabled" && state.status !== "pending";

  let typed: ReturnType<typeof parseContactTarget> | null = null;
  try {
    typed = target.trim() ? parseContactTarget(target) : null;
  } catch {
    typed = null;
  }

  async function run(key: string, fn: () => Promise<unknown>, done?: string) {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      await fn();
      if (done) setNotice(done);
    } catch (e) {
      setError(contactsErrorText(e, t));
    } finally {
      setBusy(null);
    }
  }

  async function add() {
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
    const kind = typed;
    await run(
      "add",
      async () => {
        let address: string;
        if (kind.kind === "alias") {
          const a = await resolveAlias(kind.handle);
          if (!a) throw new Error(t.contacts.aliasNotFound);
          address = a.wallet.toBase58();
        } else address = kind.address.toBase58();
        if (address === session.wallet.toBase58()) throw new Error(t.contacts.ownWallet);
        const entry: ContactEntry = { id: newContactId(), name: clean, kind: kind.kind, target: kind.kind === "alias" ? kind.handle : address, address, fav: false, at: Math.floor(Date.now() / 1000) };
        await state.change((list) => [...list, entry]);
        setName("");
        setTarget("");
        setAdding(false);
      },
      t.contacts.saved,
    );
  }

  function remove(c: ContactEntry) {
    if (!window.confirm(t.contacts.deleteConfirmName(c.name))) return;
    void run(c.id, () => state.change((list) => list.filter((x) => x.id !== c.id)), t.contacts.deleted);
  }

  function exportAll() {
    if (!state.contacts) return;
    const now = new Date();
    // Built and saved on this device: the decrypted list never goes to the network.
    downloadContactsExport(buildContactsExport(sortContacts(state.contacts, lang), session.wallet.toBase58(), DEVNET_CHAIN_TAG, now), now);
    setError(null);
    setNotice(t.contacts.exported);
  }

  function removeAll() {
    if (!window.confirm(t.contacts.deleteAllConfirm(state.contacts?.length ?? 0))) return;
    void run("delete-all", () => state.removeAll(), t.contacts.deletedAll);
  }

  function star(c: ContactEntry) {
    void run(`fav:${c.id}`, () => state.change((list) => list.map((x) => (x.id === c.id ? { ...x, fav: !x.fav, at: Math.floor(Date.now() / 1000) } : x))));
  }

  return (
    <div className="space-y-4" data-testid="contacts-panel">
      <p className="text-xs text-text-muted">{t.contacts.intro}</p>
      <ContactsStatus state={state} />
      {state.status === "ready" && state.soleLocalDevice ? (
        <Notice kind="warning">
          <span data-testid="contacts-single-device">{t.contacts.singleDevice}</span>
        </Notice>
      ) : null}
      {error ? <Notice kind="error"><span data-testid="contacts-error">{error}</span></Notice> : null}
      {notice ? <Notice kind="success"><span data-testid="contacts-notice">{notice}</span></Notice> : null}

      {contacts === null ? null : contacts.length === 0 ? (
        <p className="text-sm text-text-secondary" data-testid="contacts-empty">{t.contacts.empty}</p>
      ) : (
        <ul className="divide-y divide-border/60 rounded-md border border-border/60" data-testid="contacts-list">
          {contacts.map((c) => (
            <li key={c.id} className="flex items-center gap-2 px-3 py-2" data-testid="contact-row" data-id={c.id} data-fav={c.fav ? "1" : "0"}>
              <button
                type="button"
                onClick={() => star(c)}
                disabled={!usable || busy !== null}
                aria-pressed={c.fav}
                aria-label={c.fav ? t.contacts.unfavourite(c.name) : t.contacts.favourite(c.name)}
                title={c.fav ? t.contacts.unfavourite(c.name) : t.contacts.favourite(c.name)}
                className={`shrink-0 rounded p-1 ${c.fav ? "text-warning" : "text-text-muted hover:text-text-primary"} disabled:opacity-50`}
                data-testid="contact-star"
              >
                <Star className="h-4 w-4" fill={c.fav ? "currentColor" : "none"} aria-hidden="true" />
              </button>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-text-primary" data-testid="contact-row-name">
                  {c.name}
                </p>
                <p className="truncate text-xs text-text-muted">
                  {c.kind === "alias" ? <Mono>{c.target}</Mono> : <Mono data-testid="contact-row-address">{short(c.address)}</Mono>}
                </p>
              </div>
              <Button variant="secondary" onClick={() => onPay(c)} disabled={busy !== null} data-testid="contact-pay">
                {t.contacts.pay}
              </Button>
              {usable ? (
                <button
                  type="button"
                  onClick={() => remove(c)}
                  disabled={busy !== null}
                  aria-label={t.contacts.deleteNamed(c.name)}
                  title={t.contacts.deleteNamed(c.name)}
                  className="shrink-0 rounded p-1 text-text-muted hover:text-negative disabled:opacity-50"
                  data-testid="contact-delete"
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {usable && !adding ? (
        <Button variant="ghost" onClick={() => setAdding(true)} data-testid="contact-add-open">
          <UserPlus className="h-4 w-4" aria-hidden="true" />
          {t.contacts.addOpen}
        </Button>
      ) : null}
      {usable && adding ? (
        <form
          className="space-y-3 rounded-md border border-border/60 p-3"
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
          <div className="flex flex-wrap gap-2">
            <Button type="submit" busy={busy === "add"} disabled={!name.trim() || !typed || busy !== null} data-testid="contact-save">
              {t.contacts.add}
            </Button>
            <Button variant="ghost" onClick={() => setAdding(false)} disabled={busy !== null}>
              {t.common.cancel}
            </Button>
          </div>
        </form>
      ) : null}
      {contacts && contacts.length > 0 && state.status !== "disabled" ? (
        <div className="space-y-2 border-t border-border/60 pt-3" data-testid="contacts-data">
          <p className="text-xs text-text-muted">{t.contacts.exportHint}</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={exportAll} disabled={busy !== null} data-testid="contacts-export">
              <Download className="h-4 w-4" aria-hidden="true" />
              {t.contacts.exportButton}
            </Button>
            <Button variant="ghost" onClick={removeAll} busy={busy === "delete-all"} disabled={busy !== null} className="text-negative" data-testid="contacts-delete-all">
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              {t.contacts.deleteAll}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
