import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { encodeSolanaPayUrl, parseSolanaPayUrl, SolanaPayError } from "../src/lib/solana-pay.ts";
import { formatUnits, toBaseUnits } from "../src/lib/units.ts";
import { USDT_MINT } from "../src/lib/config.ts";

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
  assert.equal(code("solana:notakey"), "bad-recipient");
  assert.equal(code(`solana:${recipient.toBase58()}?amount=1e3`), "bad-amount");
  assert.equal(code(`solana:${recipient.toBase58()}?amount=-1`), "bad-amount");
  assert.equal(code(`solana:${recipient.toBase58()}?spl-token=xyz`), "bad-token");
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
