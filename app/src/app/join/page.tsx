"use client";

import { JoinScreen } from "@/components/JoinScreen";
import { useHash } from "@/lib/use-hash";

export default function Page() {
  return <JoinScreen fragment={useHash()} />;
}
