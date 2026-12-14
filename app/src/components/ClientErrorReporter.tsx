"use client";

// Reports errors that no error boundary catches (window "error" and "unhandledrejection") to
// /api/client-error, sanitized (lib/client-error.ts). Renders nothing.
import { useEffect } from "react";
import { reportClientError } from "@/lib/client-error-report";

export function ClientErrorReporter() {
  useEffect(() => {
    const onError = (e: ErrorEvent) => reportClientError("error", e.error ?? e.message);
    const onRejection = (e: PromiseRejectionEvent) => reportClientError("unhandledrejection", e.reason);
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);
  return null;
}
