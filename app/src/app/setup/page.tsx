"use client";

import { SetupScreen } from "@/components/SetupScreen";
import { WithSession } from "@/components/WithSession";

export default function Page() {
  return <WithSession>{(session) => <SetupScreen session={session} />}</WithSession>;
}
