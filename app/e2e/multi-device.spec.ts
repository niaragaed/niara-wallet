// Multi-device approval end to end, in Chrome with separate virtual WebAuthn
// authenticators (separate devices): a default 1-device wallet; a wallet
// created for 2 devices (the second joins through /join + /cosign, the user
// types the daily single-device allowance); one-device payments until the
// allowance, then both devices; an agent added by both and revoked by one.
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";

const RPC = process.env.E2E_RPC_URL ?? "http://127.0.0.1:8899";
const USDT_MINT = new PublicKey("8iWQ7VxYrkUv471vEoZ664eLwDzWinPiCJpRvcTUA24y");
const TOKEN_2022 = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const connection = new Connection(RPC, "confirmed");
const ata = (owner: PublicKey) =>
  PublicKey.findProgramAddressSync([owner.toBytes(), TOKEN_2022.toBytes(), USDT_MINT.toBytes()], ATA_PROGRAM)[0];
const usdt = async (owner: PublicKey) => Number((await connection.getTokenAccountBalance(ata(owner))).value.uiAmountString);

const run = Date.now().toString(36).slice(-6);

async function withAuthenticator(context: BrowserContext, page: Page, opts: { prf?: boolean } = {}) {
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
      // The WebAuthn PRF extension (hmac-secret): the contacts key comes from the passkey.
      ...(opts.prf ? { hasPrf: true } : {}),
    },
  });
}

/** The kind of contacts key this browser holds for its wallet ("prf" or "local"), and that it cannot be exported. */
async function contactsKeyKind(p: Page): Promise<string[]> {
  return p.evaluate(
    () =>
      new Promise<string[]>((resolve) => {
        const req = indexedDB.open("niara-wallet-contacts");
        req.onsuccess = () => {
          const get = req.result.transaction("device").objectStore("device").getAll();
          get.onsuccess = () => resolve(get.result.map((r: { v?: number; kind: string; secret?: { kind: string; key?: CryptoKey }; ec?: { key: CryptoKey }; privateKey?: CryptoKey }) => (r.v === 3 ? `${r.kind}:${r.secret!.kind}:${r.secret!.kind === "native" ? r.secret!.key!.extractable : "sealed"}${r.ec ? `:ec:${r.ec.key.extractable}` : ""}` : `w7:${r.kind}:${r.privateKey?.extractable}`)));
        };
      }),
  );
}

