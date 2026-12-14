// W7g task C: client error reports. The sanitizer (a contact name, a wallet address and a signature must
// not survive, nor an email, an amount, a long number, a URL query or a blob), the route patterns
// (checked against the app directory), the engine, the server's validation, and the route itself
// (same-origin, JSON only, size cap, per-IP limit, exactly one log line).
import { createHash } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_MESSAGE_CHARS,
  MAX_REPORT_BYTES,
  MAX_STACK_LINES,
  MAX_STACK_LINE_CHARS,
  OTHER_ROUTE,
  ROUTE_PATTERNS,
  buildReport,
  clientErrorLogLine,
  engineOf,
  parseReport,
  routePattern,
  sanitizeName,
  sanitizeStack,
  sanitizeText,
  type ClientErrorReport,
} from "../src/lib/client-error.ts";
import { CLIENT_ERROR_PER_IP, handleClientError } from "../src/lib/server/client-error-route.ts";
import { PROBE_SECRETS, probeMessage } from "../src/components/e2e/probe-secrets.ts";

const CONTACT = "Maria Contato Silva";
const WALLET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const SIGNATURE = "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW";
const BLOB = "eyJ3YWxsZXQiOiI3eEtYdGcyQ1c4N2Q5N1RYSlNEcGJENWpCa2hlVHFBODNUWlJ1Sm9zZ0FzVSJ9";
const SECRETS = [CONTACT, "Maria", "Silva", WALLET, SIGNATURE, BLOB, "maria@example.com", "123456789012", "SECRETQUERY", "12.5", "4096000"];
const CHROME = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";

function assertClean(text: string) {
  for (const s of SECRETS) assert.ok(!text.includes(s), `"${s}" survived in: ${text}`);
}

// ------------------------------------------------------------------ the sanitizer

test("sanitizeText: a contact name, a wallet address and a signature do not survive", () => {
  const out = sanitizeText(`Could not pay contact "${CONTACT}" at ${WALLET}: transaction ${SIGNATURE} failed`, MAX_MESSAGE_CHARS);
  assertClean(out);
  assert.equal(out, 'Could not pay contact "…" at [base58]: transaction [base58] failed');
});

test("sanitizeText: quoted text in every quote style, as engines and JSON echo it", () => {
  assert.equal(sanitizeText(`Cannot read properties of undefined (reading '${CONTACT}')`, 300), "Cannot read properties of undefined (reading '…')");
  assert.equal(sanitizeText(`Unexpected token 'M', "${CONTACT}" is not valid JSON`, 300), `Unexpected token '…', "…" is not valid JSON`);
  assert.equal(sanitizeText("name `Maria Contato Silva` taken", 300), "name `…` taken");
  assert.equal(sanitizeText(`a "quote with \\" escaped ${CONTACT}" end`, 300), 'a "…" end');
});

test("sanitizeText: emails, URL queries and fragments, key=value pairs, blobs, amounts and long numbers", () => {
  const out = sanitizeText(
    `user maria@example.com fetch https://h.example/api/x?api-key=SECRETQUERY#k=SECRETQUERY then ?token=SECRETQUERY and #a=${BLOB} ` +
      `box ${BLOB} amount 12.5 USDC, 4096000 lamports, id 123456789012`,
    MAX_MESSAGE_CHARS,
  );
  assertClean(out);
  assert.match(out, /\[email\]/);
  assert.match(out, /https:\/\/h\.example\/api\/x then/, "the URL keeps its scheme, host and path");
  assert.match(out, /\[query\]/);
  assert.match(out, /\[blob\]/);
  assert.match(out, /\[amount\]/);
  assert.match(out, /\[number\]/);
});

test("sanitizeText: what makes a report useful survives (names, engine messages, chunk files, positions)", () => {
  assert.equal(sanitizeText("Cannot read properties of null (reading '…')", 300), "Cannot read properties of null (reading '…')");
  assert.equal(sanitizeText("Minified React error #418; visit https://react.dev/errors/418?args[]=x for the full message", 300), "Minified React error #418; visit https://react.dev/errors/418 for the full message");
  assert.equal(
    sanitizeText("at useSyncExternalStoreWithSelector (https://wallet.example/_next/static/chunks/0f3e8c9b5d2a1e47.js:1:23456)", 300),
    "at useSyncExternalStoreWithSelector (https://wallet.example/_next/static/chunks/0f3e8c9b5d2a1e47.js:1:23456)",
  );
  assert.equal(sanitizeText("Failed to fetch", 300), "Failed to fetch");
});

