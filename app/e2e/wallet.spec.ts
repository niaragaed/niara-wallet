// End to end in Chrome with a virtual WebAuthn authenticator (CDP), against the
// app on http://localhost:3000: two wallets created with passkeys, faucet,
// Charge + Pay between them (USDT and SOL), pay by payment key, an agent with
// on-chain limits paying within them, an approval link for a payment over its
// limit, revocation, and finding the wallet again from the passkey alone.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";

const RPC = process.env.E2E_RPC_URL ?? "http://127.0.0.1:8899";
const USDT_MINT = new PublicKey("8iWQ7VxYrkUv471vEoZ664eLwDzWinPiCJpRvcTUA24y");
const TOKEN_2022 = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const connection = new Connection(RPC, "confirmed");
const ata = (owner: PublicKey) =>
  PublicKey.findProgramAddressSync([owner.toBytes(), TOKEN_2022.toBytes(), USDT_MINT.toBytes()], ATA_PROGRAM)[0];
const usdt = async (owner: PublicKey) => Number((await connection.getTokenAccountBalance(ata(owner))).value.uiAmountString);

const run = Date.now().toString(36).slice(-6);
const aliasA = `e2e-a-${run}`;
const aliasB = `e2e-b-${run}`;

async function withAuthenticator(context: BrowserContext, page: Page) {
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return { cdp, authenticatorId };
}

async function onboard(page: Page, alias: string): Promise<PublicKey> {
  await page.goto("/");
  await expect(page.getByTestId("testnet-banner")).toContainText("TESTNET — no real value");
  await page.getByTestId("start-create").click();
  await page.getByTestId("create-wallet").click();
  await page.getByTestId("alias-input").fill(alias);
  await page.getByTestId("alias-register").click();
  await page.getByTestId("go-home").click();
  const address = new PublicKey((await page.getByTestId("wallet-address").textContent())!.trim());
  await expect(page.getByTestId("alias")).toHaveText(alias);
  return address;
}

async function faucet(page: Page) {
  await page.getByTestId("faucet").click();
  await expect(page.getByText(/100 test USDT received/)).toBeVisible();
  await expect(page.getByTestId("usdt-balance")).toHaveText("100");
}

// The program client and approval code are TypeScript ES modules that Node runs
// natively; Playwright's loader does not, so the agent's side runs in node.
function node(args: string[]): string {
  return execFileSync(process.execPath, args, { cwd: import.meta.dirname, encoding: "utf8" }).trim();
}

