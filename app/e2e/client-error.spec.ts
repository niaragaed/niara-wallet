// W7g task C: client error reports, in Chromium, Firefox and WebKit. A test page (/e2e/client-error,
// served only with NIARA_E2E_PAGES=1) throws an error whose message carries a contact name, a wallet
// address, a signature, an email, an amount, a long number and a URL query:
//   1. during render: the error page shows, and the server logs EXACTLY ONE "[client-error]" line,
//      from the error boundary, with the route pattern, the engine, and none of that data;
//   2. as an unhandled promise rejection: exactly one more line, from the window listener.
// Needs (e2e/README.md): the app on :3000 started with NIARA_E2E_PAGES=1 and its output in the file
// named by E2E_SERVER_LOG (app-up.sh writes it). No wallet, chain or store is used.
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { PROBE_SECRETS } from "../src/components/e2e/probe-secrets.ts";

const LOG = process.env.E2E_SERVER_LOG ?? "";
const ENGINE = { chromium: "blink", firefox: "gecko", webkit: "webkit" } as const;

function reportLines(): string[] {
  return readFileSync(LOG, "utf8")
    .split("\n")
    .filter((l) => l.includes("[client-error] "));
}

/** Waits for the server's log to have `count` report lines, then 3 s more to prove no second line follows. */
async function linesAfter(page: Page, before: number, count: number): Promise<string[]> {
  await expect.poll(() => reportLines().length - before, { timeout: 30_000 }).toBeGreaterThanOrEqual(count);
  await page.waitForTimeout(3_000);
  return reportLines().slice(before);
}

function checkLine(line: string, kind: string, source: string, engine: string) {
  for (const [what, secret] of Object.entries(PROBE_SECRETS)) expect(line, `the ${what} must not reach the log`).not.toContain(secret);
  for (const word of ["Maria", "Silva", "SECRETQUERYVALUE"]) expect(line).not.toContain(word);
  const report = JSON.parse(line.slice(line.indexOf("[client-error] ") + "[client-error] ".length)) as Record<string, unknown>;
  expect(report).toMatchObject({ v: 1, route: "/e2e/client-error", source, engine });
  expect(String(report.message)).toBe(`E2E probe ${kind}: contact "…" wallet [base58] sig [base58] mail [email] amount [amount] n [number] url https://pay.example/c`);
  expect(String(report.version)).toMatch(/^[1-9]\d{0,3}$/);
  expect(String(report.build)).toMatch(/^[A-Za-z0-9._-]{1,40}$/);
  expect(Object.keys(report).sort()).toEqual(["build", "engine", "message", "name", "route", "server", "source", "stack", "v", "version"]);
}

test.beforeAll(() => {
  if (!LOG) throw new Error("set E2E_SERVER_LOG to the app server's log file (e2e/README.md)");
});

test("an error thrown during render shows the error page and gives exactly one sanitized log line", async ({ page }, testInfo) => {
  const engine = ENGINE[testInfo.project.name as keyof typeof ENGINE];
  await page.goto("/e2e/client-error");
  await expect(page.getByTestId("probe-render")).toBeVisible({ timeout: 120_000 });
  const before = reportLines().length;
  await page.getByTestId("probe-render").click();
  await expect(page.getByTestId("error-page")).toBeVisible();
  const lines = await linesAfter(page, before, 1);
  expect(lines, lines.join("\n")).toHaveLength(1);
  checkLine(lines[0]!, "render", "boundary", engine);
});

test("an unhandled rejection gives exactly one sanitized log line", async ({ page }, testInfo) => {
  const engine = ENGINE[testInfo.project.name as keyof typeof ENGINE];
  await page.goto("/e2e/client-error");
  await expect(page.getByTestId("probe-rejection")).toBeVisible({ timeout: 120_000 });
  const before = reportLines().length;
  await page.getByTestId("probe-rejection").click();
  const lines = await linesAfter(page, before, 1);
  expect(lines, lines.join("\n")).toHaveLength(1);
  checkLine(lines[0]!, "rejection", "unhandledrejection", engine);
  expect(lines[0]).toContain('"name":"TypeError"');
});
