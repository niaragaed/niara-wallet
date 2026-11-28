"use client";

import { PayScreen } from "@/components/PayScreen";
import { WithSession } from "@/components/WithSession";

export default function Page() {
  return <WithSession>{(session) => <PayScreen session={session} />}</WithSession>;
}
