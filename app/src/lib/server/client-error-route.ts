// POST /api/client-error (W7g task C; the route file only calls this): one sanitized report of an error
// in the browser, logged as one structured line ("[client-error] {...}") so it shows in Vercel's runtime
// logs. Same-origin requests only (the Origin header must be this URL's origin), JSON only, at most
// MAX_REPORT_BYTES, and CLIENT_ERROR_PER_IP per IP. The report is checked and sanitized again here
// (lib/client-error.ts): nothing the browser sends is logged as it came. Answers 204 with no body.
// The server's RPC key never reaches the browser, but should an upstream text that echoed it ever end
// up in a report, it is removed before parsing (so no sanitizer cut can leave a piece of it) and again
// from the line logged (W7i task B, redactRpcKey).
import "server-only";
import { MAX_REPORT_BYTES, clientErrorLogLine, parseReport } from "../client-error.ts";
import { clientIp } from "./env.ts";
import { redactRpcKey } from "./rpc-config.ts";
import { sameOrigin } from "./botid-pass.ts";
import { STORE_MISSING_MESSAGE, hit, sharedStoreMissing } from "./rate-limit.ts";

/** Reports per IP: enough for a few broken pages, not for a flood of log lines. */
export const CLIENT_ERROR_PER_IP = { max: 20, windowSec: 600 };

/** The server's own build (the browser's may be older: a tab left open across a deployment). */
const SERVER_BUILD = process.env.NEXT_PUBLIC_NIARA_BUILD ?? "unknown";

const answer = (status: number, body?: unknown) =>
  body === undefined
    ? new Response(null, { status, headers: { "Cache-Control": "no-store" } })
    : Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function handleClientError(request: Request, log: (line: string) => void = (l) => console.error(l)): Promise<Response> {
  if (!sameOrigin(request)) return answer(403, { ok: false, code: "cross-origin" });
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return answer(415, { ok: false, code: "json-only" });
  if (Number(request.headers.get("content-length") ?? 0) > MAX_REPORT_BYTES) return answer(413, { ok: false, code: "too-large" });
  if (sharedStoreMissing()) return answer(503, { ok: false, code: "store-missing", error: STORE_MISSING_MESSAGE });
  if (await hit([{ name: "client-error:ip", key: clientIp(request.headers), ...CLIENT_ERROR_PER_IP }])) return answer(429, { ok: false, code: "rate-limited" });

  // Read at most MAX_REPORT_BYTES + 1 bytes, whatever Content-Length said (or did not say).
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_REPORT_BYTES) {
      await reader.cancel().catch(() => {});
      return answer(413, { ok: false, code: "too-large" });
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  const report = parseReport(redactRpcKey(new TextDecoder().decode(bytes), process.env));
  if (!report) return answer(400, { ok: false, code: "bad-request" });
  log(redactRpcKey(clientErrorLogLine(report, SERVER_BUILD), process.env));
  return answer(204);
}
