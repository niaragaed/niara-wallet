// W6f: the Statement (Extrato) is money in and money out only; Charges follows each charge as created,
// paid or cancelled, with the Nia-Orb when an agent created or cancelled it; Agents > Agent history holds
// the configuration events (created, limits changed, renewed, revoked) with the orb and the date and time
// in the app language; and the program-version guard says so, instead of sending, when the deployed
// program lacks execute_proposal.
//
// Chromium, Firefox and WebKit (passkeys from context.credentials as w6d.spec.ts). The browser's locale is
// pt-BR; the app is first in English (the default) and then in Portuguese (the language switch).
// Needs (e2e/README.md): the local validator and the app on :3000 with the fake store.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";

const RPC = process.env.E2E_RPC_URL ?? "http://127.0.0.1:8899";
const SHOTS = process.env.E2E_SHOTS ?? `${homedir()}/niara-logs/e2e-local`;
const connection = new Connection(RPC, "confirmed");
const run = Date.now().toString(36).slice(-6);
let devices = 120;

const node = (args: string[]) => execFileSync(process.execPath, args, { cwd: import.meta.dirname, encoding: "utf8" }).trim();
const json = <T>(args: string[]) => JSON.parse(node(args)) as T;

type Lang = "en" | "pt";
const DATE = {
  en: /^[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2}\s[AP]M$/,
  pt: /^\d{1,2} de [a-zç]{3,5}\.? de \d{4},? \d{2}:\d{2}$/,
} as const;
const TEXT = {
  en: {
    statement: "Statement",
    agentHistory: "Agent history",
    agent: { created: "Agent created", limits: "Agent limits changed", renewed: "Agent renewed", revoked: "Agent revoked" },
    steps: { createdByAgent: "Created by your agent", paid: "Paid", cancelledByAgent: "Cancelled by your agent" },
    status: { open: "Open", paid: "Paid", revoked: "Cancelled" },
    paidByAgent: "Paid by your agent",
    guard: /has not been upgraded[^]*Nothing was signed or sent/,
  },
  pt: {
    statement: "Extrato",
    agentHistory: "Histórico do agente",
    agent: { created: "Agente criado", limits: "Limites do agente alterados", renewed: "Agente renovado", revoked: "Agente revogado" },
    steps: { createdByAgent: "Criada pelo seu agente", paid: "Paga", cancelledByAgent: "Cancelada pelo seu agente" },
    status: { open: "Aberta", paid: "Paga", revoked: "Cancelada" },
    paidByAgent: "Pago pelo seu agente",
    guard: /não foi atualizado[^]*Nada foi assinado nem enviado/,
  },
} as const;
const agentOf = (lang: Lang, alias: string) => (lang === "en" ? `@${alias}'s agent` : `Agente da @${alias}`);

/**
 * WebKit only: keeps the charges session cookie that WebKit would drop on http://localhost, where the
 * app sets it Secure (Chromium and Firefox keep it). The same step as upgrade-w7.spec.ts; production is HTTPS.
 */
async function keepSessionCookie(ctx: BrowserContext) {
  await ctx.route("**/api/charges/**", async (route) => {
    const res = await route.fetch();
    const all = res.headersArray();
    const cookies = all.filter((h) => h.name.toLowerCase() === "set-cookie").map((h) => h.value);
    if (cookies.length === 0) return route.fulfill({ response: res });
    for (const c of cookies) {
      const [pair, ...attrs] = c.split(";").map((x) => x.trim());
      const eq = pair!.indexOf("=");
      const name = pair!.slice(0, eq);
      const value = pair!.slice(eq + 1);
      const attr = (k: string) => attrs.find((a) => a.toLowerCase().startsWith(`${k.toLowerCase()}=`))?.split("=")[1];
      const maxAge = Number(attr("Max-Age") ?? "0");
      if (!value || maxAge <= 0) await ctx.clearCookies({ name });
      else await ctx.addCookies([{ name, value, domain: "localhost", path: attr("Path") ?? "/", httpOnly: true, secure: false, sameSite: "Strict", expires: Math.floor(Date.now() / 1000) + maxAge }]);
    }
    const headers: Record<string, string> = {};
    for (const h of all) if (h.name.toLowerCase() !== "set-cookie") headers[h.name] = h.value;
    return route.fulfill({ response: res, headers });
  });
}

