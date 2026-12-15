// W6c task D: the Nia-Orb marks the Agents area and everything an agent does, in Chromium, Firefox and WebKit.
//
// One wallet is created with a passkey (Playwright's cross-browser virtual authenticator,
// context.credentials: the same one upgrade-w7.spec.ts uses), funded from the faucet, and given an agent
// (agent_transfer signed by the agent's own key through agent-pay.ts). Then:
//   - the robot icon (lucide Bot) is nowhere in the app;
//   - the header navigation shows the orb next to "Agents" / "Agentes" (desktop and mobile), not instead of it;
//   - the Agents screen: the empty state has the large orb, the agent card the small one;
//   - Activity: the agent's transfer and the "Agent added" event show the orb; an event that is not about an
//     agent ("Payment key registered") does not;
//   - the receipt of the agent's transfer shows it.
// Screenshots (light and dark, mobile and desktop) go to E2E_SHOTS as w6c-<engine>-<scheme>-<size>-<what>.png.
//
// Needs (e2e/README.md): the local validator and the app on :3000 with the fake store.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";

const RPC = process.env.E2E_RPC_URL ?? "http://127.0.0.1:8899";
const SHOTS = process.env.E2E_SHOTS ?? null;
const connection = new Connection(RPC, "confirmed");
const run = Date.now().toString(36).slice(-6);
let devices = 40;

const node = (args: string[]) => execFileSync(process.execPath, args, { cwd: import.meta.dirname, encoding: "utf8" }).trim();

async function device(browser: import("@playwright/test").Browser) {
  // Each device sends its own documentation-range address so the per-IP budgets do not add up (upgrade-w7.spec.ts).
  const ctx = await browser.newContext({ extraHTTPHeaders: { "x-real-ip": `198.51.100.${++devices}` } });
  await ctx.credentials.install();
  const page = await ctx.newPage();
  page.on("dialog", (d) => void d.accept());
  return { ctx, page };
}

async function onboard(page: Page, alias: string): Promise<PublicKey> {
  await page.goto("/");
  await page.getByTestId("start-create").click();
  await page.getByTestId("create-wallet").click();
  await page.getByTestId("alias-input").fill(alias);
  await page.getByTestId("alias-register").click();
  await page.getByTestId("go-home").click();
  return new PublicKey((await page.getByTestId("wallet-address").textContent())!.trim());
}

async function faucet(page: Page) {
  await page.getByTestId("faucet").click();
  await expect(page.getByTestId("usdt-balance")).toHaveText("US$ 100.00 USDT");
}

const ORB = "svg[aria-label='AI agent'], svg[aria-label='Agente de IA']";
const PAGES = ["/", "/pay", "/receive", "/cards", "/agents", "/settings"];
const SIZES = { desktop: { width: 1280, height: 900 }, mobile: { width: 390, height: 844 } } as const;

async function noRobot(page: Page, where: string) {
  // lucide-react draws the robot as <svg class="lucide lucide-bot">.
  await expect(page.locator("svg.lucide-bot, svg[class*='lucide-bot']"), `robot icon on ${where}`).toHaveCount(0);
}

async function shot(page: Page, engine: string, scheme: string, size: string, what: string, target: { screenshot(options: { path: string }): Promise<unknown> } = page) {
  if (SHOTS) await target.screenshot({ path: `${SHOTS}/w6c-${engine}-${scheme}-${size}-${what}.png` });
}

/** The orb in the nav sits beside the label, vertically centred on it, big enough for the face to read. */
async function checkNav(page: Page, label: string) {
  const link = page.getByTestId("nav-agents");
  await link.scrollIntoViewIfNeeded();
  await expect(link).toContainText(label);
  const orb = link.getByTestId("nav-agents-orb");
  await expect(orb).toBeVisible();
  await expect(orb).toHaveAccessibleName(/AI agent|Agente de IA/);
  const o = (await orb.boundingBox())!;
  const l = (await link.boundingBox())!;
  expect(o.width).toBeGreaterThanOrEqual(20);
  expect(Math.abs(o.y + o.height / 2 - (l.y + l.height / 2))).toBeLessThanOrEqual(4);
  // The label text is to the right of the orb: the orb does not replace it.
  const text = (await link.locator("xpath=.//span").first().boundingBox())!;
  expect(o.x + o.width).toBeLessThanOrEqual(text.x + text.width);
  // And no other nav item has one.
  await expect(page.getByTestId("nav-pay").locator(ORB)).toHaveCount(0);
  await expect(page.getByTestId("nav-home").locator(ORB)).toHaveCount(0);
}

