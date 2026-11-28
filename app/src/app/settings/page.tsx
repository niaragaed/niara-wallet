"use client";

import { SettingsScreen } from "@/components/SettingsScreen";
import { WithSession } from "@/components/WithSession";

export default function Page() {
  return <WithSession>{(session) => <SettingsScreen session={session} />}</WithSession>;
}
