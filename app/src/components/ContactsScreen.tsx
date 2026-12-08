"use client";

// /contacts: wallets the owner pays, saved by name (lib/contacts.ts). Read inside the 12-hour charges
// session; every contact is signed by the owner and verified here against the wallet's on-chain
// keys before it is shown. A payment-key contact stores the address it resolved to when saved, so
// Pay can block it if the payment key later points elsewhere.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { connection, resolveAlias } from "@/lib/chain";
import { ChargesApiError, deleteContact, fetchContacts, openChargesSession, saveContact } from "@/lib/charges-client";
import { MAX_CONTACT_NAME_LEN, newContactId, parseContactTarget, validateContactName, type Contact } from "@/lib/contacts";
import { errorText } from "@/lib/error-text";
import type { Session } from "@/lib/session";
import { AliasWarningNotice } from "./AliasWarning";
import { LegacyContactsSync } from "./LegacyContactsSync";
import { useI18n } from "./providers";
import { Button, Card, Field, Input, Mono, Notice, PageTitle } from "./ui";

export function ContactsScreen({ session }: { session: Session }) {
  const { t } = useI18n();
  const [contacts, setContacts] = useState<Contact[] | null>(null);
  const [needsSession, setNeedsSession] = useState(false);
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setContacts(await fetchContacts(session, connection()));
      setNeedsSession(false);
    } catch (e) {
      if (e instanceof ChargesApiError && e.status === 401) setNeedsSession(true);
      else setError(errorText(e, t));
    }
  }, [session, t]);

  useEffect(() => {
    let live = true;
    fetchContacts(session, connection()).then(
      (list) => {
        if (!live) return;
        setContacts(list);
        setNeedsSession(false);
      },
      (e) => {
        if (!live) return;
        if (e instanceof ChargesApiError && e.status === 401) setNeedsSession(true);
        else setError(errorText(e, t));
      },
    );
    return () => {
      live = false;
    };
  }, [session, t]);

  async function open() {
    setBusy("session");
    setError(null);
    try {
      await openChargesSession(session);
      await load();
    } catch (e) {
      setError(errorText(e, t));
    } finally {
      setBusy(null);
    }
  }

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
      const c = await saveContact(session, { id: newContactId(), name: clean, kind: typed.kind, target: typed.kind === "alias" ? typed.handle : address, address });
      setContacts((cur) => [...(cur ?? []), c].sort((x, y) => x.name.localeCompare(y.name)));
      setName("");
      setTarget("");
      setNotice(t.contacts.saved);
    } catch (e) {
      if (e instanceof ChargesApiError && e.status === 401) setNeedsSession(true);
      setError(errorText(e, t));
    } finally {
      setBusy(null);
    }
  }

  async function remove(c: Contact) {
    if (!window.confirm(t.contacts.deleteConfirm)) return;
    setBusy(c.id);
    setError(null);
    setNotice(null);
    try {
      await deleteContact(session, c.id);
      setContacts((cur) => (cur ?? []).filter((x) => x.id !== c.id));
      setNotice(t.contacts.deleted);
    } catch (e) {
      setError(errorText(e, t));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageTitle sub={t.contacts.intro}>{t.contacts.title}</PageTitle>
      {error ? <Notice kind="error"><span data-testid="contacts-error">{error}</span></Notice> : null}
      {notice ? <Notice kind="success"><span data-testid="contacts-notice">{notice}</span></Notice> : null}

      <LegacyContactsSync session={session} synced={contacts ?? (needsSession ? [] : null)} needsSession={needsSession} openSession={async () => void (await openChargesSession(session))} onSynced={() => void load()} />

      {needsSession ? (
        <Card>
          <p className="mb-4 text-sm text-text-secondary">{t.contacts.openHint}</p>
          <Button onClick={open} busy={busy === "session"} data-testid="contacts-open">
            {t.contacts.open}
          </Button>
        </Card>
      ) : (
        <>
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

          {contacts === null ? (
            <p className="text-sm">{t.common.loading}</p>
          ) : contacts.length === 0 ? (
            <Card>
              <p className="text-sm text-text-secondary" data-testid="contacts-empty">{t.contacts.empty}</p>
            </Card>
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
                      <Button variant="ghost" onClick={() => remove(c)} busy={busy === c.id} disabled={busy !== null} data-testid="contact-delete">
                        {t.contacts.delete}
                      </Button>
                    </div>
                  </Card>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
