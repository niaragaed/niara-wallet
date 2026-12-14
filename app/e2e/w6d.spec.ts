// W6d: Activity lists value movements and agent acts only; account events live in Settings > Account
// history; every agent act wears the Nia-Orb on both sides (the paying wallet and the receiving wallet);
// dates follow the app's language, never the browser's; the agent's key fits 2 lines on a phone.
//
// Chromium, Firefox and WebKit, phone and desktop width. The browser's locale is pt-BR throughout; the
// app is first in English (the default: no cookie) and then in Portuguese (the language switch).
//
// Two wallets, each with a passkey from Playwright's cross-browser virtual authenticator
// (context.credentials, as nia-orb.spec.ts). A gets an agent (added, paid B once, renewed), B receives.
// Screenshots go to E2E_SHOTS (default ~/niara-logs/e2e-local) as w6d-<engine>-<lang>-<size>-<what>.png.
//
// Needs (e2e/README.md): the local validator and the app on :3000 with the fake store.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";

const RPC = process.env.E2E_RPC_URL ?? "http://127.0.0.1:8899";
const SHOTS = process.env.E2E_SHOTS ?? `${homedir()}/niara-logs/e2e-local`;
const connection = new Connection(RPC, "confirmed");
const run = Date.now().toString(36).slice(-6);
let devices = 60;

const node = (args: string[]) => execFileSync(process.execPath, args, { cwd: import.meta.dirname, encoding: "utf8" }).trim();

type Lang = "en" | "pt";
const SIZES = { phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 900 } } as const;
const KEY_WIDTHS = [320, 360, 390, 430] as const;

// "Dec 7, 2026, 2:05 PM" / "7 de dez. de 2026, 14:05": the app's language, whatever the browser's.
const DATE = {
  en: /^[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2}\s[AP]M$/,
  pt: /^\d{1,2} de [a-zç]{3,5}\.? de \d{4},? \d{2}:\d{2}$/,
} as const;
const TEXT = {
  en: { created: "Agent created", renewed: "Agent renewed", paidByAgent: "Paid by your agent", history: "Account history", registered: "Payment key registered", walletCreated: "Wallet created" },
  pt: { created: "Agente criado", renewed: "Agente renovado", paidByAgent: "Pago pelo seu agente", history: "Histórico da conta", registered: "Chave de pagamento registrada", walletCreated: "Carteira criada" },
} as const;
const agentOf = (lang: Lang, alias: string) => (lang === "en" ? `@${alias}'s agent` : `Agente da @${alias}`);

async function device(browser: Browser) {
  // The browser says Portuguese (Brazil); the app must still start in English.
  const ctx = await browser.newContext({ locale: "pt-BR", extraHTTPHeaders: { "x-real-ip": `198.51.100.${++devices}` } });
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

async function shot(target: Page | Locator, engine: string, lang: Lang, size: string, what: string) {
  await target.screenshot({ path: `${SHOTS}/w6d-${engine}-${lang}-${size}-${what}.png` });
}

/** No sparkle icon (lucide Sparkles) on the page. */
async function noSparkle(page: Page, where: string) {
  await expect(page.locator("svg.lucide-sparkles, svg.lucide-sparkle, svg[class*='lucide-sparkle']"), `sparkle on ${where}`).toHaveCount(0);
}

/** Every date line is in the app's language, whole: no ellipsis in it and nothing clipped. */
async function datesAreWhole(scope: Locator, lang: Lang, what: string) {
  const texts = await scope.allTextContents();
  expect(texts.length, `${what}: date lines`).toBeGreaterThan(0);
  for (const text of texts) {
    expect(text.trim(), `${what}: the date is in ${lang}`).toMatch(DATE[lang]);
    expect(text).not.toContain("…");
  }
  for (const handle of await scope.elementHandles()) {
    const clipped = await handle.evaluate((el) => el.scrollWidth > el.clientWidth + 1 || getComputedStyle(el).textOverflow === "ellipsis");
    expect(clipped, `${what}: a date line is cut`).toBe(false);
  }
}

/** The key as the user sees it: its lines, whether the page scrolls sideways, whether it copies whole. */
async function keyLayout(page: Page, key: string) {
  const el = page.locator(`[data-testid=agent-address]`).first();
  await expect(el).toBeVisible();
  return el.evaluate((node, expected) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const tops = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top)));
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    const copied = sel.toString();
    sel.removeAllRanges();
    const style = getComputedStyle(node);
    return {
      lines: tops.size,
      text: node.textContent,
      copied,
      mono: /mono|courier|consolas|menlo/i.test(style.fontFamily),
      ellipsis: style.textOverflow === "ellipsis",
      clipped: (node as HTMLElement).scrollWidth > (node as HTMLElement).clientWidth + 1,
      sideways: document.documentElement.scrollWidth > window.innerWidth + 1,
      matches: node.textContent === expected,
    };
  }, key);
}

