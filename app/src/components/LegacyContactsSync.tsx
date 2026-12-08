"use client";

// W6 kept contacts only on this device. The signed, synced store is the only one now, so when this
// browser still holds some, the owner is offered ONCE to sync them (each is signed like any other
// contact: the charges session key, or one passkey prompt), and only after every one is saved is the
// device copy deleted. Nothing is migrated or deleted without that tap.
import { useEffect, useState } from "react";
import { ChargesApiError, saveContact } from "@/lib/charges-client";
import { MAX_CONTACTS, type Contact } from "@/lib/contacts";
import { browserStore, clearLegacyContacts, loadLegacyContacts, toSync } from "@/lib/legacy-contacts";
import { errorText } from "@/lib/error-text";
import type { Session } from "@/lib/session";
import { useI18n } from "./providers";
import { Button, Card, Notice } from "./ui";

export function LegacyContactsSync({ session, synced, needsSession, openSession, onSynced }: { session: Session; synced: readonly Contact[] | null; needsSession: boolean; openSession: () => Promise<void>; onSynced: () => void }) {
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

  if (count === 0 || synced === null) return null;

  async function sync() {
    const store = browserStore();
    if (!store) return;
    setBusy(true);
    setError(null);
    try {
      if (needsSession) await openSession();
      const legacy = loadLegacyContacts(store, wallet);
      const todo = toSync(legacy, synced ?? []);
      if ((synced?.length ?? 0) + todo.length > MAX_CONTACTS) throw new Error(t.contacts.syncTooMany);
      for (const c of todo) await saveContact(session, c);
      // Every entry is now a synced contact: only now is the device copy deleted.
      clearLegacyContacts(store, wallet);
      setCount(0);
      onSynced();
    } catch (e) {
      setError(e instanceof ChargesApiError && e.status === 401 ? t.contacts.openHint : errorText(e, t));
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
