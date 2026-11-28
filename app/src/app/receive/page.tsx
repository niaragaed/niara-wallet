"use client";

import { ReceiveScreen } from "@/components/ReceiveScreen";
import { WithSession } from "@/components/WithSession";

export default function Page() {
  return <WithSession>{(session) => <ReceiveScreen session={session} />}</WithSession>;
}