/** Activity on Home: only value movements and agent acts, each agent act with the orb. */
async function checkActivity(page: Page, lang: Lang, size: string, engine: string, aliasA: string) {
  const rows = page.getByTestId("activity-item");
  await expect(page.locator("[data-testid=activity-item][data-type=agent]")).toHaveCount(1, { timeout: 120_000 });
  // Account events are not here: no wallet-created row, no payment-key row, no policy row.
  await expect(page.locator("[data-testid=activity-item][data-type=action], [data-testid=activity-item][data-type=created]")).toHaveCount(0);
  await expect(rows.filter({ hasText: TEXT[lang].registered })).toHaveCount(0);
  await expect(rows.filter({ hasText: TEXT[lang].walletCreated })).toHaveCount(0);
  await noSparkle(page, `Home (${lang}, ${size})`);

  // The wallet whose agent acted: the counterparty as today, the orb, and "Paid by your agent".
  const paid = page.locator("[data-testid=activity-item][data-type=agent]");
  await expect(paid.getByTestId("activity-agent")).toBeVisible();
  await expect(paid.getByTestId("activity-agent")).toHaveAccessibleName(lang === "en" ? "AI agent" : "Agente de IA");
  await expect(paid.getByTestId("activity-paid-by-agent")).toHaveText(TEXT[lang].paidByAgent);
  await expect(paid.getByTestId("activity-name")).toContainText(/w6d-b-/);

  // The agent's configuration: created and renewed, each with the orb.
  const created = page.locator("[data-testid=activity-item][data-type=agentConfig][data-kind=created]");
  const renewed = page.locator("[data-testid=activity-item][data-type=agentConfig][data-kind=renewed]");
  await expect(created).toHaveCount(1);
  await expect(created.getByTestId("activity-name")).toHaveText(TEXT[lang].created);
  await expect(created.getByTestId("activity-agent")).toBeVisible();
  await expect(renewed).toHaveCount(1, { timeout: 60_000 });
  await expect(renewed.getByTestId("activity-name")).toHaveText(TEXT[lang].renewed);
  await expect(renewed.getByTestId("activity-agent")).toBeVisible();

  await datesAreWhole(page.getByTestId("activity-when"), lang, `Activity (${lang}, ${size})`);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "no sideways scroll").toBe(true);
  void aliasA;
  await shot(page.locator("section", { has: page.getByTestId("refresh") }), engine, lang, size, "activity");
}

/** Settings > Account history: the account events, newest first, each with the icon of its kind. */
async function checkAccountHistory(page: Page, lang: Lang, size: string, engine: string) {
  await noSparkle(page, `Settings (${lang}, ${size})`);
  await expect(page.getByText(TEXT[lang].history, { exact: true })).toBeVisible();
  const list = page.getByTestId("account-history");
  await expect(list).toBeVisible({ timeout: 120_000 });
  const items = page.getByTestId("account-history-item");
  const kinds = await items.evaluateAll((els) => els.map((e) => `${e.getAttribute("data-kind")}:${e.getAttribute("data-icon")}`));
  expect(kinds).toContain("created:wallet");
  expect(kinds).toContain("registerAlias:at");
  // Newest first: the payment key (registered right after the wallet was created) comes before it.
  expect(kinds.indexOf("registerAlias:at")).toBeLessThan(kinds.indexOf("created:wallet"));
  await expect(items.filter({ hasText: TEXT[lang].registered })).toHaveCount(1);
  await expect(items.filter({ hasText: TEXT[lang].walletCreated })).toHaveCount(1);
  for (const icon of await items.locator("svg").all()) await expect(icon).toBeVisible();
  await datesAreWhole(page.getByTestId("account-history-when"), lang, `Account history (${lang}, ${size})`);
  // The agent acts are not account events.
  await expect(items.filter({ hasText: TEXT[lang].created })).toHaveCount(0);
  await shot(list, engine, lang, size, "account-history");
}

