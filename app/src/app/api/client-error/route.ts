// POST /api/client-error (W7g task C): sanitized browser error reports, one log line each
// (lib/server/client-error-route.ts).
import { handleClientError } from "@/lib/server/client-error-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return handleClientError(request);
}
