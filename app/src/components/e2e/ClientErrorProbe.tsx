"use client";

// e2e/client-error.spec.ts (W7g task C): throws, on request, an error whose message carries every kind
// of private data the report sanitizer must remove (a contact name, a wallet address, a signature, an
// email, an amount, a long number, a URL with a query), during render (caught by app/error.tsx) or as
// an unhandled promise rejection (window listener). Only rendered with NIARA_E2E_PAGES=1.
import { useState } from "react";
import { probeMessage } from "./probe-secrets.ts";

function Thrower(): never {
  throw new Error(probeMessage("render"));
}

export function ClientErrorProbe() {
  const [boom, setBoom] = useState(false);
  return (
    <div className="space-y-2">
      <button type="button" data-testid="probe-render" onClick={() => setBoom(true)}>
        Throw during render
      </button>
      <button type="button" data-testid="probe-rejection" onClick={() => void Promise.reject(new TypeError(probeMessage("rejection")))}>
        Unhandled rejection
      </button>
      {boom ? <Thrower /> : null}
    </div>
  );
}
