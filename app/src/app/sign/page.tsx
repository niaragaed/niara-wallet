"use client";

import { SignScreen } from "@/components/SignScreen";

// No WithSession here: a device with no wallet can still sign with a passkey on another device.
export default function Page() {
  return <SignScreen />;
}
