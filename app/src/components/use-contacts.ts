"use client";

// The owner's end-to-end encrypted contacts (docs/contacts-e2e-design.md) for a screen.
// The list this browser last opened shows at once from its encrypted cache (no network, no charges
// session); with `sync`, the vault is then read and opened (needs the charges session).
import { useCallback, useEffect, useRef, useState } from "react";
import type { ContactEntry } from "@/lib/contacts-crypto";
import { ContactsNeedSession, ContactsUnavailable, type SyncNote } from "@/lib/contacts-engine";
import { changeContacts, contactsBlocker, deleteAllContacts, localContacts, readyContacts, syncContacts, unlockContacts, type ContactsBlocker } from "@/lib/contacts-client";
import type { Session } from "@/lib/session";

export type ContactsStatus =
  /** Checking this browser and reading the cache. */
  | "loading"
  /** WebCrypto, IndexedDB or WebAuthn is missing (see `blocker`): contacts are off, payments work. */
  | "disabled"
  /** No charges session: the cached list (if any) is shown; one tap syncs. */
  | "needs-session"
  /** This browser has no contacts key yet, or its key's binding must be signed (one passkey tap). */
  | "locked"
  /** Enrolled; another device of the wallet must open Niara once to grant this one. */
  | "pending"
  | "ready"
  | "error";

export interface ContactsState {
  status: ContactsStatus;
  blocker: ContactsBlocker | null;
  /** The list (cached or synced), null when none is known on this browser. */
  contacts: ContactEntry[] | null;
  notes: SyncNote[];
  /** This is the wallet's only device and its key is in this browser only (no PRF): one copy, no recovery. */
  soleLocalDevice: boolean;
  error: unknown;
  /** Opens the charges session (one tap) and syncs; gives this browser its key when it has none. */
  open: () => Promise<void>;
  reload: () => Promise<void>;
  /** One change to the list, written signed (opens the session or unlocks first when needed). */
  change: (fn: (list: ContactEntry[]) => ContactEntry[]) => Promise<ContactEntry[]>;
  /** "Delete all contacts" (the caller confirmed): server and this device. The key binding goes too, so the next use unlocks again. */
  removeAll: () => Promise<void>;
}

export function useContacts(session: Session, opts: { sync?: boolean } = {}): ContactsState {
  const doSync = opts.sync ?? true;
  const [status, setStatus] = useState<ContactsStatus>("loading");
  const [blocker, setBlocker] = useState<ContactsBlocker | null>(null);
  const [contacts, setContacts] = useState<ContactEntry[] | null>(null);
  const [notes, setNotes] = useState<SyncNote[]>([]);
  const [soleLocalDevice, setSoleLocalDevice] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const live = useRef(true);

  const apply = useCallback((r: Awaited<ReturnType<typeof syncContacts>>) => {
    if (!live.current) return;
    setStatus(r.status);
    setNotes(r.notes);
    setError(null);
    if (r.status === "ready") {
      setContacts(r.contacts);
      setSoleLocalDevice(r.soleLocalDevice);
    }
  }, []);

  const fail = useCallback((e: unknown) => {
    if (!live.current) return;
    if (e instanceof ContactsNeedSession) setStatus("needs-session");
    else if (e instanceof ContactsUnavailable) {
      setStatus("disabled");
      setBlocker("indexeddb");
    } else {
      setStatus("error");
      setError(e);
    }
  }, []);

  const reload = useCallback(async () => {
    try {
      apply(await syncContacts(session));
    } catch (e) {
      fail(e);
    }
  }, [session, apply, fail]);

  useEffect(() => {
    live.current = true;
    const id = setTimeout(async () => {
      const b = await contactsBlocker();
      if (!live.current) return;
      if (b) {
        setBlocker(b);
        setStatus("disabled");
        return;
      }
      const cached = await localContacts(session);
      if (!live.current) return;
      if (cached) setContacts(cached);
      if (doSync) await reload();
      else setStatus(cached ? "ready" : "needs-session");
    }, 0);
    return () => {
      live.current = false;
      clearTimeout(id);
    };
  }, [session, doSync, reload]);

  const open = useCallback(async () => {
    try {
      apply(status === "locked" ? await unlockContacts(session) : await readyContacts(session));
    } catch (e) {
      fail(e);
      throw e;
    }
  }, [session, status, apply, fail]);

  const change = useCallback(
    async (fn: (list: ContactEntry[]) => ContactEntry[]) => {
      const r = await readyContacts(session);
      apply(r);
      if (r.status !== "ready") throw new ContactsPendingError();
      const next = await changeContacts(session, fn);
      if (live.current) {
        setContacts(next);
        setStatus("ready");
      }
      return next;
    },
    [session, apply],
  );

  const removeAll = useCallback(async () => {
    await deleteAllContacts(session);
    if (!live.current) return;
    setContacts([]);
    setNotes([]);
    setSoleLocalDevice(false);
    setStatus("locked");
  }, [session]);

  return { status, blocker, contacts, notes, soleLocalDevice, error, open, reload, change, removeAll };
}

/** This device cannot open the contacts yet (another device must grant it). */
export class ContactsPendingError extends Error {
  constructor() {
    super("Contacts are not available on this device yet");
    this.name = "ContactsPendingError";
  }
}
