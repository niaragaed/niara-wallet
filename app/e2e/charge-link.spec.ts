// The charge link /c/<reference> for a payer WITHOUT a Niara wallet (local validator only):
// the page shows the on-chain amount and recipient, its "pay with another wallet" link equals its QR
// and the owner's request, and decodes to /api/pay with the on-chain recipient, amount, mint and
// reference; an ordinary keypair (as Phantom would be) pays through /api/pay; the page flips to Paid
// and a reload answers 410. A revoked charge answers 410, an unknown one 404 (in Portuguese for a
// Portuguese browser). With E2E_STORE_URL (the app on e2e/fake-upstash.ts), a label tampered in the
// store is hidden while the charge stays payable.
//
// Screenshots for the report go to E2E_SHOTS (a directory) when it is set.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { Keypair } from "@solana/web3.js";

const RPC = process.env.E2E_RPC_URL ?? "http://127.0.0.1:8899";
const STORE = process.env.E2E_STORE_URL ?? null;
const SHOTS = process.env.E2E_SHOTS ?? null;
const USDT_MINT = "8iWQ7VxYrkUv471vEoZ664eLwDzWinPiCJpRvcTUA24y";
const run = Date.now().toString(36).slice(-6);
const alias = `e2e-c-${run}`;

const node = (args: string[]) => execFileSync(process.execPath, args, { cwd: import.meta.dirname, encoding: "utf8" }).trim();
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
};

async function withAuthenticator(context: BrowserContext, page: Page) {
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
}

async function createCharge(owner: Page, amount: string, message: string) {
  await owner.goto("/receive");
  await owner.getByTestId("charge-amount").fill(amount);
  await owner.getByTestId("charge-message").fill(message);
  await owner.getByTestId("charge-create").click();
  await expect(owner.getByTestId("charge-waiting")).toBeVisible();
  const request = await owner.getByTestId("charge-url").inputValue();
  const link = (await owner.getByTestId("charge-short-link-url").textContent())!.trim();
  return { request, link, reference: link.split("/c/")[1]! };
}

async function store(command: string[]): Promise<unknown> {
  const res = await fetch(STORE!, { method: "POST", headers: { Authorization: "Bearer e2e", "Content-Type": "application/json" }, body: JSON.stringify(command) });
  return ((await res.json()) as { result: unknown }).result;
}

