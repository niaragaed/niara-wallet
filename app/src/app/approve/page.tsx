"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { ApproveScreen } from "@/components/ApproveScreen";
import { WithSession } from "@/components/WithSession";

function Approve() {
  const encoded = useSearchParams().get("a");
  return <WithSession>{(session) => <ApproveScreen session={session} encoded={encoded} />}</WithSession>;
}

export default function Page() {
  return (
    <Suspense>
      <Approve />
    </Suspense>
  );
}