/** The receipt of a row, with the agent's side, and its PNG. */
async function checkReceipt(page: Page, row: Locator, lang: Lang, size: string, engine: string, side: "payer" | "payee", title: string | null, what: string) {
  await row.getByTestId("activity-open").click();
  const receipt = page.getByTestId("receipt");
  await expect(receipt).toBeVisible();
  const agent = receipt.getByTestId("receipt-agent");
  await expect(agent).toHaveAttribute("data-side", side);
  await expect(agent.getByTestId("receipt-agent-orb")).toBeVisible();
  if (side === "payer") await expect(agent).toContainText(TEXT[lang].paidByAgent);
  if (title) await expect(receipt.getByTestId("receipt-name")).toHaveText(title);
  await datesAreWhole(receipt.getByTestId("receipt-when"), lang, `receipt (${lang}, ${size})`);
  await noSparkle(page, "receipt");
  await shot(receipt, engine, lang, size, `receipt-${what}`);
  // The picture: drawn by the browser's canvas; saved next to the screenshots.
  const [png] = await Promise.all([page.waitForEvent("download"), page.getByTestId("receipt-share").click()]);
  const file = `${SHOTS}/w6d-${engine}-${lang}-${size}-receipt-${what}.png`;
  await png.saveAs(file);
  const bytes = readFileSync(file);
  expect([...bytes.subarray(0, 8)], "a PNG").toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  expect(bytes.readUInt32BE(16), "the picture is 720 px wide, drawn at 2x").toBeGreaterThanOrEqual(720);
  await page.getByTestId("receipt-close").click();
  await expect(receipt).toHaveCount(0);
}

