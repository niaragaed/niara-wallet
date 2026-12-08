"use client";

// The owner's synced, signed contacts (lib/contacts.ts, GET /api/charges/contacts), loaded once per
// wallet. `needsSession` is true when the 12-hour charges session is not open: the list stays empty
// and nothing prompts (opening the session is the user's own action, see `open`).
import { useCallback, useEffect, useState } from "react";
import { connection } from "@/lib/chain";
import { ChargesApiError, fetchContacts, openChargesSession } from "@/lib/charges-client";
import type { Contact } from "@/lib/contacts";
import type { Session } from "@/lib/session";

export interface SyncedContacts {
  /** null until the first load finishes. */
  contacts: Contact[] | null;
  needsSession: boolean;
  /** Reloads the list (after a save). */
  reload: () => Promise<void>;
  /** Opens the charges session (one passkey prompt), then reloads. */
  open: () => Promise<void>;
}

export function useSyncedContacts(session: Session, enabled = true): SyncedContacts {
  const [contacts, setContacts] = useState<Contact[] | null>(null);
  const [needsSession, setNeedsSession] = useState(false);

  const reload = useCallback(async () => {
    try {
      setContacts(await fetchContacts(session, connection()));
      setNeedsSession(false);
    } catch (e) {
      // 401: no session yet. Any other failure leaves the list empty: names fall back to payment keys.
      setNeedsSession(e instanceof ChargesApiError && e.status === 401);
      setContacts((cur) => cur ?? []);
    }
  }, [session]);

  useEffect(() => {
    if (!enabled) return;
    const id = setTimeout(() => void reload(), 0);
    return () => clearTimeout(id);
  }, [enabled, reload]);

  const open = useCallback(async () => {
    await openChargesSession(session);
    await reload();
  }, [session, reload]);

  return { contacts, needsSession, reload, open };
}