// W7h task D: a 64-byte signature (an Ed25519 signature's size), fixed so its standard base64 has
// "+" and splits at "/" into pieces all shorter than 22 characters (11, 21, 7, 10, 16, 18): each piece
// alone used to survive.
const SIG64 = createHash("sha512").update("w7h-task-d-116").digest();
const SIG64_ENCODINGS = {
  base64: SIG64.toString("base64"),
  base64url: SIG64.toString("base64url"),
  hex: SIG64.toString("hex"),
};

test("sanitizeText: a 64-byte signature in standard base64, base64url or hex is removed whole", () => {
  assert.equal(SIG64.length, 64);
  const std = SIG64_ENCODINGS.base64;
  assert.ok(std.includes("+") && std.endsWith("=="), "the vector exercises + and padding");
  assert.ok(std.split("/").every((p) => p.replace(/=+$/, "").length < 22), "every piece between slashes is under 22 characters");
  for (const [name, enc] of Object.entries(SIG64_ENCODINGS)) {
    for (const [input, expected] of [
      [`signature ${enc} rejected`, "signature [blob] rejected"],
      [`Error: verify(${enc}) failed`, "Error: verify([blob]) failed"],
      [`sig=${enc}`, "sig=[blob]"],
      [`${enc}`, "[blob]"],
      [`at check (https://wallet.example/_next/static/chunks/0f3e8c9b5d2a1e47.js:1:2) ${enc}`, "at check (https://wallet.example/_next/static/chunks/0f3e8c9b5d2a1e47.js:1:2) [blob]"],
    ]) {
      const out = sanitizeText(input, MAX_MESSAGE_CHARS);
      assert.equal(out, expected, `${name}: ${input}`);
      // Nothing of it survives: no 6-character piece of the encoding is left anywhere.
      for (let i = 0; i + 6 <= enc.length; i++) assert.ok(!out.includes(enc.slice(i, i + 6)), `${name}: a piece survived in ${out}`);
    }
  }
  // A data: URL is not a URL whose path is kept: its payload is a blob.
  assert.equal(sanitizeText(`img data:image/png;base64,${SIG64_ENCODINGS.base64} bad`, 300), "img data:image/png;base64,[blob] bad");
});

test("sanitizeText: with '/' in the blob alphabet, paths and stack frames stay readable", () => {
  assert.equal(sanitizeText("at render (src/components/ContactSearch.tsx:12:3)", 300), "at render (src/components/ContactSearch.tsx:12:3)");
  assert.equal(
    sanitizeText("Failed to load https://wallet.example/_next/static/chunks/app/contacts/page.js", 300),
    "Failed to load https://wallet.example/_next/static/chunks/app/contacts/page.js",
  );
  // The price of judging runs whole: a bare path with a digit or a symbol (here "_") is a blob too.
  assert.equal(sanitizeText("Failed to load /_next/static/chunks/app/contacts/page.js", 300), "Failed to load [blob].js");
  assert.equal(sanitizeText("GET /api/rpc/getBlockHeight 503", 300), "GET /api/rpc/getBlockHeight 503");
  // Inside a URL, each path segment is judged alone: a token segment goes, the rest stays.
  assert.equal(
    sanitizeText(`at https://wallet.example/c/${SIG64_ENCODINGS.base64url}/view:1:2`, 300),
    "at https://wallet.example/c/[blob]/view:1:2",
  );
});

test("sanitizeText: control characters go and the length is capped", () => {
  assert.equal(sanitizeText("a\u0000b\u001bc", 300), "a b c");
  const long = sanitizeText("word ".repeat(200), MAX_MESSAGE_CHARS);
  assert.equal(long.length, MAX_MESSAGE_CHARS);
  assert.ok(long.endsWith("…"));
});

test("sanitizeStack: Chromium and Firefox frames, at most MAX_STACK_LINES lines of MAX_STACK_LINE_CHARS", () => {
  const chrome = `Error: pay "${CONTACT}" ${WALLET}\n    at pay (https://wallet.example/_next/static/chunks/0f3e8c9b5d2a1e47.js:1:2345)\n    at https://wallet.example/c/${WALLET}?x=${SIGNATURE}:3:4`;
  const lines = sanitizeStack(chrome);
  assert.deepEqual(lines, ['Error: pay "…" [base58]', "at pay (https://wallet.example/_next/static/chunks/0f3e8c9b5d2a1e47.js:1:2345)", "at https://wallet.example/c/[base58]"]);
  const firefox = `pay@https://wallet.example/_next/static/chunks/0f3e8c9b5d2a1e47.js:1:2345\n@https://wallet.example/contacts#k=${BLOB}:9:9`;
  assert.deepEqual(sanitizeStack(firefox), ["pay@https://wallet.example/_next/static/chunks/0f3e8c9b5d2a1e47.js:1:2345", "@https://wallet.example/contacts"]);
  const many = sanitizeStack(Array.from({ length: 40 }, (_, i) => `at f${i} (${"x".repeat(400)})`).join("\n"));
  assert.equal(many.length, MAX_STACK_LINES);
  assert.ok(many.every((l) => l.length <= MAX_STACK_LINE_CHARS));
  assert.deepEqual(sanitizeStack(undefined), []);
  assert.deepEqual(sanitizeStack(42), []);
});

