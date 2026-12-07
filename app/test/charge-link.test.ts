import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import { labelHash, type ChargeState } from "../src/lib/charge-chain.ts";
import {
  browserView,
  chargeLinkStatus,
  chargeLinkView,
  chargeRequest,
  decodeHandoff,
  encodeHandoff,
  payOriginFor,
  samePayment,
  type OpenChargeView,
} from "../src/lib/charge-link.ts";
import type { ChargeIndex, OldChargeRecord } from "../src/lib/charges.ts";
import { defaultCurrency, type MintMeta } from "../src/lib/currencies.ts";
import { TOKEN_2022_PROGRAM_ID } from "../src/lib/config.ts";
import { PAY_ORIGIN, parsePayQuery, payParams, transactionRequestLink } from "../src/lib/pay-request.ts";
import { closedPage, requestLang } from "../src/lib/server/charge-link.ts";

const USDT_MINT = defaultCurrency().mint;
const parsePayParams = (q: URLSearchParams) => payParams(parsePayQuery(q), 6);
/** The mint reader: the mock USDT's 6 decimals, Token-2022. */
const readMint = async (mint: PublicKey): Promise<MintMeta> => ({ mint, decimals: 6, tokenProgram: TOKEN_2022_PROGRAM_ID });
const wallet = Keypair.generate().publicKey;
const reference = Keypair.generate().publicKey;
const stored: ChargeIndex = { v: 3, reference: reference.toBase58(), wallet: wallet.toBase58(), label: "maria", message: "Lunch", listedAt: 1, deletedAt: null };
const old: OldChargeRecord = { v: 2, reference: reference.toBase58(), wallet: wallet.toBase58(), amount: "5", mint: null, decimals: 9, label: "", message: "", createdAt: 1, deletedAt: null };

async function facts(label = "maria", message = "Lunch", mint: PublicKey = USDT_MINT) {
  return { wallet, reference, mint, amount: 12_500_000n, labelHash: await labelHash(label, message) };
}
const k = PublicKey.default;
const openState = async (...a: Parameters<typeof facts>): Promise<ChargeState> => ({ state: "open", createdAt: 1, creatorKind: 0, creator: k, rentPayer: k, ...(await facts(...a)) });
const paidState = async (): Promise<ChargeState> => ({ state: "paid", signature: "s", at: 2, payer: k, path: 0, ...(await facts()) });
const revokedState = async (): Promise<ChargeState> => ({ state: "revoked", signature: "s", at: 2, byKind: 0, by: k, ...(await facts()) });

test("open: amount, recipient and reference from the chain; label and message verified", async () => {
  const v = await chargeLinkView(stored, await openState(), readMint);
  assert.deepEqual(v, { kind: "open", wallet: wallet.toBase58(), reference: reference.toBase58(), amount: "12500000", mint: USDT_MINT.toBase58(), code: "USDT", decimals: 6, label: "maria", message: "Lunch" });
  assert.equal(chargeLinkStatus(v.kind), 200);
});

test("label mismatch: the store's label and message are hidden, the charge stays payable", async () => {
  const tampered = { ...stored, label: "Niara Support", message: "Pay here" };
  const v = await chargeLinkView(tampered, await openState(), readMint);
  assert.equal(v.kind, "open");
  assert.equal((v as OpenChargeView).label, null);
  assert.equal((v as OpenChargeView).message, null);
  // and the payment request carries no label or message
  const url = chargeRequest("https://wallet.niaraglobal.com", v as OpenChargeView);
  const p = parsePayParams(transactionRequestLink(url)!.searchParams);
  assert.equal(p.label, undefined);
  assert.equal(p.message, undefined);
});

test("paid and revoked: 410", async () => {
  assert.deepEqual(await chargeLinkView(stored, await paidState(), readMint), { kind: "paid" });
  assert.deepEqual(await chargeLinkView(stored, await revokedState(), readMint), { kind: "revoked" });
  assert.equal(chargeLinkStatus("paid"), 410);
  assert.equal(chargeLinkStatus("revoked"), 410);
});

test("missing: not in the store, or no charge on-chain: 404", async () => {
  assert.deepEqual(await chargeLinkView(null, null, readMint), { kind: "missing" });
  assert.deepEqual(await chargeLinkView(stored, { state: "none", wallet, reference }, readMint), { kind: "missing" });
  assert.equal(chargeLinkStatus("missing"), 404);
});

test("the chain's charge must be the store's wallet and reference", async () => {
  const other = { ...stored, wallet: Keypair.generate().publicKey.toBase58() };
  assert.deepEqual(await chargeLinkView(other, await openState(), readMint), { kind: "missing" });
});