async function onboard(page: Page, alias: string, devices = 1): Promise<PublicKey> {
  await page.goto("/");
  await page.getByTestId("start-create").click();
  await expect(page.getByTestId("devices-select")).toHaveValue("1"); // 1 device is preselected
  if (devices > 1) await page.getByTestId("devices-select").selectOption(String(devices));
  await page.getByTestId("create-wallet").click();
  await page.getByTestId("alias-input").fill(alias);
  await page.getByTestId("alias-register").click();
  await page.getByTestId("go-home").click();
  if (devices > 1) {
    await expect(page.getByTestId("setup-one-device")).toBeVisible();
    await page.goto("/");
  }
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

/** Device B opens the approval link shown on A and approves; the transaction is sent. */
/** The multi-device link on `p`, once the server has shortened it (/a/<id>, which redirects to /cosign#...). */
async function cosignLink(p: Page): Promise<string> {
  await expect(p.getByTestId("cosign-link")).toHaveAttribute("data-link", "short");
  const url = (await p.getByTestId("cosign-link-url").textContent())!.trim();
  expect(url).toMatch(/^http:\/\/localhost:3000\/a\/[A-Za-z0-9]{8}$/);
  return url;
}

async function approveOn(b: Page, url: string) {
  await b.goto("/");
  await b.goto(url);
  await expect(b.getByTestId("cosign-progress")).toHaveText("Approved by 1 of 2 devices");
  await b.getByTestId("cosign-approve").click();
  await expect(b.getByTestId("cosign-sent")).toBeVisible();
}

test("1 device by default; 2 devices chosen at creation; daily single-device allowance; one-device revoke", async ({ browser }) => {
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

  // 1. Default creation: one device, no setup to finish.
  const shopAlias = `e2e-shop-${run}`;
  const shopWallet = await onboard(shop, shopAlias);
  await expect(shop.getByTestId("setup-banner")).toHaveCount(0);

  // 2. Creation choosing 2 devices: the wallet is 1-device until setup ends.
  const wallet = await onboard(a, `e2e-md-${run}`, 2);
  await expect(a.getByTestId("setup-banner")).toBeVisible();
  await a.getByTestId("faucet").click();
  await expect(a.getByTestId("usdt-balance")).toHaveText("US$ 100.00 USDT");
  await a.getByTestId("setup-continue").click();
  await expect(a.getByTestId("setup-devices")).toHaveAttribute("data-have", "1");
  const joinUrl = (await a.getByTestId("join-link-url").textContent())!.trim();
  expect(joinUrl).toBe(`http://localhost:3000/join#w=${wallet.toBase58()}&rp=localhost`);
  await expect(a.getByTestId("join-link-whatsapp")).toHaveAttribute("href", /^https:\/\/wa\.me\/\?text=/);

  // The second device joins: it creates its passkey and shows an approval link...
  await b.goto(joinUrl);
  await b.getByTestId("join-create").click();
  const addUrl = await cosignLink(b);
  // ...that the first device opens (the short link pasted into setup) and approves.
  await a.getByTestId("setup-paste").fill(addUrl);
  await a.getByTestId("setup-open").click();
  await expect(a.getByTestId("cosign-action-label")).toHaveText("Add a device to this wallet");
  await a.getByTestId("cosign-approve").click();
  await expect(a.getByTestId("cosign-sent")).toBeVisible();
  await expect(b.getByTestId("join-ready")).toBeVisible({ timeout: 60_000 });
  await a.getByTestId("cosign-back-setup").click();
  await expect(a.getByTestId("setup-devices")).toHaveAttribute("data-have", "2", { timeout: 30_000 });

  // Allowance: typed by the user (no hidden default), explained in plain words.
  await expect(a.getByTestId("policy-threshold")).toHaveValue("2");
  await expect(a.getByTestId("policy-warning")).toBeVisible(); // 2 of 2: losing one device blocks protected actions
  await expect(a.getByTestId("policy-usdt")).toHaveValue("");
  await a.getByTestId("policy-save").click();
  await expect(a.getByText("Type the daily allowance for USDT and SOL (0 for none).")).toBeVisible();
  await a.getByTestId("policy-usdt").fill("10");
  await a.getByTestId("policy-sol").fill("0.5");
  await expect(a.getByTestId("policy-rule")).toHaveText("Up to US$ 10.00 USDT and 0.50 SOL in any 24 hours with one device; above that, 2 devices.");
  await a.getByTestId("policy-save").click(); // the threshold is still 1: this device alone sends it
  await expect(a.getByTestId("setup-done")).toBeVisible();
  await a.goto("/");
  await expect(a.getByTestId("usdt-balance")).toHaveText("US$ 100.00 USDT");
  await expect(a.getByTestId("setup-banner")).toHaveCount(0);

  // 3. Small payments with one device until the allowance; the next one needs both. The allowance counts
  // the last 24 hours of the chain clock (W7j), not a UTC day: a run that crosses midnight UTC (W6e's
  // first run did, at 21:13 in UTC-3) no longer gets the allowance back halfway, so nothing here
  // depends on the wall clock.
  await payByAlias(a, shopAlias, "4");
  await expect(a.getByTestId("pay-sent")).toBeVisible();
  await payByAlias(b, shopAlias, "4");
  await expect(b.getByTestId("pay-sent")).toBeVisible();
  await payByAlias(a, shopAlias, "3"); // 8 + 3 > 10
  const panel = a.getByTestId("cosign-panel");
  await expect(panel).toHaveAttribute("data-need", "2");
  const payUrl = await cosignLink(a);
  // The short link redirects to the full one, whose request is in the fragment only.
  const redirect = await a.request.get(payUrl, { maxRedirects: 0 });
  expect(redirect.status()).toBe(302);
  const full = new URL(redirect.headers()["location"]!);
  expect(full.pathname).toBe("/cosign");
  expect(full.search).toBe("");
  expect(full.hash).toMatch(/^#[A-Za-z0-9_-]+$/);
  expect(await usdt(shopWallet)).toBe(8);
  await approveOn(b, payUrl);
  expect(await usdt(shopWallet)).toBe(11);
  // The 2-device payment did not use the allowance: 2 more fit with one device, then nothing.
  await payByAlias(a, shopAlias, "2");
  await expect(a.getByTestId("pay-sent")).toBeVisible();
  await payByAlias(a, shopAlias, "0.5");
  await expect(a.getByTestId("cosign-panel")).toBeVisible();
  expect(await usdt(shopWallet)).toBe(13);

  // 4. Agents: adding one needs both devices; revoking needs one.
  const agent = Keypair.generate().publicKey;
  await a.goto("/agents");
  await a.getByTestId("agent-add").click();
  await a.getByTestId("agent-key").fill(agent.toBase58());
  await a.getByTestId("agent-max").fill("1");
  await a.getByTestId("agent-cap").fill("2");
  await a.getByTestId("agent-save").click();
  await approveOn(b, await cosignLink(a));
  await a.goto("/agents");
  const item = a.locator(`[data-testid=agent-item][data-agent="${agent.toBase58()}"]`);
  await expect(item).toHaveAttribute("data-status", "active");
  a.once("dialog", (d) => d.accept());
  await item.getByTestId("agent-revoke").click();
  await expect(a.getByTestId("agent-done")).toHaveText("Agent revoked");
  await expect(item).toHaveAttribute("data-status", "revoked");

  await Promise.all([ctxA.close(), ctxB.close(), ctxShop.close()]);
});

// Removing a device: the open charges it created stay payable (they live on-chain, whoever created
// them), and its charges session stops working on-chain at once.
test("removing a device keeps the open charges it created payable, ends its charges session and re-keys the contacts", async ({ browser }) => {
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  // W7c: B plays a browser without native MLKEM768-X25519 (no SubtleCrypto.supports), so it runs
  // every X-Wing operation in JS, while A encapsulates natively (Chromium 159; its own key is kept
  // JS-side because Chromium cannot store a native ML-KEM key): the two must share the contacts.
  await ctxB.addInitScript(() => {
    Object.defineProperty(SubtleCrypto, "supports", { value: undefined, configurable: true });
  });
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();
  await withAuthenticator(ctxA, a, { prf: true });
  await withAuthenticator(ctxB, b);
  a.on("dialog", (d) => d.accept());

  // A 1-device wallet (threshold 1) adds device B from Settings.
  await onboard(a, `e2e-rm-${run}`);
  await a.goto("/settings");
  await a.getByTestId("add-device").click();
  const joinUrl = (await a.getByTestId("join-link-url").textContent())!.trim();
  await b.goto(joinUrl);
  await b.getByTestId("join-create").click();
  await a.goto(await cosignLink(b));
  await a.getByTestId("cosign-approve").click();
  await expect(a.getByTestId("cosign-sent")).toBeVisible();
  await expect(b.getByTestId("join-ready")).toBeVisible({ timeout: 60_000 });

  // Device B creates a charge (its passkey registers its own 12-hour session key on-chain).
  await b.goto("/");
  await b.goto("/receive");
  await b.getByTestId("charge-amount").fill("3");
  await b.getByTestId("charge-create").click();
  const link = (await b.getByTestId("charge-short-link-url").textContent())!.trim();
  expect(link).toMatch(/^http:\/\/localhost:3000\/c\/[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  const opens = async () => (await a.request.get(link, { maxRedirects: 0 })).status();
  expect(await opens()).toBe(200);

  // W7: A unlocks contacts (its passkey has PRF: the key comes from it; one prompt also opens the
  // charges session) and adds one. B (a new passkey, no PRF here) enrolls and waits; the next time A
  // opens contacts it grants B, and B then reads the list.
  await a.goto("/pay?tab=contacts");
  await a.getByTestId("contacts-unlock").click();
  await expect(a.getByTestId("contacts-status")).toHaveAttribute("data-status", "ready", { timeout: 60_000 });
  expect(await contactsKeyKind(a)).toEqual([expect.stringMatching(/^prf:(native:false|js:sealed)$/)]);
  // W7b: two devices, and A's key comes from its passkey (PRF): no single-device notice.
  await expect(a.getByTestId("contacts-single-device")).toHaveCount(0);
  await a.getByTestId("contact-add-open").click();
  await a.getByTestId("contact-name").fill("Ana");
  await a.getByTestId("contact-target").fill(Keypair.generate().publicKey.toBase58());
  await a.getByTestId("contact-save").click();
  await expect(a.getByTestId("contacts-notice")).toHaveText("Contact saved", { timeout: 60_000 });
  await b.goto("/pay?tab=contacts");
  await b.getByTestId("contacts-unlock").click();
  await expect(b.getByTestId("contacts-pending")).toBeVisible({ timeout: 60_000 });
  expect(await contactsKeyKind(b)).toEqual(["local:js:sealed:ec:false"]); // W7c: B plays a browser without native ML-KEM
  await a.reload();
  await expect(a.getByTestId("contacts-note-granted")).toBeVisible({ timeout: 60_000 });
  await b.reload();
  await expect(b.locator('[data-testid="contact-row-name"]', { hasText: "Ana" })).toBeVisible({ timeout: 60_000 });
  await expect(b.getByTestId("contacts-single-device")).toHaveCount(0); // local key, but two devices

  // Device A removes B: nothing to sign again first.
  await a.goto("/settings");
  await expect(a.getByTestId("devices")).toHaveAttribute("data-count", "2");
  await a.getByTestId("device-remove-2").click();
  await expect(a.getByTestId("settings-done")).toBeVisible({ timeout: 60_000 });
  // W7: the contacts were re-encrypted under a new key wrapped for A only.
  await expect(a.getByTestId("settings-contacts-rotation")).toHaveAttribute("data-result", "rotated", { timeout: 60_000 });
  await expect(a.getByTestId("devices")).toHaveAttribute("data-count", "1", { timeout: 30_000 });
  // The removal is on-chain in the device history (spec §7): Settings lists it.
  await a.reload();
  await expect(a.getByTestId("removed-devices")).toHaveAttribute("data-count", "1", { timeout: 30_000 });

  await a.goto("/pay?tab=contacts");
  await expect(a.locator('[data-testid="contact-row-name"]', { hasText: "Ana" })).toBeVisible({ timeout: 60_000 });
  // A is now the only device, but its key is PRF-derived (the passkey re-derives it): still no notice.
  await expect(a.getByTestId("contacts-single-device")).toHaveCount(0);

  // The charge is still open on-chain: /c opens Pay, it does not refuse.
  expect(await opens()).toBe(200);

  // B's session key no longer works: its device is gone, so the program refuses it.
  await b.goto("/receive");
  await b.getByTestId("charge-amount").fill("1");
  await b.getByTestId("charge-create").click();
  await expect(b.getByText(/device that opened this session is no longer on the wallet|not on-chain any more|SessionDeviceRemoved|not registered on this wallet/i)).toBeVisible({ timeout: 60_000 });

  // The trading allowance (E4b task B): a token delegation to the Exchange's settlement vault
  // authority (spec §4), granted with the warning, listed, then revoked with one device (the
  // record closes). Settings links to it.
  await a.goto("/settings");
  await a.getByTestId("allowance-link").click();
  await expect(a).toHaveURL(/\/allowance$/);
  await expect(a.getByTestId("allowance-delegate")).toHaveText("84kn8YgJXxTVSRkBuNXLtxmeHDUiBMSSVzfgqzGmuu8U", { timeout: 30_000 });
  await expect(a.getByTestId("delegation-days")).toHaveValue("7");
  await expect(a.getByTestId("delegations-empty")).toBeVisible({ timeout: 30_000 });
  await a.getByTestId("delegation-amount").fill("2");
  await expect(a.getByTestId("delegation-warning")).toHaveText(
    "the Exchange can settle any amount up to the amount granted, at any price, until the program checks each signed order",
  );
  await expect(a.getByTestId("allowance-summary")).toContainText("US$ 2.00 USDT");
  await a.getByTestId("delegation-grant").click();
  await expect(a.getByTestId("delegation-done")).toBeVisible({ timeout: 60_000 });
  await expect(a.getByTestId("delegation")).toHaveAttribute("data-status", "active", { timeout: 30_000 });
  await a.getByTestId("delegation-revoke").click();
  await expect(a.getByTestId("delegations-empty")).toBeVisible({ timeout: 60_000 });

  await Promise.all([ctxA.close(), ctxB.close()]);
});

// W7e task A: two devices of one wallet paying at the same moment. Both read the wallet nonce and
// sign it before either payment lands (the test holds both relay requests until both are in flight,
// then lets them go together), so at most one of the two can execute (the program's rule: nonce ==
// wallet.nonce, consumed in the same transaction). The relayer sends them in order: the second is
// refused before it is sent (409 stale-nonce, no on-chain failure), the page says nothing was sent,
// and that device confirms again with the new nonce. Each payment lands exactly once.
//
// W7j task A: W6e failed here once. The winning device, right after its payment, saved the payee to
// its contacts, which opened a charges session: a second owner action that took the nonce the
// refused device's retry had just read (correctly, after the winner), so the retry was refused
// again. The test now waits until that follow-up action is on its way before confirming again, so
// every run meets W6e's race; the 409 reserves the wallet's next owner action for the refused
// device (owner-order.ts), whose retry lands whatever the winner does meanwhile.
test("two devices paying at the same moment: one lands, the other is refused before sending, confirms again, and both land once", async ({ browser }) => {
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const ctxShop = await browser.newContext();
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();
  const shop = await ctxShop.newPage();
  await withAuthenticator(ctxA, a);
  await withAuthenticator(ctxB, b);
  await withAuthenticator(ctxShop, shop);

  const shopAlias = `e2e-race-shop-${run}`;
  const shopWallet = await onboard(shop, shopAlias);
  // A 1-device wallet (threshold 1: each device pays alone) adds device B from Settings.
  const wallet = await onboard(a, `e2e-race-${run}`);
  await a.getByTestId("faucet").click();
  await expect(a.getByTestId("usdt-balance")).toHaveText("US$ 100.00 USDT");
  await a.goto("/settings");
  await a.getByTestId("add-device").click();
  const joinUrl = (await a.getByTestId("join-link-url").textContent())!.trim();
  await b.goto(joinUrl);
  await b.getByTestId("join-create").click();
  await a.goto(await cosignLink(b));
  await a.getByTestId("cosign-approve").click();
  await expect(a.getByTestId("cosign-sent")).toBeVisible();
  await expect(b.getByTestId("join-ready")).toBeVisible({ timeout: 60_000 });
  await b.goto("/");

  // Hold each device's first payment request until both are in flight, then release both together.
  let release!: () => void;
  const together = new Promise<void>((r) => (release = r));
  let held = 0;
  for (const p of [a, b]) {
    let first = true;
    await p.route("**/api/relay", async (route) => {
      if (route.request().method() !== "POST" || !first) return route.continue();
      first = false;
      if (++held === 2) release();
      await together;
      await route.continue();
    });
  }
  const relayed = (p: Page) =>
    p.waitForResponse((r) => r.url().endsWith("/api/relay") && r.request().method() === "POST").then(async (r) => ({ status: r.status(), body: (await r.json()) as { ok: boolean; code?: string; nonce?: string; turn?: string; turnSec?: number } }));
  const [ra, rb] = [relayed(a), relayed(b)];
  // Each device's second relay request: the winner's follow-up (its contacts' charges session).
  const secondRelay = (p: Page) => {
    let n = 0;
    return p.waitForRequest((r) => r.url().endsWith("/api/relay") && r.method() === "POST" && ++n === 2, { timeout: 90_000 }).catch(() => null);
  };
  const [secondA, secondB] = [secondRelay(a), secondRelay(b)];
  await Promise.all([payByAlias(a, shopAlias, "3"), payByAlias(b, shopAlias, "2")]);
  const [resA, resB] = await Promise.all([ra, rb]);
  console.log(`relay answers: A ${resA.status} ${resA.body.code ?? "ok"}, B ${resB.status} ${resB.body.code ?? "ok"}`);

  // Exactly one was sent; the other was refused before sending, with a clear code.
  const sentFirst = resA.body.ok ? a : b;
  const refused = resA.body.ok ? b : a;
  const refusedRes = resA.body.ok ? resB : resA;
  expect([resA.body.ok, resB.body.ok].filter(Boolean)).toHaveLength(1);
  expect(refusedRes.status).toBe(409);
  expect(refusedRes.body.code).toBe("stale-nonce");
  // The nonce after the winner (read by the relayer under the lock) and the wallet's next turn.
  expect(refusedRes.body.nonce).toMatch(/^\d+$/);
  expect(refusedRes.body.turn).toMatch(/^[0-9a-f]{32}$/);
  expect(refusedRes.body.turnSec).toBe(20);
  await expect(sentFirst.getByTestId("pay-sent")).toBeVisible({ timeout: 60_000 });
  await expect(refused.getByTestId("pay-error")).toHaveText(
    "Another device of this wallet sent an action first, so this one was not sent and nothing moved. Review it and confirm again.",
  );
  const firstAmount = sentFirst === a ? 3 : 2;
  expect(await usdt(shopWallet)).toBe(firstAmount);
  expect(await usdt(wallet)).toBe(100 - firstAmount);

  // W6e's race, every run: the winner's follow-up owner action is on its way before the refused
  // device confirms again. The retry still lands (its turn); the follow-up waits for it.
  const followUp = await (sentFirst === a ? secondA : secondB);
  if (!followUp) throw new Error("the winning device sent no follow-up owner action (its contacts' charges session) within 90 s");
  const followUpAnswer = followUp.response();
  // The refused device confirms again (a new passkey signature over the new nonce): it lands.
  await refused.getByTestId("pay-confirm").click();
  await expect(refused.getByTestId("pay-sent")).toBeVisible({ timeout: 60_000 });
  expect(await usdt(shopWallet)).toBe(5);
  expect(await usdt(wallet)).toBe(95);
  // The follow-up either got in before the refusal (the 409's nonce then counts it) or waited for the
  // retry and was refused before sending: never sent with a used nonce, never failed on-chain.
  const follow = await (await followUpAnswer)!.json() as { ok: boolean; code?: string };
  console.log(`winner's follow-up: ${follow.ok ? "ok" : follow.code}`);
  expect(follow.ok || follow.code === "stale-nonce").toBe(true);

  await Promise.all([ctxA.close(), ctxB.close(), ctxShop.close()]);
});