test("sanitizeName: error class names only", () => {
  assert.equal(sanitizeName("TypeError"), "TypeError");
  assert.equal(sanitizeName("ChargeError"), "ChargeError");
  assert.equal(sanitizeName(`Error ${CONTACT}`), "Error");
  assert.equal(sanitizeName(WALLET.repeat(2)), "Error");
  assert.equal(sanitizeName(undefined), "Error");
});

// ------------------------------------------------------------------ route patterns

test("routePattern: dynamic segments become their name; query, fragment and unknown paths never pass", () => {
  assert.equal(routePattern("/"), "/");
  assert.equal(routePattern("/contacts"), "/contacts");
  assert.equal(routePattern("/contacts/"), "/contacts");
  assert.equal(routePattern(`/c/${WALLET}`), "/c/[reference]");
  assert.equal(routePattern(`/approve?a=${BLOB}#k=${BLOB}`), "/approve");
  assert.equal(routePattern(`/pay#${SIGNATURE}`), "/pay");
  assert.equal(routePattern(`/${WALLET}`), OTHER_ROUTE);
  assert.equal(routePattern(`/contacts/${CONTACT}`), OTHER_ROUTE);
});

test("ROUTE_PATTERNS lists exactly the app's pages (src/app/**/page.tsx)", () => {
  const appDir = fileURLToPath(new URL("../src/app/", import.meta.url));
  const pages: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name === "page.tsx") pages.push(`/${relative(appDir, dir).split(sep).filter(Boolean).join("/")}`.replace(/^\/$/, "/"));
    }
  };
  walk(appDir);
  assert.deepEqual([...pages].sort(), [...ROUTE_PATTERNS].sort());
});

// ------------------------------------------------------------------ engine and version

test("engineOf: engine and major version only", () => {
  assert.deepEqual(engineOf(CHROME), { engine: "blink", version: "159" });
  assert.deepEqual(engineOf("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0"), { engine: "blink", version: "159" });
  assert.deepEqual(engineOf("Mozilla/5.0 (X11; Linux x86_64; rv:159.0) Gecko/20100101 Firefox/159.0"), { engine: "gecko", version: "159" });
  assert.deepEqual(engineOf("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15"), { engine: "webkit", version: "26" });
  assert.deepEqual(engineOf("Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/159.0 Mobile/15E148 Safari/604.1"), { engine: "webkit", version: "26" });
  assert.deepEqual(engineOf("curl/8.0"), { engine: "other", version: "0" });
});

// ------------------------------------------------------------------ building and checking a report

test("buildReport: the browser's report of the e2e probe is clean; non-errors are described, not dumped", () => {
  const e = new Error(probeMessage("render"));
  const r = buildReport({ source: "boundary", error: e, pathname: `/c/${WALLET}`, userAgent: CHROME, build: "eea5671abcde" });
  assert.equal(r.route, "/c/[reference]");
  assert.equal(r.name, "Error");
  assert.equal(r.engine, "blink");
  assert.equal(r.build, "eea5671abcde");
  assert.match(r.message, /^E2E probe render: contact "…" wallet \[base58\] sig \[base58\] mail \[email\] amount \[amount\] n \[number\] url https:\/\/pay\.example\/c$/);
  const all = JSON.stringify(r);
  for (const s of Object.values(PROBE_SECRETS)) assert.ok(!all.includes(s), s);
  assert.ok(!all.includes("Maria"));
  assert.equal(buildReport({ source: "unhandledrejection", error: { contacts: [CONTACT] }, pathname: "/", userAgent: CHROME, build: "x" }).message, "non-error value (object)");
  assert.ok(!JSON.stringify(buildReport({ source: "unhandledrejection", error: { contacts: [CONTACT] }, pathname: "/", userAgent: CHROME, build: "x" })).includes("Maria"));
  assert.equal(buildReport({ source: "error", error: `bad ${WALLET}`, pathname: "/", userAgent: CHROME, build: "x" }).message, "bad [base58]");
  assert.equal(buildReport({ source: "error", error: null, pathname: "/", userAgent: CHROME, build: "bad build!" }).build, "unknown");
});

const good = (over: Partial<Record<keyof ClientErrorReport | "extra", unknown>> = {}) =>
  JSON.stringify({ v: 1, build: "eea5671abcde", route: "/contacts", source: "boundary", name: "TypeError", message: "x is undefined", stack: ["at f (https://w.example/a.js:1:2)"], engine: "gecko", version: "159", ...over });

