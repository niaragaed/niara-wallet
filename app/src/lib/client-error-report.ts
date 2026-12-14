// The browser side of client error reports (W7g task C; lib/client-error.ts says what a report holds).
// Fire-and-forget: a report that cannot be sent is dropped, and reporting never throws.
import { CLIENT_ERROR_PATH, MAX_REPORTS_PER_PAGE, buildReport, type ErrorSource } from "./client-error.ts";

/** The build this bundle came from (next.config.ts sets it at build time). */
export const BUILD_ID = process.env.NEXT_PUBLIC_NIARA_BUILD ?? "unknown";

const seen = new Set<string>();
let sent = 0;

/** Sends one sanitized report of `error`, at most MAX_REPORTS_PER_PAGE per page load and once per name and message. */
export function reportClientError(source: ErrorSource, error: unknown): void {
  try {
    if (typeof window === "undefined" || typeof fetch !== "function") return;
    const report = buildReport({ source, error, pathname: window.location.pathname, userAgent: navigator.userAgent, build: BUILD_ID });
    // The same error can reach both an error boundary and a window listener: one report.
    const key = `${report.name}\n${report.message}`;
    if (seen.has(key) || sent >= MAX_REPORTS_PER_PAGE) return;
    seen.add(key);
    sent += 1;
    void fetch(CLIENT_ERROR_PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(report),
      credentials: "same-origin",
      cache: "no-store",
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Reporting must never become a second error.
  }
}
