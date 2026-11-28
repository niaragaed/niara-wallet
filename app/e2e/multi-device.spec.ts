// Multi-device approval end to end, in Chrome with two virtual WebAuthn
// authenticators (two "devices" of one wallet): add a second device through
// /join + /cosign, set the policy to 2-of-2 with a USDT high-value amount,
// a high-value payment approved by both devices, a low-value payment by one.
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { Connection, PublicKey } from "@solana/web3.js";

const RPC = process.env.E2E_RPC_URL ?? "http://127.0.0.1:8899";
const USDT_MINT = new PublicKey("8iWQ7VxYrkUv471vEoZ664eLwDzWinPiCJpRvcTUA24y");
const TOKEN_2022 = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const connection = new Connection(RPC, "confirmed");
const ata = (owner: PublicKey) =>
  PublicKey.findProgramAddressSync([owner.toBytes(), TOKEN_2022.toBytes(), USDT_MINT.toBytes()], ATA_PROGRAM)[0];
const usdt = async (owner: PublicKey) => Number((await connection.getTokenAccountBalance(ata(owner))).value.uiAmountString);

const run = Date.now().toString(36).slice(-6);

async function withAuthenticator(context: BrowserContext, page: Page) {
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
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

async function payByAlias(page: Page, alias: string, amount: string) {
  await page.goto("/pay");
  await page.getByTestId("pay-tab-alias").click();
  await page.getByTestId("pay-alias").fill(alias);
  await page.getByTestId("pay-alias-find").click();
  await page.getByTestId("pay-amount-input").fill(amount);
  await page.getByTestId("pay-confirm").click();
}

test("two devices: add a device, 2-of-2 policy, high-value payment approved by both", async ({ browser }) => {
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const ctxShop = await browser.newContext();
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();
  const shop = await ctxShop.newPage();
  // Each context has its own virtual authenticator: separate devices, separate keys.
  await withAuthenticator(ctxA, a);
  await withAuthenticator(ctxB, b);
  await withAuthenticator(ctxShop, shop);

  const wallet = await onboard(a, `e2e-md-${run}`);
  const shopAlias = `e2e-shop-${run}`;
  const shopWallet = await onboard(shop, shopAlias);
  await a.getByTestId("faucet").click();
  await expect(a.getByTestId("usdt-balance")).toHaveText("100");

  // 1. Add device B: A shows a /join link, B creates its passkey and asks A.
  await a.goto("/settings");
  await expect(a.getByTestId("devices")).toHaveAttribute("data-count", "1");
  await a.getByTestId("add-device").click();
  const joinUrl = (await a.getByTestId("join-link-url").textContent())!.trim();
  expect(joinUrl).toBe(`http://localhost:3000/join#w=${wallet.toBase58()}`);
  await expect(a.getByTestId("join-link-whatsapp")).toHaveAttribute("href", /^https:\/\/wa\.me\/\?text=/);

  await b.goto(joinUrl);
  await b.getByTestId("join-create").click();
  const addUrl = (await b.getByTestId("cosign-link-url").textContent())!.trim();
  expect(addUrl).toMatch(/^http:\/\/localhost:3000\/cosign#[A-Za-z0-9_-]+$/);
  const wa = await b.getByTestId("cosign-link-whatsapp").getAttribute("href");
  expect(decodeURIComponent(wa!.replace("https://wa.me/?text=", ""))).toContain(addUrl);

  await a.goto(addUrl);
  await expect(a.getByTestId("cosign-action-label")).toHaveText("Add a device to this wallet");
  await expect(a.getByTestId("cosign-approved-by")).toHaveAttribute("data-count", "0");
  await a.getByTestId("cosign-approve").click();
  await expect(a.getByTestId("cosign-sent")).toBeVisible();
  await expect(b.getByTestId("join-ready")).toBeVisible({ timeout: 60_000 });

  // 2. Policy: 2 of 2, payments of 10 USDT or more need both devices.
  await a.goto("/settings");
  await expect(a.getByTestId("devices")).toHaveAttribute("data-count", "2");
  await a.getByTestId("policy-threshold").selectOption("2");
  await a.getByTestId("policy-usdt").fill("10");
  await a.getByTestId("policy-save").click(); // the current threshold is 1: one device is enough
  await expect(a.getByTestId("settings-done")).toHaveText("Policy saved");

  // 3. High-value payment: A signs and gets an approval link; B approves and sends.
  await payByAlias(a, shopAlias, "20");
  const panel = a.getByTestId("cosign-panel");
  await expect(panel).toHaveAttribute("data-have", "1");
  await expect(panel).toHaveAttribute("data-need", "2");
  const payUrl = (await a.getByTestId("cosign-link-url").textContent())!.trim();
  expect(new URL(payUrl).search).toBe(""); // the request is in the fragment only
  expect(await usdt(shopWallet)).toBe(0);

  await b.goto(payUrl);
  await expect(b.getByTestId("cosign-action-label")).toHaveText("Token payment");
  await expect(b.getByTestId("cosign-amount")).toHaveText("20 USDT");
  await expect(b.getByTestId("cosign-recipient")).toHaveText(shopWallet.toBase58());
  await expect(b.getByTestId("cosign-approved-by")).toHaveAttribute("data-count", "1");
  await expect(b.getByTestId("cosign-approved-by")).toContainText("Device 1");
  await expect(b.getByTestId("cosign-progress")).toHaveText("Approved by 1 of 2 devices");
  await b.getByTestId("cosign-approve").click();
  await expect(b.getByTestId("cosign-sent")).toBeVisible();
  expect(await usdt(shopWallet)).toBe(20);
  expect(await usdt(wallet)).toBe(80);

  // The same link cannot be used again (the nonce moved on).
  await b.goto("/");
  await b.goto(payUrl);
  await expect(b.getByTestId("cosign-error")).toContainText("the wallet has changed");

  // 4. Low-value payment: one device is enough, from either device.
  await payByAlias(a, shopAlias, "3");
  await expect(a.getByTestId("pay-sent")).toBeVisible();
  await payByAlias(b, shopAlias, "2");
  await expect(b.getByTestId("pay-sent")).toBeVisible();
  expect(await usdt(shopWallet)).toBe(25);

  await Promise.all([ctxA.close(), ctxB.close(), ctxShop.close()]);
});
