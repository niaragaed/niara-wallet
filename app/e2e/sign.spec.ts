// /sign end to end (E4b task A, W5 task B): the Niara Exchange site asks the wallet's passkey to sign an order
// intent and a cancellation. The site is played by pages Playwright serves at
// https://niaraglobal.com (route.fulfill), which open http://localhost:3000/sign as a popup and talk
// to it by postMessage, or send the browser there in the redirect form. The popup gets its own
// virtual authenticator holding a copy of the wallet's credential (one device, two windows).
//
// Checked: the summary and the exact text on screen; the result reaches only the asking origin,
// with exactly the five wire members; the signature verifies over the spec's challenge (domain ||
// u32_le(len) || text) with the local rpId and UV; rejecting answers "cancelled"; a text the
// engine would not build is refused without a passkey prompt; a request from an origin not on the
// allowlist is ignored; the redirect form answers in the return URL's fragment; and /sign's
// headers (COOP unsafe-none, no framing). W5 (protocol version 2): every request names its
// wallet; a text for another wallet than the request's is refused, as is a request for another
// wallet than this device's; a browser with no wallet signs with a passkey "on another device"
// (allowCredentials empty: here the popup's authenticator holds the wallet's discoverable
// credential, as a phone reached by the cross-device prompt would), and a passkey that is not a
// device of the wallet is refused (unknown_device).
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { p256 } from "@noble/curves/nist";
import { PublicKey } from "@solana/web3.js";

const APP = "http://localhost:3000";
const SITE = "https://niaraglobal.com";
const EVIL = "https://evil.example";
const PROGRAM = "B311xH3PcEx86gdRbuinrGrh1r9G2qzjDCji8uc6eD9v";
const CHAIN = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";
// The test USDT (6 decimals, cloned by local-validator.sh) is the payment asset; the asset is any other mint.
const USDT = "8iWQ7VxYrkUv471vEoZ664eLwDzWinPiCJpRvcTUA24y";
const ASSET = "8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR";
/** A wallet address that is not this browser's. */
const OTHER_WALLET = "Dq2WYyrNojQz5JT7uswos1PBcSu1tRYDtgbiPW8MAEeA";

const intentText = (wallet: string, program = PROGRAM) =>
  [
    "Niara Exchange order intent v2",
    "TESTNET ONLY: no real assets, no real money.",
    "",
    `Chain: ${CHAIN}`,
    `Program: ${program}`,
    `Wallet: ${wallet}`,
    "Side: buy",
    `Asset: ${ASSET}`,
    "Quantity: 10000000 (asset base units)",
    "Lot size: 1000000 (asset base units)",
    "Limit price: 2500000 (payment base units per lot)",
    "Time in force: GTC (rests in the book until filled, cancelled or expired)",
    `Payment asset: ${USDT}`,
    "Nonce: 0123456789abcdef0123456789abcdef",
    "Expires at: 1800000000 (unix seconds)",
  ].join("\n");
const cancelText = (wallet: string) =>
  [
    "Niara Exchange cancel order v1",
    "TESTNET ONLY: no real assets, no real money.",
    "",
    `Chain: ${CHAIN}`,
    `Program: ${PROGRAM}`,
    `Wallet: ${wallet}`,
    "Order nonce: 0123456789abcdef0123456789abcdef",
  ].join("\n");

const sha256 = (b: Uint8Array) => new Uint8Array(createHash("sha256").update(b).digest());
const b64u = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const unb64u = (s: string) => new Uint8Array(Buffer.from(s, "base64url"));
function challenge(kind: "intent" | "cancel", text: string): Uint8Array {
  const body = new TextEncoder().encode(text);
  const len = Buffer.alloc(4);
  len.writeUInt32LE(body.length);
  return sha256(Buffer.concat([Buffer.from(`niara-exchange:${kind}:v1`), len, body]));
}

/**
 * The site's page. It opens /sign on a click, answers READY with the request (sent to the exact
 * popup origin), and keeps every message it gets in window.__results. `pushy` sends the request
 * without waiting for READY (an origin the wallet must ignore).
 */
const sitePage = (pushy: boolean) => `<!doctype html><meta charset="utf-8"><title>site</title>
<button id="go">open</button>
<script>
  window.__results = [];
  let popup = null;
  const request = () => ({ type: "niara-sign:request", ...window.__req });
  window.addEventListener("message", (e) => {
    if (e.origin !== ${JSON.stringify(APP)} || e.source !== popup) return;
    if (e.data && e.data.type === "niara-sign:ready") popup.postMessage(request(), ${JSON.stringify(APP)});
    else window.__results.push(e.data);
  });
  document.getElementById("go").onclick = () => {
    popup = window.open(${JSON.stringify(`${APP}/sign`)}, "niara-sign", "popup,width=520,height=800");
    ${pushy ? `setInterval(() => popup && popup.postMessage(request(), "*"), 300);` : ""}
  };
</script>`;

