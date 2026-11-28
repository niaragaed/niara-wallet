"use client";

import { AgentsScreen } from "@/components/AgentsScreen";
import { WithSession } from "@/components/WithSession";

export default function Page() {
  return <WithSession>{(session) => <AgentsScreen session={session} />}</WithSession>;
}
