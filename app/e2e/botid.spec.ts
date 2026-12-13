// W7f task C: the BotID pass in Chromium, Firefox and WebKit (no passkey needed).
//
// Locally (next start, off Vercel) BotID's challenge script does not exist, so the background
// POST /api/botid gets no pass: the spec checks that this costs nothing. The page works, its chain
// reads go through, no other request carries BotID's headers or waits for it, and no pass cookie
// is set. Against a Vercel deployment (E2E_BASE_URL=https://..., see e2e/README.md) the same spec
// records whether this engine passed BotID Basic (the HttpOnly niara_bp cookie) and prints it; a
// real browser is expected to pass, and E2E_EXPECT_BOTID_PASS=1 makes that an assertion.
import { expect, test } from "@playwright/test";

const REMOTE = Boolean(process.env.E2E_BASE_URL);

test("the BotID pass is asked in the background and never gets in the way", async ({ page, context, browserName }) => {
  test.setTimeout(5 * 60_000);
  const botid: { status: number; headers: string[] }[] = [];
  const others: string[] = [];
  page.on("request", (r) => {
    const h = r.headers();
    const url = new URL(r.url());
    if (url.pathname !== "/api/botid" && ("x-is-human" in h || "x-path" in h)) others.push(`${r.method()} ${url.pathname}`);
  });
  page.on("response", async (r) => {
    if (new URL(r.url()).pathname === "/api/botid") botid.push({ status: r.status(), headers: Object.keys(r.request().headers()).filter((k) => k.startsWith("x-")) });
  });

  await page.goto("/");
  // The app answers and reads the chain while BotID runs (or fails) in the background.
  await expect(page.getByTestId("start-create")).toBeVisible({ timeout: 120_000 });
  const rpc = await page.evaluate(async () => {
    const r = await fetch("/api/rpc", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getBlockHeight", params: [] }) });
    return r.status;
  });
  expect(rpc).toBe(200);

  // The background attempt starts about 3 s after load (providers.tsx).
  await expect.poll(() => botid.length, { timeout: 30_000 }).toBeGreaterThan(0).catch(() => undefined);
  const pass = (await context.cookies()).some((c) => c.name === "niara_bp");
  const attempted = botid.length > 0;
  console.log(`${browserName}: /api/botid ${attempted ? `answered ${botid[0]!.status} (BotID headers: ${botid[0]!.headers.join(",") || "none"})` : "request not completed (challenge script unavailable)"}; pass cookie: ${pass ? "yes" : "no"}; other requests with BotID headers: ${others.length}`);

  expect(others).toEqual([]); // BotID touches /api/botid only
  if (attempted) expect(botid[0]!.status).toBe(204);
  if (!REMOTE) expect(pass).toBe(false); // off Vercel nobody passes, and nothing breaks
  if (REMOTE && process.env.E2E_EXPECT_BOTID_PASS === "1") expect(pass).toBe(true);
});
