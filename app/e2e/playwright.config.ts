import { defineConfig, devices } from "@playwright/test";

// The app must already be running on http://localhost:3000 (the only local
// origin the program's config accepts). See e2e/README.md.
//
// Projects (docs/compatibility.md): "chromium" runs every spec. Most specs need a passkey, which
// they create through Chromium's CDP virtual authenticator; Firefox and WebKit have no such thing in
// Playwright, so "firefox" and "webkit" run only the specs that need no passkey: the browser
// capability check, the language rule and the receipt PNG (every other spec, charge-link included,
// creates a wallet with a passkey first). Run one engine with `--project=firefox`.
// upgrade-w7.spec.ts (W7d) runs in all three: its passkeys come from Playwright's cross-browser
// virtual authenticator (context.credentials), which has no PRF, the local-key case it tests.
// client-error.spec.ts (W7g) runs in all three: it needs no wallet.
// loans.spec.ts runs in all three too: its page test needs no wallet, and its tab test makes one with
// context.credentials, as nia-orb.spec.ts does.
const CROSS_BROWSER = /(botid|browser-compat|client-error|language|loans|nia-orb|receipt-png|upgrade-w7|w6d|w6f)\.spec\.ts/;

// Failure evidence (W7f): every failed attempt keeps its trace, video and screenshot in its own folder
// under the output directory; specs that start servers write their logs there too
// (testInfo.outputPath). E2E_OUTPUT_DIR moves it out of the checkout, one folder per run, so a rerun
// cannot overwrite the evidence of an earlier failure (Playwright empties the output directory when
// a run starts).
const OUTPUT_DIR = process.env.E2E_OUTPUT_DIR || "test-results";

export default defineConfig({
  testDir: ".",
  testMatch: /.*\.spec\.ts/,
  workers: 1,
  fullyParallel: false,
  timeout: 10 * 60_000,
  expect: { timeout: 60_000 },
  reporter: [["list"]],
  outputDir: OUTPUT_DIR,
  use: {
    // E2E_BASE_URL: a deployment to run a spec against (botid.spec.ts measures the BotID pass there).
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
    trace: "retain-on-failure",
    video: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", testMatch: CROSS_BROWSER, use: { ...devices["Desktop Firefox"] } },
    {
      name: "webkit",
      testMatch: CROSS_BROWSER,
      // E2E_WEBKIT_EXE: a launcher for hosts without WebKit's system packages (e2e/README.md).
      use: { ...devices["Desktop Safari"], launchOptions: process.env.E2E_WEBKIT_EXE ? { executablePath: process.env.E2E_WEBKIT_EXE } : {} },
    },
  ],
});
