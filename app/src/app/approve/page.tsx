"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { ApproveScreen } from "@/components/ApproveScreen";
import { WithSession } from "@/components/WithSession";
import { useHash } from "@/lib/use-hash";

/**
 * Agent requests arrive as /approve#a=<request> (fragment: never sent to a
 * server). Links issued before used /approve?a=<request>; both are read.
 */
function Approve() {
  const fragment = new URLSearchParams(useHash()).get("a");
  const query = useSearchParams().get("a");
  const encoded = fragment ?? query;
  return <WithSession>{(session) => <ApproveScreen session={session} encoded={encoded} />}</WithSession>;
}

export default function Page() {
  return (
    <Suspense>
      <Approve />
    </Suspense>
  );
}