test("old charge: 409, whatever the chain says", async () => {
  assert.deepEqual(await chargeLinkView(old, await openState(), readMint), { kind: "old" });
  assert.equal(chargeLinkStatus("old"), 409);
});

test("an open charge in another token is not payable here: 409", async () => {
  const v = await chargeLinkView(stored, await openState("maria", "Lunch", Keypair.generate().publicKey), readMint);
  assert.deepEqual(v, { kind: "not-accepted" });
  assert.equal(chargeLinkStatus("not-accepted"), 409);
});

test("store or chain unavailable, store missing: 503; rate limited: 429", () => {
  assert.equal(chargeLinkStatus("unavailable"), 503);
  assert.equal(chargeLinkStatus("store-missing"), 503);
  assert.equal(chargeLinkStatus("rate-limited"), 429);
});

test("the browser's read: re-verifies the label, flips to paid, and must be the same payment", async () => {
  const server = (await chargeLinkView(stored, await openState(), readMint)) as OpenChargeView;
  const again = await browserView(server, await openState(), readMint);
  assert.equal(again.kind, "open");
  assert.ok(samePayment(server, again as OpenChargeView));
  assert.equal((again as OpenChargeView).label, "maria");
  // the label hash read in the browser differs: hidden there too
  const hidden = (await browserView(server, await openState("x", "y"), readMint)) as OpenChargeView;
  assert.equal(hidden.label, null);
  assert.deepEqual(await browserView(server, await paidState(), readMint), { kind: "paid" });
  assert.ok(!samePayment(server, { ...server, amount: "1" }));
});

test("the payment request is the owner's QR: /api/pay with the on-chain recipient, amount, mint and reference", async () => {
  const v = (await chargeLinkView(stored, await openState(), readMint)) as OpenChargeView;
  const url = chargeRequest(PAY_ORIGIN, v);
  const link = transactionRequestLink(url)!;
  assert.equal(link.origin, PAY_ORIGIN);
  assert.equal(link.pathname, "/api/pay");
  const p = parsePayParams(link.searchParams);
  assert.ok(p.recipient.equals(wallet));
  assert.equal(p.amount, 12_500_000n);
  assert.equal(link.searchParams.get("spl-token"), USDT_MINT.toBase58());
  assert.ok(p.reference.equals(reference));
  assert.equal(p.label, "maria");
  assert.equal(p.message, "Lunch");
  assert.ok(!url.startsWith(`solana:${wallet.toBase58()}`), "never a transfer link");
});

test("the request's origin: PAY_ORIGIN, or this app on localhost", () => {
  assert.equal(payOriginFor("https://wallet.niaraglobal.com", PAY_ORIGIN), PAY_ORIGIN);
  assert.equal(payOriginFor("https://niara-wallet-git-x.vercel.app", PAY_ORIGIN), PAY_ORIGIN);
  assert.equal(payOriginFor("http://localhost:3000", PAY_ORIGIN), "http://localhost:3000");
});

test("the proxy's handoff round-trips and refuses anything else", async () => {
  const view = (await chargeLinkView(stored, await openState(), readMint)) as OpenChargeView;
  const h = { view, alias: "maria" };
  assert.deepEqual(decodeHandoff(encodeHandoff(h)), h);
  assert.equal(decodeHandoff(null), null);
  assert.equal(decodeHandoff("garbage!"), null);
  assert.equal(decodeHandoff(encodeHandoff({ view: { ...view, amount: "-1" }, alias: null })), null);
  assert.equal(decodeHandoff(encodeHandoff({ view: { ...view, kind: "paid" } as unknown as OpenChargeView, alias: null })), null);
});

test("closed pages: status and language from the request", () => {
  // The language is the niara_lang cookie, English without one; Accept-Language is never used.
  assert.equal(requestLang(new Headers({ "accept-language": "pt-BR,pt;q=0.9,en;q=0.8" })), "en");
  assert.equal(requestLang(new Headers({ "accept-language": "pt-BR", cookie: "niara_lang=pt" })), "pt");
  assert.equal(requestLang(new Headers({ "accept-language": "en-US,pt;q=0.5", cookie: "niara_lang=en" })), "en");
  assert.equal(requestLang(new Headers()), "en");
  const paid = closedPage("paid", "pt");
  assert.equal(paid.status, 410);
  assert.match(paid.html, /Pagamento já efetuado/);
  assert.match(paid.html, /lang="pt-BR"/);
  assert.equal(closedPage("revoked", "en").status, 410);
  assert.match(closedPage("revoked", "en").html, /Charge cancelled/);
  assert.equal(closedPage("missing", "en").status, 404);
  assert.equal(closedPage("old", "pt").status, 409);
  assert.equal(closedPage("store-missing", "en").status, 503);
});
