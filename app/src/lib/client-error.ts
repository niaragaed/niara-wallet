// Client error reports (W7g task C). Vercel's logs show server errors only, so an error in the browser
// (an error page, an unhandled rejection) left no trace. The browser now sends a small, sanitized
// report to the same-origin POST /api/client-error, which logs it as one structured line.
//
// Privacy: a report carries the build id, the route PATTERN (never the path itself: /c/<reference>
// becomes /c/[reference]; no query, no fragment), the error's name, a sanitized message and stack,
// what raised it, and the browser engine and its major version. Nothing else: no contact, amount,
// address, key, signature, cookie, user agent string, language or screen. The same sanitizer runs in
// the browser (so raw text never leaves it) and again on the server (which never trusts the client).
//
// What the sanitizer removes (sanitizeText): the query and fragment of every URL, quoted text (where
// a name, a JSON value or a property read shows up in a message), email addresses, query-like
// key=value pairs, base58 runs of 32+ characters (addresses, keys, signatures), runs of 22+
// characters of the standard or url-safe base64 alphabet (hex included) with a digit or a symbol,
// removed whole (blobs, tokens, signatures; inside a URL, path segment by segment), amounts with a currency, decimal
// numbers and numbers of 9+ digits. App code never puts user data in an error message unquoted
// (every interpolation in src/lib is a field name, a limit or a public value): keep it that way.

export const CLIENT_ERROR_PATH = "/api/client-error";
/** The largest body the route reads, in bytes (a report is far smaller: the caps below). */
export const MAX_REPORT_BYTES = 8 * 1024;
export const MAX_MESSAGE_CHARS = 300;
export const MAX_STACK_LINES = 15;
export const MAX_STACK_LINE_CHARS = 200;
/** Reports one page load may send: a loop of errors must not become a loop of requests. */
export const MAX_REPORTS_PER_PAGE = 3;

/**
 * What raised a report. "caught" (W7j task B): an error a screen caught itself and could only show as a
 * generic sentence or a raw message (lib/error-text.ts): no error boundary or window listener sees it.
 */
export const SOURCES = ["boundary", "global-boundary", "error", "unhandledrejection", "caught"] as const;
export type ErrorSource = (typeof SOURCES)[number];
export const ENGINES = ["blink", "gecko", "webkit", "other"] as const;
export type Engine = (typeof ENGINES)[number];

/**
 * Every page route of the app (src/app/**\/page.tsx), dynamic segments in brackets. A path that
 * matches none is reported as OTHER_ROUTE, never as itself. test/client-error.test.ts checks this
 * list against the app directory.
 */
export const ROUTE_PATTERNS = [
  "/",
  "/agents",
  "/allowance",
  "/approve",
  "/c/[reference]",
  "/cards",
  "/charges",
  "/contacts",
  "/cosign",
  "/e2e/client-error",
  "/join",
  "/loans",
  "/pay",
  "/receive",
  "/settings",
  "/setup",
  "/sign",
] as const;
export const OTHER_ROUTE = "(other)";

export interface ClientErrorReport {
  v: 1;
  build: string;
  route: string;
  source: ErrorSource;
  name: string;
  message: string;
  stack: string[];
  engine: Engine;
  version: string;
}