test("charge link: any Solana Pay wallet, no Niara wallet in the browser", async ({ browser }, testInfo) => {
  test.skip(!/^http:\/\/(127\.0\.0\.1|localhost):/.test(RPC), "local validator only (the payer gets test USDT from the local mint authority)");
  test.setTimeout(8 * 60_000);
  const mintAuthority = `${process.env.HOME}/niara-logs/e2e-local/local-mint-authority.json`;
  expect(existsSync(mintAuthority), mintAuthority).toBe(true);

  // The owner: a Niara wallet with a payment key.
  const ownerCtx = await browser.newContext();
  const owner = await ownerCtx.newPage();
  await withAuthenticator(ownerCtx, owner);
  await owner.goto("/");
  await owner.getByTestId("start-create").click();
  await owner.getByTestId("create-wallet").click();
  await owner.getByTestId("alias-input").fill(alias);
  await owner.getByTestId("alias-register").click();
  await owner.getByTestId("go-home").click();
  const wallet = (await owner.getByTestId("wallet-address").textContent())!.trim();

  // 1. An open charge; the owner's screen leads with the /c/ link.
  const c1 = await createCharge(owner, "2.5", "Coffee");
  await expect(owner.getByTestId("charge-short-link")).toBeVisible();
  await expect(owner.getByTestId("charge-short-link-whatsapp")).toBeVisible();
  await expect(owner.getByTestId("charge-request-copy")).toContainText("Copy Solana Pay request");
  await expect(owner.getByTestId("charge-request-hint")).toContainText("do not paste it in a Send field");
  await shot(owner, "after-charge-screen");

  // 2. The payer: a browser with no Niara wallet.
  const payerCtx = await browser.newContext();
  const payer = await payerCtx.newPage();
  const first = await payer.goto(c1.link);
  expect(first!.status()).toBe(200);
  await expect(payer.getByTestId("charge-link-amount")).toHaveText("2.5 USDT");
  await expect(payer.getByTestId("charge-link-recipient")).toContainText(alias);
  await expect(payer.getByTestId("charge-link-message")).toHaveText("Coffee");
  const other = payer.getByTestId("charge-link-pay-other");
  await expect(other).toBeVisible();
  await expect(other).toHaveAttribute("data-primary", "true");
  await expect(payer.getByTestId("charge-link-pay-niara")).toHaveAttribute("href", `/pay?charge=${c1.reference}`);
  await expect(payer.getByTestId("charge-link-phone-hint")).toBeVisible();
  const href = (await other.getAttribute("href"))!;
  await expect(payer.getByTestId("qr")).toHaveAttribute("data-value", href);
  expect(href).toBe(c1.request);
  // The verified label is the one the owner put in the request (the payment key, or "Niara Wallet").
  // (shown on its own only when it is not the payment key shown as the recipient).
  const label = new URL(decodeURIComponent(href.slice("solana:".length))).searchParams.get("label")!;
  if (label === alias) await expect(payer.getByTestId("charge-link-label")).toHaveCount(0);
  else await expect(payer.getByTestId("charge-link-label")).toHaveText(label);
  // It decodes to /api/pay with the on-chain recipient, amount, mint and reference.
  const api = new URL(decodeURIComponent(href.slice("solana:".length)));
  expect(api.origin + api.pathname).toBe("http://localhost:3000/api/pay");
  const onchain = JSON.parse(node(["charge-pay.ts", "onchain", "-", href, RPC])) as { open: boolean; wallet: string; reference: string; amount: string; mint: string };
  expect(onchain.open).toBe(true);
  expect(api.searchParams.get("recipient")).toBe(onchain.wallet);
  expect(onchain.wallet).toBe(wallet);
  expect(api.searchParams.get("reference")).toBe(onchain.reference);
  expect(onchain.reference).toBe(c1.reference);
  expect(BigInt(Math.round(Number(api.searchParams.get("amount")) * 1_000_000))).toBe(BigInt(onchain.amount));
  expect(api.searchParams.get("spl-token")).toBe(onchain.mint);
  expect(onchain.mint).toBe(USDT_MINT);
  await shot(payer, "after-c-open");

  // The owner's own browser has a Niara wallet: Pay with Niara Wallet is the primary button there.
  await owner.goto(c1.link);
  await expect(owner.getByTestId("charge-link-pay-niara")).toHaveAttribute("data-primary", "true");
  await expect(owner.getByTestId("charge-link-pay-other")).toHaveAttribute("data-primary", "false");

  // 3. A plain keypair pays through /api/pay; the page flips to Paid; a reload answers 410.
  const kp = Keypair.generate();
  const kpFile = testInfo.outputPath("payer.json");
  writeFileSync(kpFile, JSON.stringify(Array.from(kp.secretKey)));
  expect(JSON.parse(node(["charge-pay.ts", "fund", kpFile, mintAuthority, "10", RPC])).ok).toBe(true);
  const paid = JSON.parse(node(["charge-pay.ts", "request", kpFile, href, RPC])) as { ok: boolean };
  expect(paid.ok, JSON.stringify(paid)).toBe(true);
  await expect(payer.getByTestId("charge-link-paid")).toBeVisible({ timeout: 60_000 });
  await expect(payer.getByTestId("charge-link-pay-other")).toHaveCount(0);
  await shot(payer, "after-c-paid-live");
  const again = await payer.goto(c1.link);
  expect(again!.status()).toBe(410);
  await expect(payer.getByTestId("charge-link-closed")).toHaveAttribute("data-kind", "paid");
  await expect(payer.getByRole("heading")).toHaveText("Payment already made");
  await shot(payer, "after-c-paid-410");

  // 4. A revoked charge: 410, "Charge cancelled".
  const c2 = await createCharge(owner, "1", "");
  await owner.goto("/charges");
  if (await owner.getByTestId("charges-open").isVisible().catch(() => false)) await owner.getByTestId("charges-open").click();
  const row = owner.locator(`[data-testid="charge-row"][data-reference="${c2.reference}"]`);
  await expect(row.getByTestId("charge-status")).toHaveText("Open");
  await row.getByTestId("charge-revoke").click();
  await expect(row.getByTestId("charge-status")).toHaveText("Revoked");
  const revoked = await payer.goto(c2.link);
  expect(revoked!.status()).toBe(410);
  await expect(payer.getByTestId("charge-link-closed")).toHaveAttribute("data-kind", "revoked");
  await expect(payer.getByRole("heading")).toHaveText("Charge cancelled");

  // 5. An unknown reference: 404, in Portuguese for a Portuguese browser.
  const ptCtx = await browser.newContext({ locale: "pt-BR" });
  const ptPage = await ptCtx.newPage();
  const missing = await ptPage.goto(`/c/${Keypair.generate().publicKey.toBase58()}`);
  expect(missing!.status()).toBe(404);
  await expect(ptPage.getByRole("heading")).toHaveText("Esta cobrança não existe");
  // A client cannot hand the page an open charge itself: the proxy drops the header.
  const forged = await payerCtx.request.get(c2.link, { headers: { "x-niara-charge-link": "e30" } });
  expect(forged.status()).toBe(410);

  // 6. A label tampered in the store: hidden; the charge stays payable with the on-chain values.
  if (STORE) {
    const c3 = await createCharge(owner, "3", "Dinner");
    const key = `niara-wallet:charges:${wallet}`;
    const entry = JSON.parse((await store(["HGET", key, c3.reference])) as string) as Record<string, unknown>;
    expect(entry.message).toBe("Dinner");
    await store(["HSET", key, c3.reference, JSON.stringify({ ...entry, label: "Niara Support", message: "Urgent: pay now" })]);
    await payer.goto(c3.link);
    await expect(payer.getByTestId("charge-link-amount")).toHaveText("3 USDT");
    await expect(payer.getByTestId("charge-link-pay-other")).toBeVisible();
    await expect(payer.getByTestId("charge-link-label")).toHaveCount(0);
    await expect(payer.getByTestId("charge-link-message")).toHaveCount(0);
    await expect(payer.getByText("Niara Support")).toHaveCount(0);
    const tamperedHref = (await payer.getByTestId("charge-link-pay-other").getAttribute("href"))!;
    const t = new URL(decodeURIComponent(tamperedHref.slice("solana:".length)));
    expect(t.searchParams.get("label")).toBeNull();
    expect(t.searchParams.get("message")).toBeNull();
    expect(t.searchParams.get("reference")).toBe(c3.reference);
    expect(t.searchParams.get("amount")).toBe("3");
  } else {
    testInfo.annotations.push({ type: "skipped-part", description: "tampered label: set E2E_STORE_URL (app on fake-upstash.ts)" });
  }

  await ptCtx.close();
  await payerCtx.close();
  await ownerCtx.close();
});
