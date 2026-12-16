// End to end in Chrome with a virtual WebAuthn authenticator (CDP), against the
// app on http://localhost:3000: two wallets created with passkeys, faucet,
// on-chain charges + Pay between them, a charge paid once from an ordinary keypair (and refused by
// the program the second time, and after revocation), pay by payment key, an agent with
// on-chain limits paying within them, an approval link for a payment over its
// limit, revocation, and finding the wallet again from the passkey alone.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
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
  await expect(page.getByTestId("usdt-balance")).toHaveText("US$ 100.00 USDT");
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
  const local = /^http:\/\/(127\.0\.0\.1|localhost):/.test(RPC);
  /** Test USDT the second keypair pays B in step 3c (local validator only). */
  const extra = local ? 4 : 0;
  const walletA = await onboard(a, aliasA);
  const walletB = await onboard(b, aliasB);
  expect(walletA.equals(walletB)).toBe(false);
  expect(PublicKey.isOnCurve(walletA.toBytes())).toBe(false); // a PDA, no private key anywhere

  // 2. Faucet: 100 test USDT each, once per day.
  await faucet(a);
  await faucet(b);
  await a.getByTestId("faucet").click();
  await expect(a.getByText(/already received test USDT today/)).toBeVisible();

  // 3. Charge (B) -> Pay by pasted link (A), watched on-chain until Paid.
  // The first charge without a session asks for one passkey tap, which registers this device's
  // session key on-chain (OpenChargeSession) for 12 hours; the charge itself is then created on-chain.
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
  // The only QR: a transaction request to this app's /api/pay (pay_charge). No transfer link for a charge.
  const chargeUrl = await b.getByTestId("charge-url").inputValue();
  expect(chargeUrl).toMatch(/^solana:http%3A%2F%2Flocalhost%3A3000%2Fapi%2Fpay%3F/);
  await expect(b.getByTestId("charge-tab-transfer")).toHaveCount(0);
  await expect(b.getByTestId("charge-transfer-url")).toHaveCount(0);
  await expect(b.getByTestId("qr").last()).toHaveAttribute("data-value", chargeUrl);

  // The endpoint as a wallet app calls it: GET label/icon (open CORS), POST { account }.
  const payApi = decodeURIComponent(chargeUrl.slice("solana:".length));
  const meta = await fetch(payApi);
  expect(meta.headers.get("access-control-allow-origin")).toBe("*");
  const { icon } = (await meta.json()) as { label: string; icon: string };
  expect(icon).toBe("http://localhost:3000/icons/apple-icon.png");
  // The icon is reachable and a PNG (square and opaque, so a wallet's light sheet does not show it blank).
  const iconRes = await fetch(icon);
  expect(iconRes.status).toBe(200);
  expect(iconRes.headers.get("content-type")).toBe("image/png");
  const noUsdt = await fetch(payApi, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ account: Keypair.generate().publicKey.toBase58() }) });
  expect(noUsdt.status).toBe(400);
  expect((await noUsdt.json()).error).toBe("no-token");

  await a.goto("/pay");
  await a.getByTestId("pay-link").fill(chargeUrl);
  await a.getByTestId("pay-link-continue").click();
  await expect(a.getByTestId("pay-amount")).toHaveText("US$ 12.50 USDT");
  await expect(a.getByTestId("pay-recipient")).toHaveText(walletB.toBase58());
  await expect(a.getByTestId("pay-recipient-alias")).toHaveText(aliasB);
  await expect(a.getByTestId("pay-message")).toHaveText("Lunch");
  await a.getByTestId("pay-confirm").click();
  await expect(a.getByTestId("pay-sent")).toBeVisible();
  await expect(b.getByTestId("charge-paid")).toBeVisible({ timeout: 90_000 });
  await expect(b.getByTestId("charge-paid").getByTestId("tx-link")).toHaveAttribute("href", /explorer\.solana\.com\/tx\/.+cluster=devnet/);
  expect(await usdt(walletA)).toBe(87.5);
  expect(await usdt(walletB)).toBe(112.5);
  // Paying it again from A: the chain says it is paid; the button stays off.
  await a.goto("/pay");
  await a.getByTestId("pay-link").fill(chargeUrl);
  await a.getByTestId("pay-link-continue").click();
  await expect(a.getByTestId("pay-already-paid")).toBeVisible();
  await expect(a.getByTestId("pay-confirm")).toBeDisabled();

  // 3b. Charges screen (B): the paid charge is listed as Paid (from the chain); a second charge is
  // revoked on-chain with the session key, and then refused everywhere, by the program too.
  await b.goto("/charges");
  await expect(b.getByTestId("charges-transfer-note")).toBeVisible();
  if (await b.getByTestId("charges-open").isVisible().catch(() => false)) await b.getByTestId("charges-open").click();
  const paidRow = b.getByTestId("charge-row").filter({ hasText: "US$ 12.50 USDT" });
  await expect(paidRow.getByTestId("charge-status")).toHaveText("Paid", { timeout: 60_000 });
  await expect(paidRow.getByTestId("tx-link")).toBeVisible();
  // The stored label matches the label hash the session key put on-chain.
  await expect(paidRow).toHaveAttribute("data-label", "ok");

  // Inside the session, the next charge needs no passkey assertion at all.
  await b.goto("/receive");
  await expect(b.getByTestId("charge-session-open")).toBeVisible();
  const beforeSecond = await signCountB();
  await b.getByTestId("charge-amount").fill("1");
  await b.getByTestId("charge-create").click();
  await expect(b.getByTestId("charge-waiting")).toBeVisible();
  expect(await signCountB()).toBe(beforeSecond);
  const revokeUrl = await b.getByTestId("charge-url").inputValue();
  const shortLink = (await b.getByTestId("charge-short-link-url").textContent())!.trim();
  const revokeRef = shortLink.split("/c/")[1]!;
  await b.goto("/charges");
  const openRow = b.locator(`[data-testid="charge-row"][data-reference="${revokeRef}"]`);
  await expect(openRow.getByTestId("charge-status")).toHaveText("Open");
  await expect(openRow).toHaveAttribute("data-label", "ok");
  // Inside the session, revoking is signed by the session key: no passkey assertion.
  const beforeRevoke = await signCountB();
  await openRow.getByTestId("charge-revoke").click();
  await expect(b.getByTestId("charges-notice")).toHaveText("Charge revoked on-chain");
  await expect(openRow.getByTestId("charge-status")).toHaveText("Cancelled");
  expect(await signCountB()).toBe(beforeRevoke);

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

  // 3c. An ordinary wallet (a second keypair, as Phantom would be) pays a charge through /api/pay;
  // paying it again is refused by the program; a charge created and revoked is refused too.
  // Local validator only: the keypair gets test USDT from the local mint authority.
  const mintAuthority = `${process.env.HOME}/niara-logs/e2e-local/local-mint-authority.json`;
  if (local) {
    expect(existsSync(mintAuthority), mintAuthority).toBe(true);
    const outsider = Keypair.generate();
    const outsiderFile = testInfo.outputPath("outsider.json");
    writeFileSync(outsiderFile, JSON.stringify(Array.from(outsider.secretKey)));
    const pay = (mode: "request" | "direct", url: string) => JSON.parse(node(["charge-pay.ts", mode, outsiderFile, url, RPC])) as { ok: boolean; status?: number; error?: string; logs?: string[] };
    expect(JSON.parse(node(["charge-pay.ts", "fund", outsiderFile, mintAuthority, "20", RPC])).ok).toBe(true);

    await b.goto("/receive");
    await expect(b.getByTestId("charge-session-open")).toBeVisible();
    await b.getByTestId("charge-amount").fill("4");
    await b.getByTestId("charge-create").click();
    await expect(b.getByTestId("charge-waiting")).toBeVisible();
    const outsiderUrl = await b.getByTestId("charge-url").inputValue();
    const first = pay("request", outsiderUrl);
    expect(first.ok, JSON.stringify(first)).toBe(true);
    await expect(b.getByTestId("charge-paid")).toBeVisible({ timeout: 90_000 });
    expect(await usdt(outsider.publicKey)).toBe(16);
    expect(await usdt(walletB)).toBe(116.5);
    // Again through the app: nothing is built.
    const again = pay("request", outsiderUrl);
    expect(again.status).toBe(409);
    // Again with a hand-built pay_charge: the program refuses it (the charge account is gone).
    const replay = pay("direct", outsiderUrl);
    expect(replay.ok).toBe(false);
    expect(replay.logs!.join("\n")).toMatch(/ChargeNotOpen/);
    expect(await usdt(outsider.publicKey)).toBe(16);

    // Created, revoked, then paid: refused by the app and by the program.
    await b.goto("/receive");
    await b.getByTestId("charge-amount").fill("3");
    await b.getByTestId("charge-create").click();
    await expect(b.getByTestId("charge-waiting")).toBeVisible();
    const toRevoke = await b.getByTestId("charge-url").inputValue();
    const toRevokeRef = (await b.getByTestId("charge-short-link-url").textContent())!.trim().split("/c/")[1]!;
    await b.goto("/charges");
    const row = b.locator(`[data-testid="charge-row"][data-reference="${toRevokeRef}"]`);
    await expect(row.getByTestId("charge-status")).toHaveText("Open");
    await row.getByTestId("charge-revoke").click();
    await expect(row.getByTestId("charge-status")).toHaveText("Cancelled");
    const viaApp = pay("request", toRevoke);
    expect(viaApp.status).toBe(410);
    expect(viaApp.error).toBe("charge-cancelled");
    const direct = pay("direct", toRevoke);
    expect(direct.ok).toBe(false);
    expect(direct.logs!.join("\n")).toMatch(/ChargeNotOpen/);
    expect(await usdt(outsider.publicKey)).toBe(16);
    expect(await usdt(walletB)).toBe(116.5);
  }

  // 4. Pay by payment key (A -> B), amount typed by the payer.
  // W7 task D: B keeps its Home open; the incoming payment shows there without a reload.
  await b.goto("/");
  await expect(b.getByTestId("usdt-balance")).toHaveText(`US$ ${(112.5 + extra).toFixed(2)} USDT`, { timeout: 60_000 });
  await a.goto("/pay");
  await a.getByTestId("pay-tab-alias").click();
  await a.getByTestId("pay-alias").fill(aliasB.toUpperCase());
  await a.getByTestId("pay-alias-find").click();
  await expect(a.getByTestId("pay-recipient")).toHaveText(walletB.toBase58());
  // No amount fixed: not a charge, so no "already paid" check.
  await expect(a.getByTestId("pay-no-amount")).toBeVisible();
  await a.getByTestId("pay-amount-input").fill("2.5");
  // W6: a payment key that is not a contact yet offers "Add to contacts", ticked by default.
  await expect(a.getByTestId("pay-add-contact")).toBeChecked();
  const balanceBefore = (await a.getByTestId("pay-balance").textContent())!;
  await a.getByTestId("pay-confirm").click();
  await expect(a.getByTestId("pay-sent")).toBeVisible();
  await expect(a.getByTestId("pay-contact-saved")).toHaveText(`Saved to your contacts: ${aliasB}`);
  expect(await usdt(walletB)).toBe(115 + extra);
  // W7 task D: the balance re-reads itself once the payment is confirmed (no reload, no refresh tap).
  await expect(a.getByTestId("pay-balance")).not.toHaveText(balanceBefore, { timeout: 15_000 });
  await expect(b.getByTestId("usdt-balance")).toHaveText(`US$ ${115 + extra}.00 USDT`, { timeout: 60_000 });
  // W7 task B: saving the contact unlocked contacts on this device (this authenticator has no PRF:
  // a key kept in IndexedDB), and the server holds ciphertext only. W7c: the key is X-Wing. Where the
  // engine can store a native MLKEM768-X25519 key it is a non-extractable CryptoKey; Chromium 159 has
  // the algorithm but cannot store its keys (IndexedDB returns null), so there the seed is kept
  // sealed under a non-extractable AES key ("js:sealed"). W7d: a local device also holds a P-256 ECDH
  // key whose private key is non-extractable ("ec:false"), and is wrapped for with both.
  expect(await a.evaluate(() => new Promise((resolve) => {
    const req = indexedDB.open("niara-wallet-contacts");
    req.onsuccess = () => {
      const get = req.result.transaction("device").objectStore("device").getAll();
      get.onsuccess = () => resolve(get.result.map((r: { v?: number; kind: string; secret?: { kind: string; key?: CryptoKey }; ec?: { key: CryptoKey }; privateKey?: CryptoKey }) => (r.v === 3 ? `${r.kind}:${r.secret!.kind}:${r.secret!.kind === "native" ? r.secret!.key!.extractable : "sealed"}${r.ec ? `:ec:${r.ec.key.extractable}` : ""}` : `w7:${r.kind}:${r.privateKey?.extractable}`)));
    };
  }))).toEqual([expect.stringMatching(/^local:(native:false|js:sealed):ec:false$/)]);
  const stored = await a.evaluate(() => fetch("/api/charges/contacts-vault").then((r) => r.text()));
  expect(stored).toContain('"vault":{"v":2');
  expect(stored).toContain('"alg":"XWING768+ECDHP256-HKDF256-A256GCM"');
  expect(stored).toContain('"alg":"MLKEM768-X25519+ECDH-P256"');
  expect(stored).not.toContain(aliasB);
  expect(await a.evaluate(() => fetch("/api/charges/contacts").then((r) => r.json()))).toMatchObject({ contacts: [] });
  // W6b: the contact is a signed, synced contact: the search reads it once the charges session is open.
  await a.goto("/pay");
  await a.getByTestId("pay-tab-alias").click();
  // Once the charges session is open the contacts load by themselves; otherwise one tap opens it.
  if (await a.getByTestId("pay-search-open").isVisible({ timeout: 3000 }).catch(() => false)) await a.getByTestId("pay-search-open").click();
  await expect(a.getByTestId("pay-search-open")).toHaveCount(0);

  // W6b: with the suggestions open, a real click on Find runs the search (the list is in the page
  // flow: it neither covers Find nor moves it between the press and the click).
  await a.getByTestId("pay-alias").fill(aliasB);
  await expect(a.getByTestId("pay-search-option").first()).toBeVisible();
  const list = (await a.getByTestId("pay-search-list").boundingBox())!;
  const find = (await a.getByTestId("pay-alias-find").boundingBox())!;
  expect(list.y + list.height, "the list does not cover Find").toBeLessThanOrEqual(find.y + 1);
  await a.getByTestId("pay-alias-find").click();
  await expect(a.getByTestId("pay-recipient")).toHaveText(walletB.toBase58());
  await a.goto("/pay");
  await a.getByTestId("pay-tab-alias").click();
  // Escape closes the list; typing opens it; choosing an option with the mouse closes it again.
  await a.getByTestId("pay-alias").fill(aliasB.slice(0, 5));
  await expect(a.getByTestId("pay-search-list")).toBeVisible();
  await a.getByTestId("pay-alias").press("Escape");
  await expect(a.getByTestId("pay-search-list")).toBeHidden();
  await a.getByTestId("pay-alias").press("Backspace"); // typing again opens it
  await expect(a.getByTestId("pay-search-list")).toBeVisible();
  await a.getByTestId("pay-search-option").first().click();
  await expect(a.getByTestId("pay-recipient")).toHaveText(walletB.toBase58());
  await a.goto("/pay");
  await a.getByTestId("pay-tab-alias").click();
  await a.getByTestId("pay-alias").fill(aliasB.slice(0, 5).toUpperCase());
  await expect(a.getByTestId("pay-search-option").first()).toContainText(aliasB);
  await a.getByTestId("pay-alias").press("ArrowDown");
  await a.getByTestId("pay-alias").press("Enter");
  await expect(a.getByTestId("pay-recipient")).toHaveText(walletB.toBase58());
  await expect(a.getByTestId("pay-contact-name")).toHaveText(aliasB);
  await expect(a.getByTestId("pay-add-contact")).toHaveCount(0);

  // W6b: contacts a W6 build left in this browser are offered for sync once, never migrated silently.
  const legacyAddress = Keypair.generate().publicKey.toBase58();
  const legacyKey = `niara:contacts:v1:${walletA.toBase58()}`;
  await a.evaluate(
    ([key, address]) => localStorage.setItem(key!, JSON.stringify([{ id: "AAAAAAAAAAAAAAAAAAAAAA", name: "Padaria", kind: "address", target: address, address, savedAt: 1 }])),
    [legacyKey, legacyAddress],
  );
  // W7 task C: /contacts is Pay's contacts section now, and the header has no Contacts tab.
  await a.goto("/contacts");
  await expect(a).toHaveURL(/\/pay\?tab=contacts$/);
  await expect(a.getByTestId("nav-contacts")).toHaveCount(0);
  await expect(a.getByTestId("legacy-sync-button")).toContainText("Sync 1 contact from this device");
  expect(await a.evaluate((key) => localStorage.getItem(key), legacyKey)).not.toBeNull(); // still there: nothing silent
  await a.getByTestId("legacy-sync-button").click();
  await expect(a.getByTestId("legacy-sync")).toHaveCount(0);
  await expect(a.locator('[data-testid="contact-row-name"]', { hasText: "Padaria" })).toBeVisible();
  expect(await a.evaluate((key) => localStorage.getItem(key), legacyKey)).toBeNull(); // deleted after the sync
  // W7b: this wallet's only device keeps its contacts key in IndexedDB (no PRF here): the notice shows.
  await expect(a.getByTestId("contacts-single-device")).toHaveText("Add a second device so you don't lose your contacts");

  // W7 task C: favourites first, then alphabetical ignoring case and accents; add, star, pay, remove.
  const names = a.getByTestId("contact-row-name");
  await expect(names).toHaveText([aliasB, "Padaria"]);
  await a.getByTestId("contact-add-open").click();
  await a.getByTestId("contact-name").fill("123.456.789-09");
  await a.getByTestId("contact-target").fill(Keypair.generate().publicKey.toBase58());
  await a.getByTestId("contact-save").click();
  await expect(a.getByTestId("contacts-error")).toContainText("personal documents");
  await a.getByTestId("contact-name").fill("Álvaro");
  await a.getByTestId("contact-save").click();
  await expect(a.getByTestId("contacts-notice")).toHaveText("Contact saved");
  await expect(names).toHaveText(["Álvaro", aliasB, "Padaria"]);
  await a.locator('[data-testid="contact-row"]', { hasText: "Padaria" }).getByTestId("contact-star").click();
  await expect(a.locator('[data-testid="contact-row"]', { hasText: "Padaria" })).toHaveAttribute("data-fav", "1");
  await expect(names).toHaveText(["Padaria", "Álvaro", aliasB]);
  // The list is end-to-end encrypted on the server and comes back the same after a reload.
  await a.reload();
  await expect(names).toHaveText(["Padaria", "Álvaro", aliasB]);
  // Pay pre-fills the transfer to that contact.
  await a.locator('[data-testid="contact-row"]', { hasText: "Padaria" }).getByTestId("contact-pay").click();
  await expect(a.getByTestId("pay-contact-name")).toHaveText("Padaria");
  await expect(a.getByTestId("pay-recipient")).toHaveText(legacyAddress);
  await a.goto("/pay?tab=contacts");
  a.once("dialog", (d) => d.accept());
  await a.locator('[data-testid="contact-row"]', { hasText: "Álvaro" }).getByTestId("contact-delete").click();
  await expect(a.getByTestId("contacts-notice")).toHaveText("Contact deleted");
  await expect(names).toHaveText(["Padaria", aliasB]);

  // 5. A charge is test USDT only: the asset choice is gone (SOL or any amount is a deposit to the address).
  await a.goto("/receive");
  await expect(a.getByTestId("charge-asset")).toHaveCount(0);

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
  await expect(item).toContainText("US$ 5.00 USDT");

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
  await expect(item).toContainText("US$ 6.00 USDT");

  // The agent pays within its limits with its own key (agent_transfer)...
  const payAsAgent = async (amount: bigint) =>
    JSON.parse(node(["agent-pay.ts", agentFile, walletA.toBase58(), walletB.toBase58(), amount.toString(), RPC])) as
      | { ok: true; sig: string }
      | { ok: false; logs: string[] };
  expect((await payAsAgent(3_000_000n)).ok).toBe(true);
  expect(await usdt(walletB)).toBe(118 + extra);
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
    "--amount",
    "8",
    "--currency",
    "USDT",
    "--url",
    RPC,
    "--note",
    "Hosting invoice over my limit",
  ]);
  // The request travels in the URL fragment (never sent to a server).
  expect(new URL(approveUrl).search).toBe("");
  const link = new URLSearchParams(new URL(approveUrl).hash.slice(1)).get("a")!;
  // Links issued before, in the query (/approve?a=...), are still readable.
  await a.goto(`/approve?a=${link}`);
  await expect(a.getByTestId("approve-headline")).toHaveText(`Pay US$ 8.00 USDT to ${aliasB}`);
  await a.goto("/");
  await a.goto(`/approve#a=${link}`);
  await expect(a.getByTestId("approve-headline")).toHaveText(`Pay US$ 8.00 USDT to ${aliasB}`);
  await expect(a.getByTestId("approve-agent")).toHaveText(agent.publicKey.toBase58());
  await expect(a.getByTestId("approve-agent-status")).toHaveAttribute("data-status", "registered");
  await a.getByTestId("approve-confirm").click();
  await expect(a.getByTestId("approve-done")).toBeVisible();
  expect(await usdt(walletB)).toBe(126 + extra);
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

  // 8. Home activity, parsed from program events. W6d: Activity lists value movements and agent acts
  // only; account events (wallet created, payment key registered) live in Settings > Account history.
  await a.goto("/");
  await expect(a.locator("[data-testid=activity-item][data-type=agent]")).toHaveCount(1);
  await expect(a.locator("[data-testid=activity-item][data-type=action], [data-testid=activity-item][data-type=created]")).toHaveCount(0);
  // The agent's configuration acts (created, limits edited, revoked), each with the Nia-Orb.
  const configRows = a.locator("[data-testid=activity-item][data-type=agentConfig]");
  await expect(configRows).toHaveCount(3);
  // Newest first: revoked, then the limits edit (a "renewed" when it only extends the period), then created.
  const configKinds = await configRows.evaluateAll((els) => els.map((e) => e.getAttribute("data-kind")));
  expect(configKinds[0]).toBe("revoked");
  expect(["limits", "renewed"]).toContain(configKinds[1]);
  expect(configKinds[2]).toBe("created");
  for (const row of await configRows.all()) await expect(row.getByTestId("activity-agent")).toHaveAccessibleName("AI agent");
  await expect(a.locator("[data-testid=activity-item][data-type=sent]").first()).toBeVisible();
  // W6: no direction words; the agent's payment carries the Nia-Orb; the row names the contact.
  const agentRow = a.locator("[data-testid=activity-item][data-type=agent]");
  await expect(agentRow.getByTestId("activity-agent")).toHaveAccessibleName("AI agent");
  const sentRow = a.locator("[data-testid=activity-item][data-type=sent]").first();
  await expect(sentRow.getByTestId("activity-name")).toHaveText(aliasB);
  await expect(sentRow.getByTestId("activity-amount")).toHaveText(/^−US\$ [\d.]+ USDT$/);
  await expect(sentRow.getByTestId("activity-when")).not.toBeEmpty();
  await expect(a.getByTestId("activity-open").first().locator("..").first()).not.toContainText(/\b(Sent|Received|Recebido|Enviado)\b/);
  // W6: the receipt, and the PNG (downloaded where the browser cannot share files).
  if (process.env.E2E_SHOTS) await a.locator("section", { has: a.getByTestId("refresh") }).screenshot({ path: `${process.env.E2E_SHOTS}/activity.png` });
  await sentRow.getByTestId("activity-open").click();
  if (process.env.E2E_SHOTS) await a.getByTestId("receipt").screenshot({ path: `${process.env.E2E_SHOTS}/receipt.png` });
  await expect(a.getByTestId("receipt-testnet")).toContainText("TESTNET — sem valor real / no real value");
  await expect(a.getByTestId("receipt-amount")).toHaveText(/^−US\$ [\d.]+ USDT$/);
  await expect(a.getByTestId("receipt-name")).toHaveText(aliasB);
  await expect(a.getByTestId("receipt-explorer")).toHaveAttribute("href", /explorer\.solana\.com\/tx\/.*cluster=devnet/);
  const [png] = await Promise.all([a.waitForEvent("download"), a.getByTestId("receipt-share").click()]);
  expect(png.suggestedFilename()).toMatch(/^niara-receipt-.+\.png$/);
  await a.keyboard.press("Escape");
  await expect(a.getByTestId("receipt")).toHaveCount(0);
  await b.goto("/");
  await expect(b.getByTestId("usdt-balance")).toHaveText(`US$ ${126 + extra}.00 USDT`);
  await expect(b.locator("[data-testid=activity-item][data-type=received]").first()).toBeVisible();
  // W6d: the account events of wallet A, newest first, in Settings > Account history (agent acts are not there).
  await a.goto("/settings");
  await expect(a.getByTestId("account-history")).toBeVisible({ timeout: 120_000 });
  const historyKinds = await a.getByTestId("account-history-item").evaluateAll((els) => els.map((e) => `${e.getAttribute("data-kind")}:${e.getAttribute("data-icon")}`));
  expect(historyKinds).toContain("created:wallet");
  expect(historyKinds).toContain("registerAlias:at");
  expect(historyKinds.indexOf("registerAlias:at")).toBeLessThan(historyKinds.indexOf("created:wallet"));
  await expect(a.getByTestId("account-history-item").filter({ hasText: "Agent created" })).toHaveCount(0);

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

  // 11. W7c task C: Export contacts (decrypted on this device, nothing sent) and Delete all contacts.
  await a.goto("/pay?tab=contacts");
  await expect(a.getByTestId("contact-row-name")).toHaveText(["Padaria", aliasB]);
  const sentDuringExport: string[] = [];
  const watch = (r: import("@playwright/test").Request) => sentDuringExport.push(`${r.url()} ${r.postData() ?? ""}`);
  a.on("request", watch);
  const [exported] = await Promise.all([a.waitForEvent("download"), a.getByTestId("contacts-export").click()]);
  a.off("request", watch);
  expect(exported.suggestedFilename()).toMatch(/^niara-contacts-\d{4}-\d{2}-\d{2}\.json$/);
  const doc = JSON.parse(readFileSync((await exported.path())!, "utf8")) as { format: string; wallet: string; contacts: { name: string; address: string }[] };
  expect(doc.format).toBe("niara-wallet-contacts");
  expect(doc.wallet).toBe(walletA.toBase58());
  expect(doc.contacts.map((x) => x.name)).toEqual(["Padaria", aliasB]);
  expect(doc.contacts[0]!.address).toBe(legacyAddress);
  expect(sentDuringExport.filter((x) => x.includes("Padaria") || x.includes(legacyAddress))).toEqual([]);
  await expect(a.getByTestId("contacts-notice")).toHaveText("Your contacts were saved to a file on this device.");

  let confirmText = "";
  a.once("dialog", (d) => {
    confirmText = d.message();
    void d.accept();
  });
  await a.getByTestId("contacts-delete-all").click();
  await expect(a.getByTestId("contacts-notice")).toHaveText("All your contacts were deleted from Niara's server and from this device.");
  expect(confirmText).toContain("Delete all 2 contacts?");
  expect(confirmText).toContain("You will confirm with your passkey.");
  await expect(a.getByTestId("contacts-empty")).toBeVisible();
  const afterDelete = (await a.evaluate(() => fetch("/api/charges/contacts-vault").then((r) => r.json()))) as { vault: unknown; v1: unknown; deleted: { v: string; proof: { kind: string } } | null; recipients: unknown[] };
  expect(afterDelete.vault).toBeNull();
  expect(afterDelete.deleted?.v).toBe("deleted");
  // W7d: signed by the device's passkey (the server refuses the charges session key for this).
  expect(afterDelete.deleted?.proof.kind).toBe("passkey");
  expect(afterDelete.recipients).toEqual([]);
  expect(JSON.stringify(afterDelete)).not.toContain('"wraps"');
  // After a reload: an empty list, and contacts must be unlocked again to be used (the bindings went too).
  await a.reload();
  await expect(a.getByTestId("contacts-status")).toHaveAttribute("data-status", "locked", { timeout: 60_000 });
  await expect(a.getByTestId("contact-row")).toHaveCount(0);

  await Promise.all([ctxA.close(), ctxB.close(), ctxC.close()]);
});
