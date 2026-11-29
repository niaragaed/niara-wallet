"use client";

import { ChargesScreen } from "@/components/ChargesScreen";
import { WithSession } from "@/components/WithSession";

export default function Page() {
  return <WithSession>{(session) => <ChargesScreen session={session} />}</WithSession>;
}
