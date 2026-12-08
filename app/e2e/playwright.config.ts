import { defineConfig, devices } from "@playwright/test";

// The app must already be running on http://localhost:3000 (the only local
// origin the program's config accepts). See e2e/README.md.
//
// Projects (docs/compatibility.md): "chromium" runs every spec. Most specs need a passkey, which
// they create through Chromium's CDP virtual authenticator; Firefox and WebKit have no such thing in
// Playwright, so "firefox" and "webkit" run only the specs that need no passkey: the browser
// capability check, the language rule and the receipt PNG (every other spec, charge-link included,
// creates a wallet with a passkey first). Run one engine with `--project=firefox`.
const NO_PASSKEY = /(browser-compat|language|receipt-png)\.spec\.ts/;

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
    { name: "firefox", testMatch: NO_PASSKEY, use: { ...devices["Desktop Firefox"] } },
    {
      name: "webkit",
      testMatch: NO_PASSKEY,
      // E2E_WEBKIT_EXE: a launcher for hosts without WebKit's system packages (e2e/README.md).
      use: { ...devices["Desktop Safari"], launchOptions: process.env.E2E_WEBKIT_EXE ? { executablePath: process.env.E2E_WEBKIT_EXE } : {} },
    },
  ],
});
