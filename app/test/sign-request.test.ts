// E4b task A, W5 task B: the /sign round trip (lib/sign-request.ts): origins, messages (with the
// wallet), the redirect form.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fromBase64Url, toBase64Url } from "../src/lib/bytes.ts";
import {
  READY_TYPE,
  REQUEST_TYPE,
  RESULT_PARAM,
  RESULT_TYPE,
  SIGN_ORIGINS,
  SIGN_PROTOCOL_VERSION,
  checkReturnUrl,
  echoNonce,
  isSignOrigin,
  parseRedirectRequest,
  parseRequestMessage,
  parseWalletAddress,
  resultUrl,
  type SignResult,
} from "../src/lib/sign-request.ts";

const TEXT = "Niara Exchange cancel order v1\nTESTNET ONLY: no real assets, no real money.";
const NONCE = "site-nonce-0001";
const WALLET = "Dq2WYyrNojQz5JT7uswos1PBcSu1tRYDtgbiPW8MAEeA";

test("only the site's apex origin, exactly (www answers 308 to it)", () => {
  assert.deepEqual([...SIGN_ORIGINS], ["https://niaraglobal.com"]);
  assert.equal(isSignOrigin("https://niaraglobal.com"), true);
  for (const bad of [
    "https://www.niaraglobal.com",
    "http://niaraglobal.com",
    "https://niaraglobal.com:443",
    "https://niaraglobal.com/",
    "https://evil.niaraglobal.com",
    "https://wallet.niaraglobal.com",
    "https://niaraglobal.com.evil.example",
    "null",
    "",
  ]) {
    assert.equal(isSignOrigin(bad), false, bad);
  }
  assert.equal(READY_TYPE, "niara-sign:ready");
  assert.equal(SIGN_PROTOCOL_VERSION, 2);
});

test("the wallet is a canonical base58 address", () => {
  assert.equal(parseWalletAddress(WALLET), WALLET);
  assert.equal(parseWalletAddress("11111111111111111111111111111111"), "11111111111111111111111111111111");
  for (const bad of [
    undefined,
    null,
    42,
    "",
    "not an address",
    WALLET.slice(0, 30), // too short
    `${WALLET}1`, // too long
    "0OIl" + WALLET.slice(4), // characters outside base58
    ` ${WALLET}`,
    "1" + WALLET, // a leading zero byte: 33 bytes
  ]) {
    assert.equal(parseWalletAddress(bad), null, String(bad));
  }
});

test("a request message is exactly { type, kind, text, nonce, wallet }", () => {
  const req = { type: REQUEST_TYPE, kind: "intent", text: TEXT, nonce: NONCE, wallet: WALLET };
  assert.deepEqual(parseRequestMessage(req), { kind: "intent", text: TEXT, nonce: NONCE, wallet: WALLET });
  assert.deepEqual(parseRequestMessage({ ...req, kind: "cancel" }), { kind: "cancel", text: TEXT, nonce: NONCE, wallet: WALLET });
  for (const bad of [
    null,
    "string",
    [],
    { type: REQUEST_TYPE, kind: "intent", text: TEXT, nonce: NONCE }, // version 1: no wallet
    { type: REQUEST_TYPE, kind: "intent", text: TEXT, wallet: WALLET },
    { ...req, extra: 1 },
    { ...req, type: "other" },
    { ...req, kind: "transfer" },
    { ...req, text: "" },
    { ...req, text: "x".repeat(4097) },
    { ...req, nonce: "short" },
    { ...req, nonce: "has space in it" },
    { ...req, wallet: "" },
    { ...req, wallet: "not-a-wallet" },
    { ...req, wallet: WALLET.slice(0, 30) },
    { ...req, wallet: 7 },
  ]) {
    assert.equal(parseRequestMessage(bad), null, JSON.stringify(bad));
  }
});

test("redirect: return_url must be https on an allowlisted origin; the text travels as base64url UTF-8", () => {
  const frag = (p: Record<string, string>) => new URLSearchParams(p).toString();
  const ret = "https://niaraglobal.com/trade?m=1";
  const text = toBase64Url(new TextEncoder().encode(TEXT));
  const ok = parseRedirectRequest(frag({ kind: "intent", text, nonce: NONCE, wallet: WALLET, return_url: ret }))!;
  assert.deepEqual(ok.request, { kind: "intent", text: TEXT, nonce: NONCE, wallet: WALLET });
  assert.equal(ok.returnUrl?.href, ret);
  // No wallet, or one that does not parse: a request /sign refuses (answered at the return URL).
  for (const wallet of [undefined, "", "xyz", WALLET.slice(0, 30)]) {
    const p = { kind: "intent", text, nonce: NONCE, return_url: ret, ...(wallet === undefined ? {} : { wallet }) };
    const r = parseRedirectRequest(frag(p))!;
    assert.equal(r.request, null, String(wallet));
    assert.equal(r.returnUrl?.href, ret);
  }
  assert.equal(parseRedirectRequest(frag({ kind: "intent", text, nonce: NONCE, wallet: WALLET, return_url: "https://www.niaraglobal.com/trade" }))!.returnUrl, null);
  assert.equal(parseRedirectRequest(frag({ kind: "intent" })), null, "no return_url: the popup form");
  for (const bad of ["http://niaraglobal.com/x", "https://evil.example/x", "https://user:pw@niaraglobal.com/", "javascript:alert(1)", "https://niaraglobal.com.evil.example/"]) {
    assert.equal(parseRedirectRequest(frag({ kind: "intent", text: "eA", nonce: NONCE, return_url: bad }))!.returnUrl, null, bad);
    assert.equal(checkReturnUrl(bad), null, bad);
  }
  // A text that is not UTF-8 is not a request.
  const notUtf8 = parseRedirectRequest(frag({ kind: "intent", text: toBase64Url(Uint8Array.from([0xff, 0xfe])), nonce: NONCE, wallet: WALLET, return_url: ret }))!;
  assert.equal(notUtf8.request, null);
  assert.equal(notUtf8.returnUrl?.href, ret);
});

test("redirect: the result goes in the return URL's fragment, replacing any fragment there", () => {
  const result: SignResult = { type: RESULT_TYPE, nonce: NONCE, ok: false, error: "cancelled" };
  const url = new URL(resultUrl(new URL("https://niaraglobal.com/trade?m=1#old"), result));
  assert.equal(url.origin + url.pathname + url.search, "https://niaraglobal.com/trade?m=1");
  const p = new URLSearchParams(url.hash.slice(1));
  assert.deepEqual(JSON.parse(new TextDecoder().decode(fromBase64Url(p.get(RESULT_PARAM)!))), result);
  assert.equal(echoNonce(NONCE), NONCE);
  assert.equal(echoNonce(42), "");
});

test("/sign keeps its opener (COOP unsafe-none) and every page refuses framing", async () => {
  // next.config.ts is compiled as CommonJS by Next and reads __dirname; give the ES module run one.
  (globalThis as { __dirname?: string }).__dirname = new URL("..", import.meta.url).pathname;
  const { default: config } = await import("../next.config.ts");
  const rules = await config.headers!();
  const sign = rules.find((r) => r.source === "/sign");
  assert.deepEqual(sign?.headers, [{ key: "Cross-Origin-Opener-Policy", value: "unsafe-none" }]);
  const all = rules.find((r) => r.source === "/:path*")!;
  assert.ok(all.headers.some((h) => h.key === "X-Frame-Options" && h.value === "DENY"));
  assert.ok(!all.headers.some((h) => h.key === "Cross-Origin-Opener-Policy"), "no site-wide COOP that would sever /sign's opener");
});