test("parseReport: a forged report with raw private data is sanitized again on the server", () => {
  const r = parseReport(good({ name: `Error ${CONTACT}`, message: `pay "${CONTACT}" ${WALLET} ${SIGNATURE}`, stack: [`at https://w.example/c/${WALLET}?k=${BLOB}`], build: `${WALLET}!` }))!;
  assert.ok(r);
  assertClean(JSON.stringify(r));
  assert.equal(r.name, "Error");
  assert.equal(r.build, "unknown");
});

test("parseReport: anything that is not a report is refused", () => {
  for (const body of [
    "",
    "null",
    "[]",
    "not json",
    good({ v: 2 }),
    good({ source: "console" }),
    good({ engine: "netscape" }),
    good({ route: `/c/${WALLET}` }),
    good({ route: "/unknown" }),
    good({ message: 42 }),
    good({ stack: "at f" }),
    good({ stack: [1, 2] }),
  ]) {
    assert.equal(parseReport(body), null, body);
  }
  assert.equal(parseReport(good({ version: "15.4.1" }))!.version, "0");
  assert.equal(parseReport(good({ extra: CONTACT }))!.message, "x is undefined");
  assert.ok(!JSON.stringify(parseReport(good({ extra: CONTACT }))).includes("Maria"), "unknown fields are dropped");
});

test("clientErrorLogLine: one line, fixed prefix, JSON with the server build", () => {
  const line = clientErrorLogLine(parseReport(good({ stack: ["a", "b"] }))!, "srvbuild");
  assert.ok(!line.includes("\n"));
  assert.match(line, /^\[client-error\] \{/);
  const o = JSON.parse(line.slice("[client-error] ".length)) as Record<string, unknown>;
  assert.equal(o.server, "srvbuild");
  assert.deepEqual(Object.keys(o).sort(), ["build", "engine", "message", "name", "route", "server", "source", "stack", "v", "version"]);
});

// ------------------------------------------------------------------ the route

const ORIGIN = "https://wallet.example";
let ipSeq = 0;
function req(body: string, opts: { origin?: string | null; type?: string; ip?: string; length?: string } = {}) {
  const headers: Record<string, string> = { "content-type": opts.type ?? "application/json", "x-real-ip": opts.ip ?? `10.9.0.${++ipSeq}` };
  if (opts.origin !== null) headers.origin = opts.origin ?? ORIGIN;
  if (opts.length) headers["content-length"] = opts.length;
  return new Request(`${ORIGIN}/api/client-error`, { method: "POST", headers, body });
}

test("route: a same-origin report is logged as exactly one sanitized line and answered 204", async () => {
  const lines: string[] = [];
  const forged = good({ message: `pay "${CONTACT}" ${WALLET} sig ${SIGNATURE}` });
  const res = await handleClientError(req(forged), (l) => lines.push(l));
  assert.equal(res.status, 204);
  assert.equal(lines.length, 1);
  assertClean(lines[0]!);
  assert.match(lines[0]!, /"message":"pay \\"…\\" \[base58\] sig \[base58\]"/);
});

test("route: cross-origin, missing Origin, not JSON, too large and malformed are refused without a log line", async () => {
  const lines: string[] = [];
  const log = (l: string) => lines.push(l);
  assert.equal((await handleClientError(req(good(), { origin: "https://evil.example" }), log)).status, 403);
  assert.equal((await handleClientError(req(good(), { origin: null }), log)).status, 403);
  assert.equal((await handleClientError(req(good(), { type: "text/plain" }), log)).status, 415);
  assert.equal((await handleClientError(req(good(), { length: String(MAX_REPORT_BYTES + 1) }), log)).status, 413);
  assert.equal((await handleClientError(req(good({ message: "x".repeat(MAX_REPORT_BYTES) })), log)).status, 413, "the body is measured, not only Content-Length");
  assert.equal((await handleClientError(req("{"), log)).status, 400);
  assert.equal(lines.length, 0);
});

test("route: CLIENT_ERROR_PER_IP reports per IP, then 429 (other addresses unaffected)", async () => {
  const lines: string[] = [];
  const log = (l: string) => lines.push(l);
  const ip = "10.77.0.1";
  for (let i = 0; i < CLIENT_ERROR_PER_IP.max; i++) assert.equal((await handleClientError(req(good(), { ip }), log)).status, 204);
  assert.equal((await handleClientError(req(good(), { ip }), log)).status, 429);
  assert.equal((await handleClientError(req(good(), { ip: "10.77.0.2" }), log)).status, 204);
  assert.equal(lines.length, CLIENT_ERROR_PER_IP.max + 1);
});
