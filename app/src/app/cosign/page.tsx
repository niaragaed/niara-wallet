"use client";

import { CosignScreen } from "@/components/CosignScreen";
import { WithSession } from "@/components/WithSession";
import { useHash } from "@/lib/use-hash";

export default function Page() {
  const fragment = useHash();
  return <WithSession>{(session) => <CosignScreen session={session} fragment={fragment} />}</WithSession>;
}
