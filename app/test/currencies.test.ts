// The charge-currency allowlist (lib/currencies.ts): one list per cluster, the limits per currency,
// the mint reads (decimals and token program from the account) and the money format.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  APP_CLUSTER,
  ChargeAmountError,
  CURRENCY_ORDER,
  DEFAULT_CHARGE_LIMITS,
  NIARA_FEE_CURRENCIES,
  NotAMintError,
  chargeCurrencies,
  chargeLimit,
  chargeUnits,
  checkChargeUnits,
  currencyOfCode,
  currencyOfMint,
  defaultCurrency,
  formatAmount,
  formatAsset,
  formatMoney,
  isChargeMint,
  overLimitText,
  plainAmount,
  readMintMeta,
  type Currency,
} from "../src/lib/currencies.ts";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "../src/lib/config.ts";

const devnet = chargeCurrencies("devnet");
const mainnet = chargeCurrencies("mainnet-beta");
const cur = (code: string) => currencyOfCode(code)!;

test("one allowlist per cluster, USDT and USDC first; BRLA is not in either", () => {
  assert.equal(APP_CLUSTER, "devnet");
  assert.deepEqual(CURRENCY_ORDER, ["USDT", "USDC", "EURC", "BRS"]);
  for (const list of [devnet, mainnet]) {
    assert.deepEqual(list.map((c) => c.code), ["USDT", "USDC", "EURC", "BRS"]);
    assert.deepEqual(list.filter((c) => c.primary).map((c) => c.code), ["USDT", "USDC"]);
    assert.deepEqual(list.map((c) => c.fiat), ["USD", "USD", "EUR", "BRL"]);
    assert.equal(new Set(list.map((c) => c.mint.toBase58())).size, list.length, "no mint twice");
  }
  assert.equal(currencyOfCode("BRLA", "devnet"), null);
  assert.equal(currencyOfCode("BRLA", "mainnet-beta"), null);
  assert.equal(currencyOfCode("SOL"), null);
  assert.equal(currencyOfCode("usdc")?.code, "USDC");
  assert.equal(defaultCurrency().code, "USDT");
  assert.deepEqual(NIARA_FEE_CURRENCIES, ["USDT", "USDC"]);
});

test("the devnet list: the test mints, named as tests; no source page", () => {
  assert.deepEqual(
    Object.fromEntries(devnet.map((c) => [c.code, c.mint.toBase58()])),
    {
      USDT: "8iWQ7VxYrkUv471vEoZ664eLwDzWinPiCJpRvcTUA24y",
      USDC: "5f6SexDbXjjU27W2ybYhzbp5gZe3tUSntvS8jhu9opmx",
      EURC: "8oqifgS9dT8iXEG595jHTUuszVSx5kWDyTQkqJVkim2i",
      BRS: "3H1zXgUGagnDW34hpyQhwZPrYmN1SKN13W5RDQ92T9xy",
    },
  );
  for (const c of devnet) {
    assert.match(c.name, /\(test\)$/, `${c.code} cannot pass for the real token`);
    assert.equal(c.source, null);
  }
});