async function device(browser: Browser) {
  const ctx = await browser.newContext({ locale: "pt-BR", extraHTTPHeaders: { "x-real-ip": `198.51.100.${++devices}` } });
  if (browser.browserType().name() === "webkit") await keepSessionCookie(ctx);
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

async function shot(target: Page | Locator, engine: string, lang: Lang, what: string) {
  await target.screenshot({ path: `${SHOTS}/w6f-${engine}-${lang}-${what}.png` });
}

async function datesAreWhole(scope: Locator, lang: Lang, what: string) {
  const texts = await scope.allTextContents();
  expect(texts.length, `${what}: date lines`).toBeGreaterThan(0);
  for (const text of texts) expect(text.trim(), `${what}: the date is in ${lang}`).toMatch(DATE[lang]);
}

async function saveAgent(page: Page) {
  await page.getByTestId("agent-save").click();
  await expect(page.getByTestId("agent-done")).toHaveText("Agent saved", { timeout: 120_000 });
}

test("W6f: Statement is money only; Charges follows created, paid, cancelled; Agent history holds the configuration", async ({ browser, browserName }, testInfo) => {
  test.setTimeout(25 * 60_000);
  const engine = browserName;
  const aliasA = `w6f-a-${run}`;
  const aliasB = `w6f-b-${run}`;
  const a = await device(browser);
  const b = await device(browser);
  const pa = a.page;
  const pb = b.page;
  const walletA = await onboard(pa, aliasA);
  await onboard(pb, aliasB);
  const walletB = new PublicKey((await pb.getByTestId("wallet-address").textContent())!.trim());
  await faucet(pa);

  // ---- A's agent: created, pays B once, renewed, limits changed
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
  await saveAgent(pa);
  expect(json<{ ok: boolean }>(["agent-pay.ts", agentFile, walletA.toBase58(), walletB.toBase58(), "3000000", RPC]).ok).toBe(true);

  // ---- the agent's charges: one stays open, one it cancels, one a plain wallet pays
  const open = json<{ ok: boolean; reference: string }>(["agent-charge.ts", "create", agentFile, walletA.toBase58(), "1000000", "w6f open", RPC]);
  const cancelled = json<{ ok: boolean; reference: string }>(["agent-charge.ts", "create", agentFile, walletA.toBase58(), "2000000", "w6f cancelled", RPC]);
  const settled = json<{ ok: boolean; reference: string }>(["agent-charge.ts", "create", agentFile, walletA.toBase58(), "4000000", "w6f paid", RPC]);
  expect([open.ok, cancelled.ok, settled.ok]).toEqual([true, true, true]);
  expect(json<{ ok: boolean }>(["agent-charge.ts", "revoke", agentFile, walletA.toBase58(), cancelled.reference, RPC]).ok).toBe(true);
  const payerFile = testInfo.outputPath("payer.json");
  const payer = Keypair.generate();
  writeFileSync(payerFile, JSON.stringify(Array.from(payer.secretKey)));
  const mintAuthority = `${homedir()}/niara-logs/e2e-local/local-mint-authority.json`;
  expect(json<{ ok: boolean }>(["charge-pay.ts", "fund", payerFile, mintAuthority, "10", RPC]).ok).toBe(true);
  const query = new URLSearchParams({ recipient: walletA.toBase58(), amount: "4", "spl-token": "8iWQ7VxYrkUv471vEoZ664eLwDzWinPiCJpRvcTUA24y", reference: settled.reference, label: "w6f paid" });
  const href = `solana:${encodeURIComponent(`http://localhost:3000/api/pay?${query}`)}`;
  const requested = json<{ ok: boolean; error?: string; message?: string }>(["charge-pay.ts", "request", payerFile, href, RPC]);
  expect(requested.ok, JSON.stringify(requested)).toBe(true);

  // ---- the owner renews the agent (same limits, later expiry), changes its limits, then revokes it
  await pa.goto("/agents");
  const card = pa.locator(`[data-testid=agent-item][data-agent="${agent.publicKey.toBase58()}"]`);
  await card.getByTestId("agent-edit").click();
  await pa.getByTestId("agent-expiry").selectOption("90");
  await saveAgent(pa);
  await card.getByTestId("agent-edit").click();
  await pa.getByTestId("agent-max").fill("6");
  await saveAgent(pa);
  await card.getByTestId("agent-revoke").click();
  await expect(pa.getByTestId("agent-done")).toHaveText("Agent revoked", { timeout: 120_000 });

  // ================== English, then Portuguese
  for (const lang of ["en", "pt"] as const) {
    const t = TEXT[lang];
    if (lang === "pt") {
      await pa.goto("/");
      await pa.getByRole("button", { name: "pt", exact: true }).click();
      await expect(pa.getByTestId("nav-settings")).toBeVisible();
      await pa.getByTestId("nav-home").click();
    } else await pa.goto("/");

    // ---- Statement: money rows only. A's: the faucet, the agent's payment (orb), the charge paid (money in).
    const statement = pa.locator("section", { has: pa.getByTestId("refresh") });
    await expect(statement.getByText(t.statement, { exact: true })).toBeVisible();
    const rows = pa.getByTestId("activity-item");
    await expect(rows).toHaveCount(3, { timeout: 120_000 });
    const types = await rows.evaluateAll((els) => els.map((e) => e.getAttribute("data-type")));
    expect(types.sort(), "only money rows").toEqual(["agent", "received", "received"]);
    await expect(pa.locator("[data-testid=activity-item][data-type=agentConfig], [data-testid=activity-item][data-type=agentCharge], [data-testid=activity-item][data-type=action]")).toHaveCount(0);
    await expect(rows.filter({ hasText: /charge|cobran|agent created|agente criado/i })).toHaveCount(0);
    const paid = pa.locator("[data-testid=activity-item][data-type=agent]");
    await expect(paid.getByTestId("activity-agent")).toBeVisible();
    await expect(paid.getByTestId("activity-paid-by-agent")).toHaveText(t.paidByAgent);
    // Money in from a charge paid by a plain wallet: a row without the orb.
    await expect(pa.locator("[data-testid=activity-item][data-type=received]").getByTestId("activity-agent")).toHaveCount(0);
    await datesAreWhole(pa.getByTestId("activity-when"), lang, `Statement (${lang})`);
    await shot(statement, engine, lang, "statement");

    // The payee: money from an agent, with the orb on its side too.
    if (lang === "pt") {
      await pb.goto("/");
      await pb.getByRole("button", { name: "pt", exact: true }).click();
      await pb.getByTestId("nav-home").click();
    } else await pb.goto("/");
    const bRow = pb.locator("[data-testid=activity-item][data-type=received]").filter({ has: pb.getByTestId("activity-agent") });
    await expect(bRow.getByTestId("activity-name")).toHaveText(agentOf(lang, aliasA), { timeout: 120_000 });
    await expect(pb.locator("[data-testid=activity-item]:not([data-type=received])")).toHaveCount(0);

    // ---- Charges: created, paid or cancelled, with the orb for what the agent created or cancelled.
    // In-app navigation: the language lives in the page state (WebKit drops the Secure cookie on http://localhost).
    await pa.getByTestId("nav-receive").click();
    await pa.getByTestId("receive-tab-charges").click();
    // The list is private: one passkey tap opens it (unless this device already holds a session).
    const openList = pa.getByTestId("charges-open");
    await expect(openList.or(pa.getByTestId("charges-list"))).toBeVisible({ timeout: 60_000 });
    if (await openList.isVisible()) await openList.click();
    const rowOf = (reference: string) => pa.locator(`[data-testid=charge-row][data-reference="${reference}"]`);
    await expect(rowOf(open.reference)).toHaveAttribute("data-status", "open", { timeout: 120_000 });
    await expect(rowOf(cancelled.reference)).toHaveAttribute("data-status", "revoked", { timeout: 120_000 });
    await expect(rowOf(settled.reference)).toHaveAttribute("data-status", "paid", { timeout: 120_000 });
    for (const [ref, status] of [[open.reference, "open"], [cancelled.reference, "revoked"], [settled.reference, "paid"]] as const) {
      await expect(rowOf(ref).getByTestId("charge-status")).toHaveText(t.status[status]);
    }
    const steps = (reference: string) => rowOf(reference).getByTestId("charge-step");
    // Open: created by the agent.
    await expect(steps(open.reference)).toHaveCount(1);
    await expect(steps(open.reference).first()).toHaveAttribute("data-step", "created");
    await expect(steps(open.reference).first().getByTestId("charge-step-name")).toHaveText(t.steps.createdByAgent);
    await expect(steps(open.reference).first().getByTestId("charge-step-orb")).toBeVisible();
    // Cancelled: created by the agent, cancelled by the agent, an orb on each.
    await expect(steps(cancelled.reference)).toHaveCount(2, { timeout: 60_000 });
    await expect(steps(cancelled.reference).nth(0)).toHaveAttribute("data-step", "created");
    await expect(steps(cancelled.reference).nth(1)).toHaveAttribute("data-step", "cancelled");
    await expect(steps(cancelled.reference).nth(1).getByTestId("charge-step-name")).toHaveText(t.steps.cancelledByAgent);
    await expect(rowOf(cancelled.reference).getByTestId("charge-step-orb")).toHaveCount(2);
    // Paid (settled): created by the agent (orb), then paid (no orb: a plain wallet paid it).
    await expect(steps(settled.reference)).toHaveCount(2, { timeout: 60_000 });
    await expect(steps(settled.reference).nth(0)).toHaveAttribute("data-step", "created");
    await expect(steps(settled.reference).nth(1)).toHaveAttribute("data-step", "paid");
    await expect(steps(settled.reference).nth(1).getByTestId("charge-step-name")).toHaveText(t.steps.paid);
    await expect(rowOf(settled.reference).getByTestId("charge-step-orb")).toHaveCount(1);
    await datesAreWhole(pa.getByTestId("charge-step-when"), lang, `Charges (${lang})`);
    await shot(pa.getByTestId("charges-list"), engine, lang, "charges");

    // ---- Agent history: newest first, the orb on each, the date in the app language.
    await pa.getByTestId("nav-agents").click();
    const history = pa.getByTestId("agent-history");
    await expect(history).toBeVisible({ timeout: 120_000 });
    await expect(pa.getByText(t.agentHistory, { exact: true })).toBeVisible();
    const items = pa.getByTestId("agent-history-item");
    await expect(items).toHaveCount(4, { timeout: 60_000 });
    expect(await items.evaluateAll((els) => els.map((e) => e.getAttribute("data-kind")))).toEqual(["revoked", "limits", "renewed", "created"]);
    for (const [n, kind] of (["revoked", "limits", "renewed", "created"] as const).entries()) {
      await expect(items.nth(n).getByTestId("agent-history-name")).toContainText(t.agent[kind]);
      await expect(items.nth(n).getByTestId("agent-history-orb")).toBeVisible();
    }
    await datesAreWhole(pa.getByTestId("agent-history-when"), lang, `Agent history (${lang})`);
    // Nothing of an agent's configuration, nor a charge, sits in Settings > Account history as an agent act.
    await shot(history, engine, lang, "agent-history");
    await pa.getByTestId("nav-home").click();
  }
  await a.ctx.close();
  await b.ctx.close();
});

test("W6f: the program-version guard says so instead of sending, with an older program", async ({ browser, request }, testInfo) => {
  test.setTimeout(10 * 60_000);
  const alias = `w6f-g-${run}`;
  const d = await device(browser);
  const page = d.page;
  const wallet = await onboard(page, alias);
  await faucet(page);
  const agent = Keypair.generate();
  const agentFile = testInfo.outputPath("agent.json");
  writeFileSync(agentFile, JSON.stringify(Array.from(agent.secretKey)));
  await connection.confirmTransaction(await connection.requestAirdrop(agent.publicKey, LAMPORTS_PER_SOL), "confirmed");
  await page.goto("/agents");
  await page.getByTestId("agent-add").click();
  await page.getByTestId("agent-key").fill(agent.publicKey.toBase58());
  await page.getByTestId("agent-max").fill("5");
  await page.getByTestId("agent-cap").fill("10");
  await page.getByTestId("agent-expiry").selectOption("7");
  await saveAgent(page);

  // The server reads the deployed program (the build on the local validator has execute_proposal).
  const real = await request.get("/api/program");
  expect(real.ok()).toBe(true);
  const info = (await real.json()) as { sha256: string; capabilities: Record<string, boolean>; source: string };
  expect(info.sha256).toMatch(/^[0-9a-f]{64}$/);
  expect(info.capabilities.executeProposal).toBe(true);

  const approveUrl = node(["../scripts/approval-link.ts", agentFile, "--wallet", wallet.toBase58(), "--to", Keypair.generate().publicKey.toBase58(), "--amount", "8", "--currency", "USDT", "--url", RPC, "--note", "Over my limit"]);
  const link = new URLSearchParams(new URL(approveUrl).hash.slice(1)).get("a")!;

  // An older program (the answer the server would give for a binary without execute_proposal): the app says so.
  const older = { ...info, known: null, source: "scan", capabilities: { ...info.capabilities, executeProposal: false } };
  for (const lang of ["en", "pt"] as const) {
    await page.route("**/api/program", (route) => route.fulfill({ json: older }));
    await page.goto(`/approve#a=${link}`);
    if (lang === "pt") await page.getByRole("button", { name: "pt", exact: true }).click();
    const problem = page.getByTestId("approve-problem");
    await expect(problem).toBeVisible({ timeout: 120_000 });
    await expect(problem).toHaveText(TEXT[lang].guard);
    await expect(page.getByTestId("approve-confirm")).toBeDisabled();
    await expect(page.getByTestId("approve-done")).toHaveCount(0);
    await page.screenshot({ path: `${SHOTS}/w6f-${browserNameOf(testInfo)}-${lang}-guard.png` });
    await page.unroute("**/api/program");
  }

  // With the real answer (the program has it) the same link is ready to approve. A full load: the page keeps the answer it had.
  await page.goto("/");
  await page.goto(`/approve#a=${link}`);
  await expect(page.getByTestId("approve-confirm")).toBeEnabled({ timeout: 120_000 });
  await expect(page.getByTestId("approve-problem")).toHaveCount(0);
  await d.ctx.close();
});

const browserNameOf = (testInfo: { project: { name: string } }) => testInfo.project.name;
