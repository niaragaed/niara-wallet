"use client";

// W6 kept contacts only on this device. When this browser still holds some, the owner is offered
// ONCE to move them into the end-to-end encrypted contacts (one signed write: the charges session
// key, or one passkey prompt), and only after that write is the device copy deleted. Nothing is
// migrated or deleted without that tap.
import { useEffect, useState } from "react";
import { MAX_CONTACTS } from "@/lib/contacts";
import { browserStore, clearLegacyContacts, loadLegacyContacts, toSync } from "@/lib/legacy-contacts";
import type { Session } from "@/lib/session";
import { contactsErrorText } from "./ContactsPanel";
import { useI18n } from "./providers";
import { Button, Card, Notice } from "./ui";
import type { ContactsState } from "./use-contacts";

export function LegacyContactsSync({ session, state }: { session: Session; state: ContactsState }) {
  const { t } = useI18n();
  const wallet = session.wallet.toBase58();
  const [count, setCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const id = setTimeout(() => {
      const store = browserStore();
      setCount(store ? loadLegacyContacts(store, wallet).length : 0);
    }, 0);
    return () => clearTimeout(id);
  }, [wallet]);

  // Not while contacts cannot be written in this browser (off, or waiting for another device).
  if (count === 0 || state.status === "loading" || state.status === "disabled" || state.status === "pending") return null;

  async function sync() {
    const store = browserStore();
    if (!store) return;
    setBusy(true);
    setError(null);
    try {
      const legacy = loadLegacyContacts(store, wallet);
      const at = Math.floor(Date.now() / 1000);
      await state.change((list) => {
        const todo = toSync(legacy, list);
        if (list.length + todo.length > MAX_CONTACTS) throw new Error(t.contacts.syncTooMany);
        return [...list, ...todo.map((c) => ({ ...c, fav: false, at }))];
      });
      // Every entry is now in the encrypted list: only now is the device copy deleted.
      clearLegacyContacts(store, wallet);
      setCount(0);
    } catch (e) {
      setError(contactsErrorText(e, t));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <div className="space-y-3" data-testid="legacy-sync">
        <p className="text-sm">{t.contacts.syncText(count)}</p>
        {error ? <Notice kind="error"><span data-testid="legacy-sync-error">{error}</span></Notice> : null}
        <Button onClick={sync} busy={busy} data-testid="legacy-sync-button">
          {t.contacts.syncButton(count)}
        </Button>
      </div>
    </Card>
  );
}
