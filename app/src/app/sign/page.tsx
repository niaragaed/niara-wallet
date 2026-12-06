"use client";

import { SignScreen } from "@/components/SignScreen";

// No WithSession here: /sign answers the Exchange even when this device has no wallet (no_wallet).
export default function Page() {
  return <SignScreen />;
}
