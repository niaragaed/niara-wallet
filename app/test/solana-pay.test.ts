import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { encodeSolanaPayUrl, parseSolanaPayUrl, SolanaPayError } from "../src/lib/solana-pay.ts";
import { formatUnits, toBaseUnits } from "../src/lib/units.ts";
import { defaultCurrency } from "../src/lib/currencies.ts";

const USDT_MINT = defaultCurrency().mint;

const recipient = Keypair.generate().publicKey;
const reference = Keypair.generate().publicKey;

test("transfer request round trip", () => {
  const url = encodeSolanaPayUrl({ recipient, amount: "12.5", splToken: USDT_MINT, reference, label: "Café Niara", message: "Order #12 & more" });
  const r = parseSolanaPayUrl(url);
  assert.ok(r.recipient.equals(recipient));
  assert.equal(r.amount, "12.5");
  assert.ok(r.splToken?.equals(USDT_MINT));
  assert.equal(r.references.length, 1);
  assert.ok(r.references[0]!.equals(reference));
  assert.equal(r.label, "Café Niara");
  assert.equal(r.message, "Order #12 & more");
});

test("spec examples parse", () => {
  const r = parseSolanaPayUrl(`solana:${recipient.toBase58()}?amount=0.000000001&memo=OrderId1234`);
  assert.equal(r.amount, "0.000000001");
  assert.equal(r.memo, "OrderId1234");
  assert.equal(parseSolanaPayUrl(`solana:${recipient.toBase58()}`).amount, undefined);
});

test("invalid links are refused with a reason", () => {
  const code = (s: string) => {
    try {
      parseSolanaPayUrl(s);
      return null;
    } catch (e) {
      return e instanceof SolanaPayError ? e.code : "other";
    }
  };
  assert.equal(code("https://example.com"), "not-solana");
  assert.equal(code("solana:https%3A%2F%2Fexample.com%2Fpay"), "transaction-request");
  assert.equal(code("solana:https://example.com/pay"), "transaction-request");
  assert.equal(code("solana:notakey"), "bad-recipient");
  assert.equal(code(`solana:${recipient.toBase58()}?amount=1e3`), "bad-amount");
  assert.equal(code(`solana:${recipient.toBase58()}?amount=-1`), "bad-amount");
  assert.equal(code(`solana:${recipient.toBase58()}?spl-token=xyz`), "bad-token");
});

test("transaction requests are read only from Niara's own /api/pay", async () => {
  const { encodeTransactionRequest, PAY_ORIGIN } = await import("../src/lib/pay-request.ts");
  const { Keypair } = await import("@solana/web3.js");
  const reference = Keypair.generate().publicKey;
  const p = { recipient, currency: defaultCurrency(), decimals: 6, amount: 12_500_000n, reference, label: "maria", message: "Lunch" };
  const url = encodeTransactionRequest(PAY_ORIGIN, p);
  const r = parseSolanaPayUrl(url, [PAY_ORIGIN]);
  assert.ok(r.recipient.equals(recipient) && r.splToken!.equals(USDT_MINT) && r.references[0]!.equals(reference));
  assert.deepEqual([r.amount, r.label, r.message], ["12.5", "maria", "Lunch"]);
  const refuse = (u: string, origins = [PAY_ORIGIN]) =>
    assert.throws(() => parseSolanaPayUrl(u, origins), (e: unknown) => e instanceof SolanaPayError);
  refuse(url, []); // nothing allowed
  refuse(encodeTransactionRequest("https://evil.example", p)); // other host
  refuse(encodeTransactionRequest("https://wallet.niaraglobal.com.evil.example", p));
  refuse(url.replace("%2Fapi%2Fpay", "%2Fapi%2Frelay")); // other path
  refuse(url.replace(USDT_MINT.toBase58(), Keypair.generate().publicKey.toBase58())); // wrong mint
  refuse(url.replace("amount%3D12.5", "amount%3D99999999")); // absurd amount
  assert.ok(parseSolanaPayUrl(encodeTransactionRequest("http://localhost:3000", p), ["http://localhost:3000"]));
});

test("decimal amounts are exact", () => {
  assert.equal(toBaseUnits("1.5", 6), 1_500_000n);
  assert.equal(toBaseUnits("0.000001", 6), 1n);
  assert.equal(toBaseUnits(".5", 6), 500_000n);
  assert.throws(() => toBaseUnits("0.0000001", 6));
  assert.throws(() => toBaseUnits("1,5", 6));
  assert.throws(() => toBaseUnits("-1", 6));
  assert.equal(formatUnits(1_234_567_890n, 6), "1,234.56789");
  assert.equal(formatUnits(100_000_000n, 6), "100");
  assert.equal(formatUnits(1_000_000_001n, 9, 6), "1");
});