test("the Nia-Orb marks Agents, agent transfers, agent events and their receipt; no robot icon", async ({ browser, browserName }, testInfo) => {
  test.setTimeout(20 * 60_000);
  const engine = browserName;
  const a = await device(browser);
  const b = await device(browser);
  const pa = a.page;

  const walletA = await onboard(pa, `orb-a-${run}`);
  const walletB = await onboard(b.page, `orb-b-${run}`);
  await faucet(pa);
  await faucet(b.page);

  // ---- no robot, anywhere; the nav, on the desktop and on the phone, in both languages
  for (const [name, vp] of Object.entries(SIZES)) {
    await pa.setViewportSize(vp);
    for (const p of PAGES) {
      await pa.goto(p);
      await expect(pa.getByTestId("nav-agents")).toBeVisible();
      await noRobot(pa, `${p} (${name})`);
      await checkNav(pa, "Agents");
    }
  }
  await pa.setViewportSize(SIZES.desktop);
  await pa.goto("/agents");
  await pa.getByRole("button", { name: "pt", exact: true }).click();
  await expect(pa.getByTestId("nav-agents")).toContainText("Agentes");
  await checkNav(pa, "Agentes");
  await pa.setViewportSize(SIZES.mobile);
  await checkNav(pa, "Agentes");
  await pa.getByRole("button", { name: "en", exact: true }).click();
  await expect(pa.getByTestId("nav-agents")).toContainText("Agents");
  await pa.setViewportSize(SIZES.desktop);

  // ---- the Agents screen: large orb in the empty state, small in the title
  await pa.goto("/agents");
  const empty = pa.getByTestId("agents-empty");
  await expect(empty).toBeVisible();
  const big = (await empty.getByTestId("agents-empty-orb").boundingBox())!;
  expect(big.width).toBeGreaterThanOrEqual(96);
  await expect(empty.locator("svg[viewBox='0 0 512 512']")).toHaveCount(1);
  await expect(pa.getByTestId("agents-title-orb")).toBeVisible();
  await noRobot(pa, "/agents empty");
  for (const scheme of ["light", "dark"] as const) {
    await pa.emulateMedia({ colorScheme: scheme });
    for (const [size, vp] of Object.entries(SIZES)) {
      await pa.setViewportSize(vp);
      await shot(pa, engine, scheme, size, "agents-empty");
    }
  }
  await pa.setViewportSize(SIZES.desktop);

  // ---- an agent: added by the owner (an "Agent added" event), then its card
  const agent = Keypair.generate();
  const agentFile = testInfo.outputPath("agent.json");
  writeFileSync(agentFile, JSON.stringify(Array.from(agent.secretKey)));
  await connection.confirmTransaction(await connection.requestAirdrop(agent.publicKey, LAMPORTS_PER_SOL), "confirmed");
  await pa.getByTestId("agent-add").click();
  await pa.getByTestId("agent-key").fill(agent.publicKey.toBase58());
  await pa.getByTestId("agent-max").fill("5");
  await pa.getByTestId("agent-cap").fill("10");
  await pa.getByTestId("agent-save").click();
  await expect(pa.getByTestId("agent-done")).toHaveText("Agent saved", { timeout: 120_000 });
  const card = pa.locator(`[data-testid=agent-item][data-agent="${agent.publicKey.toBase58()}"]`);
  await expect(card).toBeVisible();
  const cardOrb = card.getByTestId("agent-orb");
  await expect(cardOrb).toBeVisible();
  expect((await cardOrb.boundingBox())!.width).toBeGreaterThanOrEqual(28);
  await expect(pa.getByTestId("agents-empty")).toHaveCount(0);
  await noRobot(pa, "/agents with an agent");

  // ---- the agent pays, with its own key
  const paid = JSON.parse(node(["agent-pay.ts", agentFile, walletA.toBase58(), walletB.toBase58(), "3000000", RPC])) as { ok: boolean; sig?: string };
  expect(paid.ok).toBe(true);

  // ---- Activity: the transfer and the event show the orb; an unrelated event does not
  await pa.goto("/");
  const transfer = pa.locator("[data-testid=activity-item][data-type=agent]");
  await expect(transfer).toHaveCount(1, { timeout: 120_000 });
  const rowOrb = transfer.getByTestId("activity-agent");
  await expect(rowOrb).toHaveAccessibleName("AI agent");
  expect((await rowOrb.boundingBox())!.width).toBeGreaterThanOrEqual(28);
  // its own colors: the cream of the orb's shell, not the red of a sent transfer
  await expect(transfer.locator(".text-negative svg")).toHaveCount(0);
  const added = pa.locator("[data-testid=activity-item][data-type=agentConfig]").filter({ hasText: "Agent created" });
  await expect(added).toHaveCount(1);
  await expect(added.getByTestId("activity-agent")).toBeVisible();
  expect((await added.getByTestId("activity-agent").boundingBox())!.width).toBeGreaterThanOrEqual(28);
  // W6d: account events (Payment key registered, Wallet created, ...) are not in Activity at all.
  await expect(pa.locator("[data-testid=activity-item][data-type=action], [data-testid=activity-item][data-type=created]")).toHaveCount(0);
  await expect(pa.locator("[data-testid=activity-item][data-type=sent], [data-testid=activity-item][data-type=received]").getByTestId("activity-agent")).toHaveCount(0);
  await noRobot(pa, "/ with activity");
  const activity = pa.locator("section", { has: pa.getByTestId("refresh") });

  // ---- the receipt of the agent's transfer
  await transfer.getByTestId("activity-open").click();
  const receipt = pa.getByTestId("receipt");
  await expect(receipt).toBeVisible();
  await expect(receipt.getByTestId("receipt-agent")).toBeVisible();
  const ro = receipt.getByTestId("receipt-agent-orb");
  await expect(ro).toHaveAccessibleName("AI agent");
  expect((await ro.boundingBox())!.width).toBeGreaterThanOrEqual(28);
  await pa.getByTestId("receipt-close").click();

  // ---- screenshots: light/dark x mobile/desktop of the nav + Agents + Activity + receipt
  for (const scheme of ["light", "dark"] as const) {
    await pa.emulateMedia({ colorScheme: scheme });
    for (const [size, vp] of Object.entries(SIZES)) {
      await pa.setViewportSize(vp);
      await pa.goto("/agents");
      await expect(card).toBeVisible();
      await shot(pa, engine, scheme, size, "agents");
      await pa.goto("/");
      await expect(transfer).toHaveCount(1, { timeout: 120_000 });
      await shot(pa, engine, scheme, size, "activity", activity);
      await transfer.getByTestId("activity-open").click();
      await expect(receipt).toBeVisible();
      await shot(pa, engine, scheme, size, "receipt", receipt);
      await pa.getByTestId("receipt-close").click();
    }
  }

  // ---- W7j task B: a read that fails once on arrival does not stall Home. W6e's first Chromium run
  // saw "Something went wrong" and Activity "Loading…" for the whole 120 s wait: a first load that
  // failed with an error other than "busy" was never retried, and the 15 s poll does nothing until
  // balances have been shown once. Here the first activity read gets a JSON-RPC error inside HTTP 200
  // (as a node that cannot serve a read for a moment answers): the error is reported to the server
  // (source "caught", with the RPC code), and Home recovers by itself, without a reload.
  await pa.emulateMedia({ colorScheme: "light" });
  let injected = 0;
  await pa.route("**/api/rpc", async (route) => {
    const body = route.request().postData() ?? "";
    if (injected === 0 && body.includes('"getSignaturesForAddress"')) {
      injected++;
      const id = (JSON.parse(body) as { id?: unknown }).id ?? null;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32009, message: "Slot 42 was skipped, or missing in long-term storage" } }),
      });
      return;
    }
    await route.fallback();
  });
  const report = pa.waitForRequest((r) => r.url().endsWith("/api/client-error") && r.method() === "POST", { timeout: 30_000 });
  await pa.goto("/");
  const sent = JSON.parse((await report).postData() ?? "{}") as { source?: string; message?: string; route?: string };
  expect(sent.source).toBe("caught");
  expect(sent.route).toBe("/");
  expect(String(sent.message)).toContain("-32009");
  expect(injected).toBe(1);
  await expect(pa.getByTestId("home-error")).toHaveText("Something went wrong");
  // Recovered without a reload: the agent's row is back and the error is gone.
  await expect(transfer).toHaveCount(1, { timeout: 30_000 });
  await expect(pa.getByTestId("home-error")).toHaveCount(0);
  await pa.unroute("**/api/rpc");

  await a.ctx.close();
  await b.ctx.close();
});