/** The route pattern of a pathname (any query or fragment is dropped first). */
export function routePattern(pathname: string): string {
  const segs = String(pathname).split(/[?#]/, 1)[0]!.split("/").filter(Boolean);
  for (const pattern of ROUTE_PATTERNS) {
    const ps = pattern.split("/").filter(Boolean);
    if (ps.length === segs.length && ps.every((p, i) => p.startsWith("[") || p === segs[i])) return pattern;
  }
  return OTHER_ROUTE;
}

const BASE58_RUN = /[1-9A-HJ-NP-Za-km-z]{32,}/g;
const BASE58_ONLY = /^[1-9A-HJ-NP-Za-km-z]{32,}$/;
// Blobs (W7h task D): one maximal run of the standard and the url-safe base64 alphabets together
// ("+", "/", "-", "_", "=" padding; hex and base58 are subsets), judged WHOLE, at 22 characters or
// more (a 128-bit token in unpadded base64url). Before W7h "/" was left out, so standard base64
// split at every "/" into pieces under 22 characters that survived, and the base58 rule ran first
// and cut hex and base64 at every 0, O, I and l, leaving short pieces too.
// The price: a bare path (no scheme) with a digit or a symbol, 22+ characters between dots, is a
// blob too ("/_next/static/chunks/x" becomes "[blob]"); browsers report chunks and frames as URLs.
const BLOB_RUN = /[A-Za-z0-9+/_-]{22,}={0,2}/;
// Inside a URL, "/" separates path segments, judged one by one: a chunk name such as
// 0f3e8c9b5d2a1e47.js and the path stay readable, a token segment goes.
const URL_RUN = /\b(?:https?|wss?|blob|file):\/\/[^\s"'`<>()]*/;
const URL_TOKEN = /^(?:https?|wss?|blob|file):\/\//i;
const SEGMENT_RUN = /[A-Za-z0-9+_-]{22,}={0,2}/g;

/** One run: a base58 run of 32+ is [base58]; one with a digit or a symbol is a [blob]; letters only (and "/") are kept. */
function judgeRun(run: string): string {
  if (BASE58_ONLY.test(run)) return "[base58]";
  // "/" alone is not a sign of a blob: a letters-only path such as components/ContactSearch is kept.
  if (/[0-9_+=-]/.test(run)) return "[blob]";
  return run.replace(BASE58_RUN, "[base58]");
}

const RULES: Array<[RegExp, string | ((m: string, ...groups: string[]) => string)]> = [
  // URLs keep their scheme, host and path; the query and the fragment go.
  [/\b((?:https?|wss?|blob|file):\/\/[^\s?#"'`<>()]*)[?#][^\s"'`<>()]*/gi, "$1"],
  // Quoted text: user input echoed by a message, JSON values, the property in "reading 'x'".
  [/"(?:[^"\\\n]|\\.)*"/g, '"…"'],
  [/'(?:[^'\\\n]|\\.)*'/g, "'…'"],
  [/`(?:[^`\\\n]|\\.)*`/g, "`…`"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, "[email]"],
  // A query or fragment outside a URL (e.g. "?api-key=…", "#k=…").
  [/[?#&;][A-Za-z0-9_.[\]-]+=[^\s"'`<>()&]*/g, "[query]"],
  // URLs (their query and fragment are gone already) segment by segment; any other text by whole runs.
  // A run with neither a digit nor a symbol is a long identifier (a function name): kept.
  [
    new RegExp(`${URL_RUN.source}|${BLOB_RUN.source}`, "gi"),
    (m) => (URL_TOKEN.test(m) ? m.replace(SEGMENT_RUN, judgeRun) : judgeRun(m)),
  ],
  [/\b\d+(?:[.,]\d+)?\s?(?:SOL|USDC|USDT|EURC|EURCV|BRS|BRL|USD|EUR|BTC|cbBTC|lamports?)\b/gi, "[amount]"],
  [/\d+[.,]\d+/g, "[number]"],
  [/\d{9,}/g, "[number]"],
];

/** Removes from one piece of text everything that could identify a person, a wallet or a secret. */
export function sanitizeText(text: string, maxChars: number): string {
  let s = String(text).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ");
  for (const [re, to] of RULES) s = s.replace(re, to as string);
  s = s.trim();
  return s.length > maxChars ? `${s.slice(0, maxChars - 1)}…` : s;
}

/** A stack as at most MAX_STACK_LINES sanitized lines (the first line, which repeats the message, too). */
export function sanitizeStack(stack: unknown): string[] {
  if (typeof stack !== "string" && !Array.isArray(stack)) return [];
  const lines = (Array.isArray(stack) ? stack.map(String) : stack.split("\n")).map((l) => l.trim()).filter(Boolean);
  return lines.slice(0, MAX_STACK_LINES).map((l) => sanitizeText(l, MAX_STACK_LINE_CHARS));
}

/** An error's name if it looks like one (TypeError, ChargeError…), else "Error". */
export function sanitizeName(name: unknown): string {
  return typeof name === "string" && /^[A-Za-z][A-Za-z0-9_$]{0,39}$/.test(name) ? name : "Error";
}

/**
 * The engine and its major version, from a user agent string; nothing else of it is kept. iOS
 * browsers are all WebKit (the version is Safari's or iOS's).
 */
export function engineOf(userAgent: string): { engine: Engine; version: string } {
  const ua = String(userAgent);
  const major = (re: RegExp) => re.exec(ua)?.[1]?.slice(0, 4) ?? "0";
  if (/iPhone|iPad|iPod/.test(ua)) return { engine: "webkit", version: /Version\/\d/.test(ua) ? major(/Version\/(\d+)/) : major(/OS (\d+)_/) };
  if (/Firefox\/\d/.test(ua)) return { engine: "gecko", version: major(/Firefox\/(\d+)/) };
  if (/(?:Chrome|Chromium|Edg|OPR)\/\d/.test(ua)) return { engine: "blink", version: major(/(?:Chrome|Chromium)\/(\d+)/) };
  if (/AppleWebKit\/\d/.test(ua)) return { engine: "webkit", version: /Version\/\d/.test(ua) ? major(/Version\/(\d+)/) : major(/AppleWebKit\/(\d+)/) };
  return { engine: "other", version: "0" };
}

/** The build id: letters, digits, dot, dash, underscore; anything else is "unknown". */
export function sanitizeBuild(build: unknown): string {
  return typeof build === "string" && /^[A-Za-z0-9._-]{1,40}$/.test(build) ? build : "unknown";
}

/** Builds the report of one error in the browser (already sanitized). */
export function buildReport(input: { source: ErrorSource; error: unknown; pathname: string; userAgent: string; build: string }): ClientErrorReport {
  const e = input.error;
  const isErr = typeof e === "object" && e !== null;
  const rawMessage = isErr && typeof (e as { message?: unknown }).message === "string" ? (e as { message: string }).message : typeof e === "string" ? e : `non-error value (${e === null ? "null" : typeof e})`;
  const { engine, version } = engineOf(input.userAgent);
  return {
    v: 1,
    build: sanitizeBuild(input.build),
    route: routePattern(input.pathname),
    source: input.source,
    name: isErr ? sanitizeName((e as { name?: unknown }).name) : "NonError",
    message: sanitizeText(rawMessage, MAX_MESSAGE_CHARS),
    stack: sanitizeStack(isErr ? (e as { stack?: unknown }).stack : undefined),
    engine,
    version,
  };
}

/**
 * The server's reading of a posted report: every field checked, the free text sanitized again. Null
 * when it is not a report (the route answers 400).
 */
export function parseReport(body: string): ClientErrorReport | null {
  let o: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    o = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  if (o.v !== 1) return null;
  if (!(SOURCES as readonly unknown[]).includes(o.source)) return null;
  if (!(ENGINES as readonly unknown[]).includes(o.engine)) return null;
  if (typeof o.route !== "string" || !([...ROUTE_PATTERNS, OTHER_ROUTE] as readonly string[]).includes(o.route)) return null;
  if (typeof o.message !== "string") return null;
  if (o.stack !== undefined && !(Array.isArray(o.stack) && o.stack.every((l) => typeof l === "string"))) return null;
  return {
    v: 1,
    build: sanitizeBuild(o.build),
    route: o.route,
    source: o.source as ErrorSource,
    name: sanitizeName(o.name),
    message: sanitizeText(o.message, MAX_MESSAGE_CHARS),
    stack: sanitizeStack(o.stack ?? []),
    engine: o.engine as Engine,
    version: typeof o.version === "string" && /^\d{1,4}$/.test(o.version) ? o.version : "0",
  };
}

/** The one log line of a report: a fixed prefix and a JSON object (no newline inside). */
export function clientErrorLogLine(report: ClientErrorReport, serverBuild: string): string {
  return `[client-error] ${JSON.stringify({ ...report, server: sanitizeBuild(serverBuild) })}`;
}
