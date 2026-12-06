"use client";

import { TradingAllowanceScreen } from "@/components/TradingAllowanceScreen";
import { WithSession } from "@/components/WithSession";
import { useHash } from "@/lib/use-hash";

export default function Page() {
  const fragment = useHash();
  return <WithSession>{(session) => <TradingAllowanceScreen session={session} fragment={fragment} />}</WithSession>;
}