test("passkey wallets: onboarding, charge and pay, agents, approval, recovery", async ({ browser }, testInfo) => {
  // One long walk through the app (charges, session key, agent names, approvals, recovery) on a slow machine.
  test.setTimeout(15 * 60_000);
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();
  const authA = await withAuthenticator(ctxA, a);
  const authB = await withAuthenticator(ctxB, b);
  /** How many assertions B's passkey has made (the virtual authenticator's sign count). */
  const signCountB = async () => {
    const { credentials } = await authB.cdp.send("WebAuthn.getCredentials", { authenticatorId: authB.authenticatorId });
    return credentials.reduce((n, c) => n + c.signCount, 0);
  };

  // 1. Onboarding: passkey -> create_wallet + token account -> payment key.
  const walletA = await onboard(a, aliasA);
  const walletB = await onboard(b, aliasB);
  expect(walletA.equals(walletB)).toBe(false);
  expect(PublicKey.isOnCurve(walletA.toBytes())).toBe(false); // a PDA, no private key anywhere

  // 2. Faucet: 100 test USDT each, once per day.
  await faucet(a);
  await faucet(b);
  await a.getByTestId("faucet").click();
  await expect(a.getByText(/already received test USDT today/)).toBeVisible();

  // 3. Charge (B) -> Pay by pasted link (A), watched by reference until Paid.
  // The first charge without a session asks for one passkey tap, which opens the 12-hour session.
  await b.goto("/receive");
  await expect(b.getByTestId("charge-session-needed")).toBeVisible();
  // A charge always has a fixed amount: none is refused before anything is signed.
  await b.getByTestId("charge-create").click();
  await expect(b.getByText(/a charge always asks for a fixed amount/)).toBeVisible();
  const beforeFirst = await signCountB();
  await b.getByTestId("charge-amount").fill("12.5");
  await b.getByTestId("charge-message").fill("Lunch");
  await b.getByTestId("charge-create").click();
  await expect(b.getByTestId("charge-waiting")).toBeVisible();
  expect(await signCountB()).toBe(beforeFirst + 1);
  // Default QR: a transaction request to this app's /api/pay; the transfer link is the second tab.
  const chargeUrl = await b.getByTestId("charge-url").inputValue();
  expect(chargeUrl).toMatch(/^solana:http%3A%2F%2Flocalhost%3A3000%2Fapi%2Fpay%3F/);
  const transferUrl = await b.getByTestId("charge-transfer-url").inputValue();
  expect(transferUrl).toMatch(new RegExp(`^solana:${walletB.toBase58()}\\?amount=12\\.5&spl-token=${USDT_MINT.toBase58()}&reference=`));
  await b.getByTestId("charge-tab-transfer").click();
  await expect(b.getByTestId("qr").last()).toHaveAttribute("data-value", transferUrl);
  await b.getByTestId("charge-tab-request").click();
  await expect(b.getByTestId("qr").last()).toHaveAttribute("data-value", chargeUrl);

  // The endpoint as a wallet app calls it: GET label/icon (open CORS), POST { account }.
  const payApi = decodeURIComponent(chargeUrl.slice("solana:".length));
  const meta = await fetch(payApi);
  expect(meta.headers.get("access-control-allow-origin")).toBe("*");
  expect(await meta.json()).toMatchObject({ label: "Niara Wallet", icon: "http://localhost:3000/niara-mark.png" });
  const noUsdt = await fetch(payApi, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ account: Keypair.generate().publicKey.toBase58() }) });
  expect(noUsdt.status).toBe(400);
  expect((await noUsdt.json()).error).toBe("no-usdt");

  await a.goto("/pay");
  await a.getByTestId("pay-link").fill(chargeUrl);
  await a.getByTestId("pay-link-continue").click();
  await expect(a.getByTestId("pay-amount")).toHaveText("12.5 USDT");
  await expect(a.getByTestId("pay-recipient")).toHaveText(walletB.toBase58());
  await expect(a.getByTestId("pay-recipient-alias")).toHaveText(aliasB);
  await expect(a.getByTestId("pay-message")).toHaveText("Lunch");
  await a.getByTestId("pay-confirm").click();
  await expect(a.getByTestId("pay-sent")).toBeVisible();
  await expect(b.getByTestId("charge-paid")).toBeVisible({ timeout: 90_000 });
  await expect(b.getByTestId("charge-paid").getByTestId("tx-link")).toHaveAttribute("href", /explorer\.solana\.com\/tx\/.+cluster=devnet/);
  expect(await usdt(walletA)).toBe(87.5);
  expect(await usdt(walletB)).toBe(112.5);

  // 3b. Charges screen (B): the paid charge is listed as Paid; a second charge is revoked with one
  // passkey, and then refused everywhere the app opens it.
  await b.goto("/charges");
  await expect(b.getByTestId("charges-transfer-note")).toBeVisible();
  if (await b.getByTestId("charges-open").isVisible().catch(() => false)) await b.getByTestId("charges-open").click();
  const paidRow = b.getByTestId("charge-row").filter({ hasText: "12.5 USDT" });
  await expect(paidRow.getByTestId("charge-status")).toHaveText("Paid", { timeout: 60_000 });
  await expect(paidRow.getByTestId("tx-link")).toBeVisible();
  // The record (signed by the session key, with the passkey's delegation) verifies in the browser.
  await expect(paidRow).toHaveAttribute("data-proof", "verified");

  // Inside the session, the next charge needs no passkey assertion at all.
  await b.goto("/receive");
  await expect(b.getByTestId("charge-session-open")).toBeVisible();
  const beforeSecond = await signCountB();
  await b.getByTestId("charge-amount").fill("1");
  await b.getByTestId("charge-create").click();
  await expect(b.getByTestId("charge-waiting")).toBeVisible();
  expect(await signCountB()).toBe(beforeSecond);
  const revokeUrl = await b.getByTestId("charge-url").inputValue();
  const shortLink = (await b.getByTestId("charge-short-link").textContent())!.trim();
  const revokeRef = shortLink.split("/c/")[1]!;
  await b.goto("/charges");
  const openRow = b.locator(`[data-testid="charge-row"][data-reference="${revokeRef}"]`);
  await expect(openRow.getByTestId("charge-status")).toHaveText("Open");
  await expect(openRow).toHaveAttribute("data-proof", "verified");
  // Revoking always asks for a fresh passkey assertion.
  const beforeRevoke = await signCountB();
  await openRow.getByTestId("charge-revoke").click();
  await expect(b.getByTestId("charges-notice")).toHaveText("Charge revoked");
  await expect(openRow.getByTestId("charge-status")).toHaveText("Revoked");
  expect(await signCountB()).toBe(beforeRevoke + 1);
  // A revoked charge is checked once, and again on request.
  await expect(b.getByTestId("charges-check-revoked")).toBeVisible();
  await b.getByTestId("charges-check-revoked").click();
  await expect(openRow.getByTestId("charge-status")).toHaveText("Revoked");

  const cancelledPage = await fetch(shortLink, { redirect: "manual" });
  expect(cancelledPage.status).toBe(410);
  expect(await cancelledPage.text()).toContain("Charge cancelled");
  const cancelledApi = await fetch(decodeURIComponent(revokeUrl.slice("solana:".length)), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ account: Keypair.generate().publicKey.toBase58() }),
  });
  expect(cancelledApi.status).toBe(410);
  expect((await cancelledApi.json()).error).toBe("charge-cancelled");
  await a.goto("/pay");
  await a.getByTestId("pay-link").fill(revokeUrl);
  await a.getByTestId("pay-link-continue").click();
  await expect(a.getByTestId("pay-charge-cancelled")).toBeVisible();
  await expect(a.getByTestId("pay-confirm")).toBeDisabled();
  expect(await usdt(walletA)).toBe(87.5);

  // 4. Pay by payment key (A -> B), amount typed by the payer.
  await a.goto("/pay");
  await a.getByTestId("pay-tab-alias").click();
  await a.getByTestId("pay-alias").fill(aliasB.toUpperCase());
  await a.getByTestId("pay-alias-find").click();
  await expect(a.getByTestId("pay-recipient")).toHaveText(walletB.toBase58());
  // No amount fixed: not a charge, so no "already paid" check.
  await expect(a.getByTestId("pay-no-amount")).toBeVisible();
  await a.getByTestId("pay-amount-input").fill("2.5");
  await a.getByTestId("pay-confirm").click();
  await expect(a.getByTestId("pay-sent")).toBeVisible();
  expect(await usdt(walletB)).toBe(115);

  // 5. SOL: charge in SOL (A) paid by B.
  await connection.confirmTransaction(await connection.requestAirdrop(walletB, LAMPORTS_PER_SOL), "confirmed");
  await a.goto("/receive");
  await a.getByTestId("charge-asset").selectOption("SOL");
  await a.getByTestId("charge-amount").fill("0.05");
  await a.getByTestId("charge-create").click();
  const solUrl = await a.getByTestId("charge-url").inputValue();
  await b.goto("/pay");
  await b.getByTestId("pay-link").fill(solUrl);
  await b.getByTestId("pay-link-continue").click();
  await expect(b.getByTestId("pay-amount")).toHaveText("0.05 SOL");
  await b.getByTestId("pay-confirm").click();
  await expect(b.getByTestId("pay-sent")).toBeVisible();
  await expect(a.getByTestId("charge-paid")).toBeVisible({ timeout: 90_000 });

  // 6. Agents: the agent makes its own key; the owner pastes the public key.
  const agent = Keypair.generate();
  const agentFile = testInfo.outputPath("agent.json");
  writeFileSync(agentFile, JSON.stringify(Array.from(agent.secretKey)));
  await connection.confirmTransaction(await connection.requestAirdrop(agent.publicKey, LAMPORTS_PER_SOL), "confirmed");
  await a.goto("/agents");
  await a.getByTestId("agent-add").click();
  await a.getByTestId("agent-key").fill(agent.publicKey.toBase58());
  await a.getByTestId("agent-max").fill("5");
  await a.getByTestId("agent-cap").fill("10");
  await a.getByTestId("agent-recipients").fill(aliasB);
  await a.getByTestId("agent-save").click();
  await expect(a.getByTestId("agent-done")).toHaveText("Agent saved");
  const item = a.locator(`[data-testid=agent-item][data-agent="${agent.publicKey.toBase58()}"]`);
  await expect(item).toHaveAttribute("data-status", "active");
  await expect(item).toContainText("5 USDT");

  // The owner names the agent: a label it signs, shown only once the signature verifies.
  await expect(item.getByTestId("agent-name")).toHaveCount(0);
  await item.getByTestId("agent-name-input").fill("Shop bot");
  await item.getByTestId("agent-name-save").click();
  await expect(item.getByTestId("agent-name")).toContainText("Shop bot");
  await a.reload();
  await expect(a.locator(`[data-testid=agent-item][data-agent="${agent.publicKey.toBase58()}"]`).getByTestId("agent-name")).toContainText("Shop bot");

  // Update: raise the max to 6 (cap 12).
  await item.getByTestId("agent-edit").click();
  await a.getByTestId("agent-max").fill("6");
  await a.getByTestId("agent-cap").fill("12");
  await a.getByTestId("agent-save").click();
  await expect(a.getByTestId("agent-done")).toHaveText("Agent saved");
  await expect(item).toContainText("6 USDT");

  // The agent pays within its limits with its own key (agent_transfer)...
  const payAsAgent = async (amount: bigint) =>
    JSON.parse(node(["agent-pay.ts", agentFile, walletA.toBase58(), walletB.toBase58(), amount.toString(), RPC])) as
      | { ok: true; sig: string }
      | { ok: false; logs: string[] };
  expect((await payAsAgent(3_000_000n)).ok).toBe(true);
  expect(await usdt(walletB)).toBe(118);
  // ...and is stopped on-chain above its per-payment max.
  const over = await payAsAgent(8_000_000n);
  expect(over.ok).toBe(false);
  expect(over.ok ? "" : over.logs.join("\n")).toMatch(/OverPerPaymentMax|per-payment/);

  // 7. Approval link: the agent asks for the 8 USDT payment; the owner approves it.
  const approveUrl = node([
    "../scripts/approval-link.ts",
    agentFile,
    "--wallet",
    walletA.toBase58(),
    "--to",
    walletB.toBase58(),
    "--usdt",
    "8",
    "--note",
    "Hosting invoice over my limit",
  ]);
  // The request travels in the URL fragment (never sent to a server).
  expect(new URL(approveUrl).search).toBe("");
  const link = new URLSearchParams(new URL(approveUrl).hash.slice(1)).get("a")!;
  // Links issued before, in the query (/approve?a=...), are still readable.
  await a.goto(`/approve?a=${link}`);
  await expect(a.getByTestId("approve-headline")).toHaveText(`Pay 8 USDT to ${aliasB}`);
  await a.goto("/");
  await a.goto(`/approve#a=${link}`);
  await expect(a.getByTestId("approve-headline")).toHaveText(`Pay 8 USDT to ${aliasB}`);
  await expect(a.getByTestId("approve-agent")).toHaveText(agent.publicKey.toBase58());
  await expect(a.getByTestId("approve-agent-status")).toHaveAttribute("data-status", "registered");
  await a.getByTestId("approve-confirm").click();
  await expect(a.getByTestId("approve-done")).toBeVisible();
  expect(await usdt(walletB)).toBe(126);
  // A tampered link is refused before anything is signed.
  await a.goto("/");
  await a.goto(`/approve#a=${link.slice(0, -4)}AAAA`);
  await expect(a.getByTestId("approve-error")).toBeVisible();

  // Revoke: the agent can no longer pay.
  await a.goto("/agents");
  a.once("dialog", (d) => d.accept());
  await item.getByTestId("agent-revoke").click();
  await expect(a.getByTestId("agent-done")).toHaveText("Agent revoked");
  await expect(item).toHaveAttribute("data-status", "revoked");
  expect((await payAsAgent(1_000_000n)).ok).toBe(false);

  // 8. Home activity, parsed from program events.
  await a.goto("/");
  await expect(a.locator("[data-testid=activity-item][data-type=agent]")).toHaveCount(1);
  await expect(a.locator("[data-testid=activity-item][data-type=sent]").first()).toBeVisible();
  await b.goto("/");
  await expect(b.getByTestId("usdt-balance")).toHaveText("126");
  await expect(b.locator("[data-testid=activity-item][data-type=received]").first()).toBeVisible();

  // 9. A new device with the same (synced) passkey finds wallet A.
  const { credentials } = await authA.cdp.send("WebAuthn.getCredentials", { authenticatorId: authA.authenticatorId });
  const ctxC = await browser.newContext();
  const c = await ctxC.newPage();
  const authC = await withAuthenticator(ctxC, c);
  for (const cred of credentials) await authC.cdp.send("WebAuthn.addCredential", { authenticatorId: authC.authenticatorId, credential: cred });
  await c.goto("/");
  await c.getByTestId("start-signin").click();
  await c.getByTestId("signin").click();
  await expect(c.getByTestId("wallet-address")).toHaveText(walletA.toBase58());

  // 10. Portuguese.
  await c.getByRole("button", { name: "pt" }).click();
  await expect(c.getByTestId("testnet-banner")).toContainText("TESTNET — sem valor real");
  await expect(c.locator("body")).not.toContainText(/\bpix\b/i);

  await Promise.all([ctxA.close(), ctxB.close(), ctxC.close()]);
});
