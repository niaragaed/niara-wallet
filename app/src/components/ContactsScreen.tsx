"use client";

// /contacts: the owner's end-to-end encrypted contacts (ContactsPanel, docs/contacts-e2e-design.md).
import type { Session } from "@/lib/session";
import { ContactsPanel } from "./ContactsPanel";
import { useI18n } from "./providers";
import { PageTitle } from "./ui";
import { useContacts } from "./use-contacts";

export function ContactsScreen({ session }: { session: Session }) {
  const { t } = useI18n();
  const state = useContacts(session);
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageTitle sub={t.contacts.intro}>{t.contacts.title}</PageTitle>
      <ContactsPanel session={session} state={state} />
    </div>
  );
}
