// A page for the end-to-end test of client error reports only (e2e/client-error.spec.ts, W7g task C).
// It exists only when the server runs with NIARA_E2E_PAGES=1 (never set on Vercel); everywhere else it
// is a 404.
import { notFound } from "next/navigation";
import { ClientErrorProbe } from "@/components/e2e/ClientErrorProbe";

export const dynamic = "force-dynamic";

export default function ClientErrorTestPage() {
  if (process.env.NIARA_E2E_PAGES !== "1") notFound();
  return <ClientErrorProbe />;
}
