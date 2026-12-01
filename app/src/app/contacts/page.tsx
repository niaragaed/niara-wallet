"use client";

import { ContactsScreen } from "@/components/ContactsScreen";
import { WithSession } from "@/components/WithSession";

export default function Page() {
  return <WithSession>{(session) => <ContactsScreen session={session} />}</WithSession>;
}