test("the mainnet list is data only: each mint with its issuer's page, and none of them is chargeable on devnet", () => {
  const issuers: Record<string, RegExp> = {
    USDT: /^https:\/\/tether\.to\//,
    USDC: /^https:\/\/developers\.circle\.com\//,
    EURC: /^https:\/\/developers\.circle\.com\//,
    BRS: /^https:\/\/www\.nora\.finance\//,
  };
  for (const c of mainnet) {
    assert.match(c.source ?? "", issuers[c.code]!, `${c.code}: the issuer's own page`);
    assert.equal(isChargeMint(c.mint, "mainnet-beta"), true);
    assert.equal(isChargeMint(c.mint), false, `${c.code}'s mainnet mint is not chargeable on devnet`);
    assert.equal(currencyOfMint(c.mint.toBase58()), null);
    assert.ok(!devnet.some((d) => d.mint.equals(c.mint)), `${c.code}: no mainnet mint in the devnet list`);
  }
  assert.equal(mainnet.find((c) => c.code === "USDC")!.mint.toBase58(), "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
  for (const c of devnet) assert.equal(isChargeMint(c.mint, "mainnet-beta"), false, `${c.code}: no test mint on mainnet`);
  assert.equal(isChargeMint(Keypair.generate().publicKey), false);
});

test("limits per currency, in each currency's own units: USD 10,000; EUR 9,000; BRL 50,000", () => {
  assert.deepEqual(DEFAULT_CHARGE_LIMITS, { USD: 10_000n, EUR: 9_000n, BRL: 50_000n });
  const none = () => undefined;
  assert.equal(chargeLimit("USD", none), 10_000n);
  assert.equal(chargeLimit("EUR", none), 9_000n);
  assert.equal(chargeLimit("BRL", none), 50_000n);
  // At the limit: accepted; one base unit above: refused, for each currency with its own decimals.
  const cases: [string, number, string, string][] = [
    ["USDT", 6, "10000", "10000.000001"],
    ["USDC", 6, "10000", "10000.000001"],
    ["EURC", 6, "9000", "9000.000001"],
    ["EURC", 2, "9000", "9000.01"],
    ["BRS", 6, "50000", "50000.000001"],
  ];
  for (const [code, decimals, max, over] of cases) {
    const c = cur(code);
    assert.equal(chargeUnits(max, c, decimals), BigInt(max) * 10n ** BigInt(decimals), `${code} at its limit`);
    assert.throws(() => chargeUnits(over, c, decimals), (e: unknown) => e instanceof ChargeAmountError && e.code === "over-limit", `${code} above`);
    assert.equal(overLimitText(max, c), false);
    assert.equal(overLimitText(over, c), true);
  }
  // 10,000 is fine in BRL and USD, not in EUR.
  assert.equal(overLimitText("10000", cur("BRS")), false);
  assert.equal(overLimitText("10000", cur("EURC")), true);
});

test("limits are configurable per fiat; a bad value falls back to the default", () => {
  const read = (v: Record<string, string>) => (fiat: "USD" | "EUR" | "BRL") => v[fiat];
  assert.equal(chargeLimit("USD", read({ USD: "500" })), 500n);
  assert.equal(chargeLimit("EUR", read({ USD: "500" })), 9_000n);
  assert.equal(chargeLimit("BRL", read({ BRL: " 2500 " })), 2_500n);
  for (const bad of ["0", "-5", "1.5", "abc", "", "1e6"]) assert.equal(chargeLimit("USD", read({ USD: bad })), 10_000n, bad);
  // A limit passed in: 500 USD.
  assert.throws(() => chargeUnits("500.01", cur("USDC"), 6, 500n), (e: unknown) => e instanceof ChargeAmountError && e.code === "over-limit");
  assert.equal(chargeUnits("500", cur("USDC"), 6, 500n), 500_000_000n);
});

test("decimals come from the mint: a 2-decimal mint refuses a third decimal place; zero and junk are refused", () => {
  assert.equal(chargeUnits("12.34", cur("EURC"), 2), 1234n);
  assert.throws(() => chargeUnits("12.345", cur("EURC"), 2), (e: unknown) => e instanceof ChargeAmountError && e.code === "bad-amount");
  assert.equal(chargeUnits("12.345", cur("EURC"), 6), 12_345_000n);
  for (const bad of ["0", "0.000000", "", "-1", "1,5", "1e3", " . "]) {
    assert.throws(() => chargeUnits(bad, cur("USDT"), 6), (e: unknown) => e instanceof ChargeAmountError && e.code === "bad-amount", bad);
  }
  assert.throws(() => checkChargeUnits(0n, cur("BRS"), 6), ChargeAmountError);
});

test("readMintMeta: decimals and token program from the mint account, either program; anything else is not a mint", async () => {
  const mint = Keypair.generate().publicKey;
  const data = (decimals: number) => {
    const d = new Uint8Array(82);
    d[44] = decimals;
    return d;
  };
  const source = (owner: PublicKey | null, decimals = 6) => ({ getAccountInfo: async () => (owner ? { owner, data: data(decimals) } : null) });
  assert.deepEqual(await readMintMeta(source(TOKEN_PROGRAM_ID, 2), mint), { mint, decimals: 2, tokenProgram: TOKEN_PROGRAM_ID });
  assert.deepEqual(await readMintMeta(source(TOKEN_2022_PROGRAM_ID, 6), mint), { mint, decimals: 6, tokenProgram: TOKEN_2022_PROGRAM_ID });
  await assert.rejects(readMintMeta(source(null), mint), NotAMintError);
  await assert.rejects(readMintMeta(source(Keypair.generate().publicKey), mint), NotAMintError);
  // An RPC failure is not "not a mint": it propagates as is.
  await assert.rejects(readMintMeta({ getAccountInfo: async () => { throw new Error("rpc down"); } }, mint), /rpc down/);
});

test("money: US$, € and R$ with the reader's number format, at least two decimals, exact", () => {
  const money = (code: string, units: bigint, decimals: number, lang: "en" | "pt") => formatMoney(units, decimals, cur(code) as Currency, lang);
  assert.equal(money("USDT", 1_234_500_000n, 6, "en"), "US$ 1,234.50 USDT");
  assert.equal(money("USDC", 1_234_500_000n, 6, "pt"), "US$ 1.234,50 USDC");
  assert.equal(money("EURC", 9_500_000n, 6, "pt"), "€ 9,50 EURC");
  assert.equal(money("EURC", 900_000n, 2, "en"), "€ 9,000.00 EURC");
  assert.equal(money("BRS", 50_000_000_000n, 6, "pt"), "R$ 50.000,00 BRS");
  assert.equal(money("BRS", 1n, 6, "pt"), "R$ 0,000001 BRS");
  assert.equal(money("USDT", 12_345_678n, 6, "en"), "US$ 12.345678 USDT");
  assert.equal(formatAmount(1_234_500_000n, 6, "pt"), "1.234,5");
  assert.equal(plainAmount(1_234_500_000n, 6), "1234.5");
});

test("EURCV is removed (2026-12-06): no code, no mint, on either cluster; an old devnet EURCV charge is not chargeable or payable", () => {
  for (const cluster of ["devnet", "mainnet-beta"] as const) {
    assert.equal(currencyOfCode("EURCV", cluster), null, cluster);
    assert.ok(!chargeCurrencies(cluster).some((c) => c.code === ("EURCV" as string)), cluster);
  }
  // The devnet "Niara test EURCV" mint and the real (mainnet) EURCV mint.
  for (const mint of ["EPAVUH15hz1Sk8pcFNiHuABZPPsQvSyMKGbwdKH8LCiT", "DghpMkatCiUsofbTmid3M3kAbDTPqDwKiYHnudXeGG52"]) {
    assert.equal(currencyOfMint(mint), null);
    assert.equal(isChargeMint(mint), false);
    assert.equal(isChargeMint(mint, "mainnet-beta"), false);
  }
});

test("one amount format (task F): peg symbol, two decimals, ticker; en and pt; SOL and unlisted tokens without a peg", () => {
  const usdt = cur("USDT").mint;
  // The reference cases: an agent limit, an approval link, a charge, an allowance.
  assert.equal(formatAsset(8_000_000n, 6, usdt, "en"), "US$ 8.00 USDT");
  assert.equal(formatAsset(8_000_000n, 6, usdt, "pt"), "US$ 8,00 USDT");
  assert.equal(formatAsset(8_000_000n, 6, usdt.toBase58(), "pt"), "US$ 8,00 USDT", "a base58 string works too");
  assert.equal(formatAsset(1_234_567_890_000n, 6, cur("USDC").mint, "en"), "US$ 1,234,567.89 USDC");
  assert.equal(formatAsset(1_234_567_890_000n, 6, cur("USDC").mint, "pt"), "US$ 1.234.567,89 USDC");
  assert.equal(formatAsset(9_500_000n, 6, cur("EURC").mint, "pt"), "€ 9,50 EURC");
  assert.equal(formatAsset(50_000_000_000n, 6, cur("BRS").mint, "en"), "R$ 50,000.00 BRS");
  assert.equal(formatAsset(0n, 6, usdt, "en"), "US$ 0.00 USDT");
  // Never rounded: a sub-cent amount keeps its digits (a grant or a payment is shown exactly).
  assert.equal(formatAsset(1n, 6, usdt, "en"), "US$ 0.000001 USDT");
  assert.equal(formatAsset(12_345_678n, 6, usdt, "pt"), "US$ 12,345678 USDT");
  // SOL and tokens outside the allowlist: no peg symbol, never named as a currency.
  assert.equal(formatAsset(1_500_000_000n, 9, null, "en"), "1.50 SOL");
  assert.equal(formatAsset(2_500_000n, 9, null, "pt"), "0,0025 SOL");
  const other = Keypair.generate().publicKey.toBase58();
  assert.equal(formatAsset(2_000_000n, 6, other, "en"), `2.00 ${other.slice(0, 4)}…${other.slice(-4)}`);
  // A token with no decimals has no decimal part to pad.
  assert.equal(formatAsset(7n, 0, other, "en"), `7 ${other.slice(0, 4)}…${other.slice(-4)}`);
  // A mainnet mint is money on mainnet only.
  const mainUsdt = currencyOfCode("USDT", "mainnet-beta")!.mint;
  assert.equal(formatAsset(8_000_000n, 6, mainUsdt, "en", "mainnet-beta"), "US$ 8.00 USDT");
  assert.match(formatAsset(8_000_000n, 6, mainUsdt, "en"), /^8\.00 Es9v…/);
});
