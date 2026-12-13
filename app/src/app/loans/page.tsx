"use client";

import { LoansScreen } from "@/components/LoansScreen";

// No session needed: the page shows no wallet data, only what Niara Loans will do.
export default function Page() {
  return <LoansScreen />;
}