async function authenticator(context: BrowserContext, page: Page) {
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  return { cdp, authenticatorId };
}

test("/sign: an order and a cancellation signed for niaraglobal.com, refusals, the redirect form", async ({ browser, request }) => {
  test.setTimeout(10 * 60_000);

  // Headers first: /sign keeps its opener and refuses to be framed.
  const head = await request.get(`${APP}/sign`);
  expect(head.headers()["cross-origin-opener-policy"]).toBe("unsafe-none");
  expect(head.headers()["x-frame-options"]).toBe("DENY");
  expect(head.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");

  const ctx = await browser.newContext();
  await ctx.route(`${SITE}/**`, (route) => route.fulfill({ contentType: "text/html", body: sitePage(false) }));
  await ctx.route(`${EVIL}/**`, (route) => route.fulfill({ contentType: "text/html", body: sitePage(true) }));
  const page = await ctx.newPage();
  const device = await authenticator(ctx, page);

  // A wallet on this device.
  await page.goto("/");
  await page.getByTestId("start-create").click();
  await page.getByTestId("create-wallet").click();
  await page.getByTestId("alias-skip").click(); // straight to Home
  const wallet = new PublicKey((await page.getByTestId("wallet-address").textContent())!.trim()).toBase58();
  const [cred] = (await device.cdp.send("WebAuthn.getCredentials", { authenticatorId: device.authenticatorId })).credentials;
  expect(cred).toBeTruthy();

  type Credential = NonNullable<typeof cred>;
  /** Opens /sign from `site` with `req`; the popup's authenticator holds `credential` (by default the wallet's). */
  async function open(site: Page, req: { kind: string; text: string; nonce: string; wallet: string }, credential: Credential = cred!) {
    await site.evaluate((r) => ((window as unknown as { __req: unknown }).__req = r), req);
    const popupP = site.context().waitForEvent("page");
    await site.locator("#go").click();
    const popup = await popupP;
    const auth = await authenticator(site.context(), popup);
    await auth.cdp.send("WebAuthn.addCredential", { authenticatorId: auth.authenticatorId, credential });
    return popup;
  }
  const results = (site: Page) => site.evaluate(() => (window as unknown as { __results: unknown[] }).__results);

  const site = await ctx.newPage();
  await site.goto(`${SITE}/trade`);

  // 1. An order intent: summary, exact text, signed; the result reaches the site.
  const text = intentText(wallet);
  let popup = await open(site, { kind: "intent", text, nonce: "site-nonce-intent-1", wallet });
  await expect(popup.getByTestId("sign-other-device")).toBeVisible(); // offered next to this device's passkey
  await expect(popup.getByTestId("sign-origin")).toHaveText(`Requested by ${SITE}`);
  await expect(popup.getByTestId("sign-side")).toHaveText("Buy");
  await expect(popup.getByTestId("sign-price")).toHaveText(/^US\$ 2\.50 USDT per lot of /);
  await expect(popup.getByTestId("sign-total")).toHaveText("US$ 25.00 USDT");
  expect(await popup.getByTestId("sign-text").textContent()).toBe(text);
  await expect(popup.getByTestId("sign-allowance-warning")).toContainText("no trading allowance for USDT");
  await popup.getByTestId("sign-confirm").click();
  await expect(popup.getByTestId("sign-done")).toHaveAttribute("data-outcome", "signed");
  await expect.poll(async () => (await results(site)).length).toBe(1);
  const [res] = (await results(site)) as { type: string; nonce: string; ok: boolean; kind: string; wallet: string; signature: Record<string, string> }[];
  expect({ type: res!.type, nonce: res!.nonce, ok: res!.ok, kind: res!.kind, wallet: res!.wallet }).toEqual({
    type: "niara-sign:result",
    nonce: "site-nonce-intent-1",
    ok: true,
    kind: "intent",
    wallet,
  });
  const sig = res!.signature;
  expect(Object.keys(sig)).toEqual(["scheme", "publicKey", "authenticatorData", "clientDataJSON", "signature"]);
  expect(sig.scheme).toBe("webauthn");
  for (const k of ["publicKey", "authenticatorData", "clientDataJSON", "signature"]) expect(sig[k]).toMatch(/^[A-Za-z0-9_-]+$/);
  const pub = unb64u(sig.publicKey!);
  const auth = unb64u(sig.authenticatorData!);
  const cdj = unb64u(sig.clientDataJSON!);
  const rs = unb64u(sig.signature!);
  expect(pub.length).toBe(33);
  expect(rs.length).toBe(64);
  const client = JSON.parse(new TextDecoder().decode(cdj)) as { type: string; challenge: string; origin: string };
  expect(client).toMatchObject({ type: "webauthn.get", challenge: b64u(challenge("intent", text)), origin: APP });
  expect(Buffer.from(auth.subarray(0, 32)).equals(Buffer.from(sha256(new TextEncoder().encode("localhost"))))).toBe(true);
  expect(auth[32]! & 0x05).toBe(0x05); // user present and verified
  const digest = sha256(Buffer.concat([auth, sha256(cdj)]));
  expect(p256.verify(rs, digest, pub, { prehash: false, lowS: true })).toBe(true);
  await popup.close();

  // 2. A cancellation, rejected by the user: "cancelled", nothing signed.
  popup = await open(site, { kind: "cancel", text: cancelText(wallet), nonce: "site-nonce-cancel-1", wallet });
  await expect(popup.getByTestId("sign-summary")).toContainText("0123456789abcdef0123456789abcdef");
  await popup.getByTestId("sign-reject").click();
  await expect(popup.getByTestId("sign-done")).toHaveAttribute("data-outcome", "rejected");
  await expect.poll(async () => (await results(site)).length).toBe(2);
  expect((await results(site))[1]).toEqual({ type: "niara-sign:result", nonce: "site-nonce-cancel-1", ok: false, error: "cancelled" });
  await popup.close();

  // 3. A text the engine would not build (another program): refused before any prompt.
  popup = await open(site, { kind: "intent", text: intentText(wallet, "11111111111111111111111111111111"), nonce: "site-nonce-bad-1", wallet });
  await expect(popup.getByTestId("sign-done")).toHaveAttribute("data-outcome", "invalid_text");
  await expect(popup.getByTestId("sign-confirm")).toHaveCount(0);
  await expect.poll(async () => (await results(site)).length).toBe(3);
  expect((await results(site))[2]).toEqual({ type: "niara-sign:result", nonce: "site-nonce-bad-1", ok: false, error: "invalid_text" });
  await popup.close();

  // 3b. The request's wallet is not the text's: refused before any prompt.
  popup = await open(site, { kind: "intent", text, nonce: "site-nonce-mismatch", wallet: OTHER_WALLET });
  await expect(popup.getByTestId("sign-done")).toHaveAttribute("data-outcome", "invalid_request");
  await expect.poll(async () => (await results(site)).length).toBe(4);
  expect((await results(site))[3]).toEqual({ type: "niara-sign:result", nonce: "site-nonce-mismatch", ok: false, error: "invalid_request" });
  await popup.close();

  // 3c. A request for another wallet than this device's: wrong_wallet, no prompt.
  popup = await open(site, { kind: "cancel", text: cancelText(OTHER_WALLET), nonce: "site-nonce-other", wallet: OTHER_WALLET });
  await expect(popup.getByTestId("sign-done")).toHaveAttribute("data-outcome", "wrong_wallet");
  await expect(popup.getByTestId("sign-other-device")).toHaveCount(0);
  await expect.poll(async () => (await results(site)).length).toBe(5);
  expect((await results(site))[4]).toEqual({ type: "niara-sign:result", nonce: "site-nonce-other", ok: false, error: "wrong_wallet" });
  await popup.close();

  // 4. An origin not on the allowlist gets no READY and its requests are ignored.
  const evil = await ctx.newPage();
  await evil.goto(`${EVIL}/x`);
  popup = await open(evil, { kind: "intent", text, nonce: "evil-nonce-0001", wallet });
  await popup.waitForTimeout(3000);
  await expect(popup.getByTestId("sign-waiting")).toBeVisible();
  await expect(popup.getByTestId("sign-summary")).toHaveCount(0);
  expect(await results(evil)).toEqual([]);
  await popup.close();

  // 5. The redirect form: the request in /sign's fragment, the result in the return URL's fragment.
  const cancel = cancelText(wallet);
  const frag = new URLSearchParams({ kind: "cancel", text: b64u(new TextEncoder().encode(cancel)), nonce: "site-nonce-redirect", wallet, return_url: `${SITE}/back?x=1` });
  await page.goto(`/sign#${frag}`);
  await expect(page.getByTestId("sign-origin")).toHaveText(`Requested by ${SITE}`);
  expect(await page.getByTestId("sign-text").textContent()).toBe(cancel);
  await page.getByTestId("sign-confirm").click();
  await page.waitForURL(`${SITE}/back?x=1#niara_sign=*`);
  const back = new URL(page.url());
  const out = JSON.parse(Buffer.from(new URLSearchParams(back.hash.slice(1)).get("niara_sign")!, "base64url").toString("utf8")) as {
    ok: boolean;
    nonce: string;
    kind: string;
    signature: Record<string, string>;
  };
  expect({ ok: out.ok, nonce: out.nonce, kind: out.kind }).toEqual({ ok: true, nonce: "site-nonce-redirect", kind: "cancel" });
  const c2 = JSON.parse(Buffer.from(out.signature.clientDataJSON!, "base64url").toString("utf8")) as { challenge: string };
  expect(c2.challenge).toBe(b64u(challenge("cancel", cancel)));

  // 6. A return URL off the allowlist: nowhere to answer, nothing to sign.
  await page.goto("about:blank");
  await page.goto(`/sign#${new URLSearchParams({ kind: "cancel", text: b64u(new TextEncoder().encode(cancel)), nonce: "site-nonce-redirect", wallet, return_url: `${EVIL}/back` })}`);
  await expect(page.getByText("Open this page from the Niara Exchange")).toBeVisible();
  await expect(page.getByTestId("sign-confirm")).toHaveCount(0);

  // 6b. The redirect form without a wallet (version 1): invalid_request, answered at the return URL.
  await page.goto("about:blank");
  await page.goto(`/sign#${new URLSearchParams({ kind: "cancel", text: b64u(new TextEncoder().encode(cancel)), nonce: "site-nonce-v1-req", return_url: `${SITE}/back` })}`);
  await page.waitForURL(`${SITE}/back#niara_sign=*`);
  const v1 = JSON.parse(Buffer.from(new URLSearchParams(new URL(page.url()).hash.slice(1)).get("niara_sign")!, "base64url").toString("utf8"));
  expect(v1).toEqual({ type: "niara-sign:result", nonce: "site-nonce-v1-req", ok: false, error: "invalid_request" });

  // 7. Another browser with no wallet: only "Use a passkey on another device". The popup's
  // authenticator holds the wallet's discoverable credential (the phone the cross-device prompt
  // would reach); it is a device of the wallet on-chain, so the order is signed by its key.
  const other = await browser.newContext();
  await other.route(`${SITE}/**`, (route) => route.fulfill({ contentType: "text/html", body: sitePage(false) }));
  const site2 = await other.newPage();
  await site2.goto(`${SITE}/trade`);
  popup = await open(site2, { kind: "intent", text, nonce: "site-nonce-elsewhere", wallet });
  await expect(popup.getByTestId("sign-no-local")).toBeVisible();
  await expect(popup.getByTestId("sign-confirm")).toHaveCount(0);
  expect(await popup.getByTestId("sign-text").textContent()).toBe(text);
  await popup.getByTestId("sign-other-device").click();
  await expect(popup.getByTestId("sign-done")).toHaveAttribute("data-outcome", "signed");
  await expect.poll(async () => (await results(site2)).length).toBe(1);
  const [far] = (await results(site2)) as { ok: boolean; nonce: string; wallet: string; signature: Record<string, string> }[];
  expect({ ok: far!.ok, nonce: far!.nonce, wallet: far!.wallet }).toEqual({ ok: true, nonce: "site-nonce-elsewhere", wallet });
  expect(far!.signature.publicKey).toBe(sig.publicKey); // the wallet's on-chain passkey
  const farAuth = unb64u(far!.signature.authenticatorData!);
  const farCdj = unb64u(far!.signature.clientDataJSON!);
  expect((JSON.parse(new TextDecoder().decode(farCdj)) as { challenge: string }).challenge).toBe(b64u(challenge("intent", text)));
  expect(p256.verify(unb64u(far!.signature.signature!), sha256(Buffer.concat([farAuth, sha256(farCdj)])), pub, { prehash: false, lowS: true })).toBe(true);
  await popup.close();

  // 8. A discoverable passkey that is not a device of the wallet: unknown_device, nothing signed.
  const stranger: Credential = {
    credentialId: randomBytes(16).toString("base64"),
    isResidentCredential: true,
    rpId: "localhost",
    privateKey: generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
    userHandle: randomBytes(16).toString("base64"),
    signCount: 0,
  };
  popup = await open(site2, { kind: "cancel", text: cancelText(wallet), nonce: "site-nonce-stranger", wallet }, stranger);
  await popup.getByTestId("sign-other-device").click();
  await expect(popup.getByTestId("sign-done")).toHaveAttribute("data-outcome", "unknown_device");
  await expect.poll(async () => (await results(site2)).length).toBe(2);
  expect((await results(site2))[1]).toEqual({ type: "niara-sign:result", nonce: "site-nonce-stranger", ok: false, error: "unknown_device" });
  await popup.close();

  await other.close();
  await ctx.close();
});