test("W6d: Activity, Account history, both sides of an agent act, dates in the app language, the agent key", async ({ browser, browserName }, testInfo) => {
  test.setTimeout(25 * 60_000);
  const engine = browserName;
  const aliasA = `w6d-a-${run}`;
  const aliasB = `w6d-b-${run}`;
  const a = await device(browser);
  const b = await device(browser);
  const pa = a.page;
  const pb = b.page;
  const walletA = await onboard(pa, aliasA);
  const walletB = await onboard(pb, aliasB);
  await faucet(pa);

  // ---- A's agent: added (7 days), pays B once, then renewed (same limits, 90 days)
  const agent = Keypair.generate();
  const agentFile = testInfo.outputPath("agent.json");
  writeFileSync(agentFile, JSON.stringify(Array.from(agent.secretKey)));
  await connection.confirmTransaction(await connection.requestAirdrop(agent.publicKey, LAMPORTS_PER_SOL), "confirmed");
  await pa.goto("/agents");
  await pa.getByTestId("agent-add").click();
  await pa.getByTestId("agent-key").fill(agent.publicKey.toBase58());
  await pa.getByTestId("agent-max").fill("5");
  await pa.getByTestId("agent-cap").fill("10");
  await pa.getByTestId("agent-expiry").selectOption("7");
  await pa.getByTestId("agent-save").click();
  await expect(pa.getByTestId("agent-done")).toHaveText("Agent saved", { timeout: 120_000 });
  const paid = JSON.parse(node(["agent-pay.ts", agentFile, walletA.toBase58(), walletB.toBase58(), "3000000", RPC])) as { ok: boolean };
  expect(paid.ok).toBe(true);
  const card = pa.locator(`[data-testid=agent-item][data-agent="${agent.publicKey.toBase58()}"]`);
  await card.getByTestId("agent-edit").click();
  await pa.getByTestId("agent-expiry").selectOption("90");
  await pa.getByTestId("agent-save").click();
  await expect(pa.getByTestId("agent-done")).toHaveText("Agent saved", { timeout: 120_000 });

  // ---- the agent's key: monospace, whole, exactly 2 lines at 320 px, 1 line on the desktop
  const key = agent.publicKey.toBase58();
  const layouts: Record<string, number> = {};
  for (const width of [...KEY_WIDTHS, 1280]) {
    await pa.setViewportSize({ width, height: 900 });
    await pa.goto("/agents");
    const k = await keyLayout(pa, key);
    layouts[width] = k.lines;
    expect(k.text, `${width}px: the key is whole`).toBe(key);
    expect(k.copied, `${width}px: copies whole`).toBe(key);
    expect(k.mono, `${width}px: monospace`).toBe(true);
    expect(k.ellipsis || k.clipped, `${width}px: no ellipsis, nothing cut`).toBe(false);
    expect(k.sideways, `${width}px: no sideways scroll`).toBe(false);
    expect(k.lines, `${width}px: at most 2 lines`).toBeLessThanOrEqual(2);
    if (width === 320) expect(k.lines, "320px: exactly 2 lines").toBe(2);
    if (width === 1280) expect(k.lines, "1280px: one line").toBe(1);
    await shot(pa.locator(`[data-testid=agent-item]`).first(), engine, "en", `w${width}`, "agent-key");
  }
  testInfo.annotations.push({ type: "agent-key-lines", description: JSON.stringify(layouts) });

  // ---- English (the default), on the phone and on the desktop; the browser says pt-BR
  const bRowEn = pb.locator("[data-testid=activity-item][data-type=received]").first();
  for (const [size, vp] of Object.entries(SIZES)) {
    await pa.setViewportSize(vp);
    await pa.goto("/");
    await expect(pa.locator("html")).toHaveAttribute("lang", "en");
    await checkActivity(pa, "en", size, engine, aliasA);
    await pa.goto("/settings");
    await checkAccountHistory(pa, "en", size, engine);
  }

  // The receiving wallet: titled "@alias's agent", with the orb, on the row and on the receipt.
  for (const [size, vp] of Object.entries(SIZES)) {
    await pb.setViewportSize(vp);
    await pb.goto("/");
    await expect(bRowEn.getByTestId("activity-name")).toHaveText(agentOf("en", aliasA), { timeout: 120_000 });
    await expect(bRowEn.getByTestId("activity-agent")).toBeVisible();
    await expect(bRowEn.getByTestId("activity-paid-by-agent")).toHaveCount(0);
    await noSparkle(pb, "B's Home");
    await datesAreWhole(pb.getByTestId("activity-when"), "en", `B's Activity (${size})`);
    await shot(pb.locator("section", { has: pb.getByTestId("refresh") }), engine, "en", size, "activity-payee");
    await checkReceipt(pb, bRowEn, "en", size, engine, "payee", agentOf("en", aliasA), "payee");
    await pb.goto("/settings");
    await expect(pb.getByTestId("account-history")).toBeVisible({ timeout: 120_000 });
    // B never had an agent act of its own: nothing agent-related in its account history.
    await expect(pb.getByTestId("account-history-item").filter({ hasText: /agent/i })).toHaveCount(0);
  }
  // The paying wallet's receipt: the counterparty as today, the orb, "Paid by your agent".
  for (const [size, vp] of Object.entries(SIZES)) {
    await pa.setViewportSize(vp);
    await pa.goto("/");
    await expect(pa.locator("[data-testid=activity-item][data-type=agent]")).toHaveCount(1, { timeout: 120_000 });
    await checkReceipt(pa, pa.locator("[data-testid=activity-item][data-type=agent]"), "en", size, engine, "payer", null, "payer");
  }

  // ---- Portuguese: the app's language switch (the browser said pt-BR all along)
  await pa.setViewportSize(SIZES.desktop);
  await pa.goto("/");
  await pa.getByRole("button", { name: "pt", exact: true }).click();
  await expect(pa.getByTestId("nav-settings")).toBeVisible();
  for (const [size, vp] of Object.entries(SIZES)) {
    await pa.setViewportSize(vp);
    // In-app navigation: the language lives in the page state (WebKit drops the Secure cookie on http://localhost).
    await pa.getByTestId("nav-home").click();
    await checkActivity(pa, "pt", size, engine, aliasA);
    await pa.getByTestId("nav-settings").click();
    await checkAccountHistory(pa, "pt", size, engine);
  }
  await pa.getByTestId("nav-home").click();
  await checkReceipt(pa, pa.locator("[data-testid=activity-item][data-type=agent]"), "pt", "phone", engine, "payer", null, "payer");
  await pa.getByTestId("nav-agents").click();
  await expect(pa.locator(`[data-testid=agent-item][data-agent="${key}"]`)).toBeVisible();
  // "Expira em 7 de dez. de 2026, 14:05": the expiry date in the app's language, whole.
  expect(await pa.locator("[data-testid=agent-item]").first().textContent()).toMatch(/\d{1,2} de [a-zç]{3,5}\.? de \d{4},? \d{2}:\d{2}/);
  await noSparkle(pa, "Agents (pt)");

  await pb.setViewportSize(SIZES.desktop);
  await pb.goto("/");
  await pb.getByRole("button", { name: "pt", exact: true }).click();
  for (const [size, vp] of Object.entries(SIZES)) {
    await pb.setViewportSize(vp);
    await pb.getByTestId("nav-home").click();
    const row = pb.locator("[data-testid=activity-item][data-type=received]").first();
    await expect(row.getByTestId("activity-name")).toHaveText(agentOf("pt", aliasA), { timeout: 120_000 });
    await expect(row.getByTestId("activity-agent")).toBeVisible();
    await datesAreWhole(pb.getByTestId("activity-when"), "pt", `B's Activity (pt, ${size})`);
    await shot(pb.locator("section", { has: pb.getByTestId("refresh") }), engine, "pt", size, "activity-payee");
    await checkReceipt(pb, row, "pt", size, engine, "payee", agentOf("pt", aliasA), "payee");
  }
  await a.ctx.close();
  await b.ctx.close();
});
