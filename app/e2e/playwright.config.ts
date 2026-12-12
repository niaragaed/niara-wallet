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
const CROSS_BROWSER = /(browser-compat|language|receipt-png|upgrade-w7)\.spec\.ts/;

export default defineConfig({
  testDir: ".",
  testMatch: /.*\.spec\.ts/,
  workers: 1,
  fullyParallel: false,
  timeout: 10 * 60_000,
  expect: { timeout: 60_000 },
  reporter: [["list"]],
  use: {
    baseURL: "http://localhost:3000",
    trace: "retain-on-failure",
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
