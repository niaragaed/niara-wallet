// The no-JavaScript render of /c/<reference>: the server's read as an inline SVG QR whose value is
// the same transaction request the browser shows; the charge page's CSP adds WalletConnect only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { chargeRequest, payOriginFor, type OpenChargeView } from "../src/lib/charge-link.ts";
import { PAY_ORIGIN } from "../src/lib/pay-request.ts";
import { defaultCurrency } from "../src/lib/currencies.ts";
import { requestOrigin, serverChargeQr } from "../src/lib/server/charge-qr.ts";
import { buildCsp, WALLETCONNECT_CSP } from "../src/lib/security/csp.ts";
import { memoryAuthorizationCache } from "../src/lib/wallets/mwa.ts";

const view: OpenChargeView = { kind: "open", wallet: Keypair.generate().publicKey.toBase58(), reference: Keypair.generate().publicKey.toBase58(), amount: "12500000", mint: defaultCurrency().mint.toBase58(), code: "USDT", decimals: 6, label: "maria", message: "Lunch" };

test("server QR: inline SVG of the same request string the browser builds", async () => {
  for (const origin of ["http://localhost:3000", "https://wallet.niaraglobal.com"]) {
    const qr = await serverChargeQr(view, origin);
    assert.equal(qr.request, chargeRequest(payOriginFor(origin, PAY_ORIGIN), view));
    assert.match(qr.svg, /^<svg[\s\S]*<\/svg>\s*$/);
    assert.doesNotMatch(qr.svg, /<script/i);
  }
});

test("requestOrigin: http only for localhost unless the proxy says otherwise", () => {
  assert.equal(requestOrigin("localhost:3000", null), "http://localhost:3000");
  assert.equal(requestOrigin("wallet.niaraglobal.com", null), "https://wallet.niaraglobal.com");
  assert.equal(requestOrigin("wallet.niaraglobal.com", "https"), "https://wallet.niaraglobal.com");
  assert.equal(requestOrigin("evil.example", "javascript"), "https://evil.example");
});

test("CSP: WalletConnect origins only when asked (the charge page), frames otherwise none", () => {
  const plain = buildCsp({ nonce: "n", dev: false, connect: [] });
  assert.match(plain, /frame-src 'none'/);
  assert.doesNotMatch(plain, /walletconnect/);
  const wc = buildCsp({ nonce: "n", dev: false, connect: [], walletConnect: true });
  for (const o of WALLETCONNECT_CSP.connect) assert.ok(wc.includes(o), o);
  assert.match(wc, /frame-src https:\/\/verify\.walletconnect\.com/);
  assert.match(wc, /frame-ancestors 'none'/);
});

test("MWA authorization lives in memory, not localStorage", async () => {
  const cache = memoryAuthorizationCache();
  assert.equal(await cache.get(), undefined);
  await cache.set({ accounts: [] } as never);
  assert.deepEqual(await cache.get(), { accounts: [] });
  await cache.clear();
  assert.equal(await cache.get(), undefined);
});
