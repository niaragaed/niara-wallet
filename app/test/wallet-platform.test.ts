// Layout per platform: detection only orders the options, every option is always there.
import { test } from "node:test";
import assert from "node:assert/strict";
import { detectPlatform, looksLikeTor, type PayOption } from "../src/lib/wallets/platform.ts";
import { browseLink } from "../src/lib/wallets/browse.ts";
import { UA } from "./helpers/user-agents.ts";


const ALL: PayOption[] = ["connect", "browse", "walletconnect", "qr", "ledger", "trezor", "niara"];
const first = (ua: string, extra: object = {}) => detectPlatform({ userAgent: ua, ...extra }).order[0];

test("primary option per platform", () => {
  assert.equal(first(UA.winChrome), "connect");
  assert.equal(first(UA.winFirefox), "connect");
  assert.equal(first(UA.macSafari), "connect");
  assert.equal(first(UA.androidChrome), "connect");
  assert.equal(detectPlatform({ userAgent: UA.androidChrome }).mwa, true);
  assert.equal(first(UA.samsung), "browse");
  assert.equal(detectPlatform({ userAgent: UA.samsung }).mwa, false);
  assert.equal(first(UA.iphone), "browse");
  assert.equal(detectPlatform({ userAgent: UA.ipad, maxTouchPoints: 1 }).kind, "ios");
  assert.equal(detectPlatform({ userAgent: UA.macSafari, maxTouchPoints: 0 }).kind, "desktop");
  assert.equal(first(UA.tor), "qr");
  assert.equal(first(UA.ps5), "qr");
  assert.equal(first(UA.xbox), "qr");
  // Inside a wallet app's browser (a wallet registered itself): connect first.
  assert.equal(detectPlatform({ userAgent: UA.iphone, wallets: 1 }).kind, "wallet-browser");
});

test("every option on every platform (detection never removes one)", () => {
  for (const ua of Object.values(UA)) for (const w of [0, 1]) assert.deepEqual([...detectPlatform({ userAgent: ua, wallets: w }).order].sort(), [...ALL].sort(), ua);
});

test("Ledger over USB only on desktop Chromium with WebHID", () => {
  assert.equal(detectPlatform({ userAgent: UA.winChrome, webHid: true }).ledgerUsb, true);
  assert.equal(detectPlatform({ userAgent: UA.winEdge, webHid: true }).ledgerUsb, true);
  assert.equal(detectPlatform({ userAgent: UA.winOpera, webHid: true }).ledgerUsb, true);
  assert.equal(detectPlatform({ userAgent: UA.winChrome, webHid: false }).ledgerUsb, false);
  for (const ua of [UA.winFirefox, UA.macSafari, UA.androidChrome, UA.samsung, UA.iphone, UA.xbox]) assert.equal(detectPlatform({ userAgent: ua, webHid: true }).ledgerUsb, false, ua);
});

test("Tor heuristic: Firefox ESR shape without Win64", () => {
  assert.equal(looksLikeTor(UA.tor), true);
  assert.equal(looksLikeTor(UA.winFirefox), false);
});

test("browse links: the officially documented formats, url and ref URL-encoded", () => {
  const page = "https://wallet.niaraglobal.com/c/Ref123?x=1";
  assert.equal(browseLink("phantom", page), "https://phantom.com/ul/browse/https%3A%2F%2Fwallet.niaraglobal.com%2Fc%2FRef123%3Fx%3D1?ref=https%3A%2F%2Fwallet.niaraglobal.com");
  assert.equal(browseLink("solflare", page), "https://solflare.com/ul/v1/browse/https%3A%2F%2Fwallet.niaraglobal.com%2Fc%2FRef123%3Fx%3D1?ref=https%3A%2F%2Fwallet.niaraglobal.com");
  assert.equal(browseLink("backpack", page), "https://backpack.app/ul/v1/browse/https%3A%2F%2Fwallet.niaraglobal.com%2Fc%2FRef123%3Fx%3D1?ref=https%3A%2F%2Fwallet.niaraglobal.com");
});
