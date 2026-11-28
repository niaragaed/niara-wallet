import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import { buildIntent, normalizeAmount, parseAsset, parseTarget, TargetError } from "../src/target.ts";

const USDT = new PublicKey("8iWQ7VxYrkUv471vEoZ664eLwDzWinPiCJpRvcTUA24y");
const alice = Keypair.generate().publicKey;
const ref = Keypair.generate().publicKey;

test("parseTarget: address, alias (with or without @, any case), solana: URL", () => {
  const a = parseTarget(` ${alice.toBase58()} `);
  assert.ok(a.kind === "address" && a.recipient.equals(alice));
  assert.deepEqual(parseTarget("@Maria.S"), { kind: "alias", handle: "maria.s" });
  assert.deepEqual(parseTarget("maria"), { kind: "alias", handle: "maria" });
  const u = parseTarget(`solana:${alice.toBase58()}?amount=1.5&spl-token=${USDT.toBase58()}&reference=${ref.toBase58()}`);
  assert.ok(u.kind === "url" && u.request.recipient.equals(alice) && u.request.amount === "1.5" && u.request.references[0]!.equals(ref));
});

test("parseTarget rejects everything else", () => {
  for (const bad of [
    "",
    "   ",
    "ab", // too short for an alias
    "a".repeat(33),
    "has space",
    "ação",
    "https://evil.example/pay",
    "solana:https://example.com/tx", // transaction request
    "solana:notakey?amount=1",
    `solana:${alice.toBase58()}?amount=-1`,
    `solana:${alice.toBase58()}?amount=1e3`,
    `solana:${alice.toBase58()}?reference=${ref.toBase58()}&reference=${alice.toBase58()}`,
    "x".repeat(2000),
  ]) {
    assert.throws(() => parseTarget(bad), TargetError, JSON.stringify(bad.slice(0, 40)));
  }
});

test("parseAsset", () => {
  assert.deepEqual(parseAsset("sol", USDT), { kind: "sol" });
  assert.deepEqual(parseAsset(" SOL ", USDT), { kind: "sol" });
  assert.ok(parseAsset("usdt", USDT).kind === "token");
  const other = Keypair.generate().publicKey;
  const t = parseAsset(other.toBase58(), USDT);
  assert.ok(t.kind === "token" && t.mint.equals(other));
  assert.throws(() => parseAsset("dollars", USDT), TargetError);
});

test("normalizeAmount", () => {
  assert.equal(normalizeAmount("5"), "5");
  assert.equal(normalizeAmount("05.2500"), "5.25");
  assert.equal(normalizeAmount(0.1), "0.1");
  assert.equal(normalizeAmount("0"), "0");
  for (const bad of ["", "-1", "1e3", "1,5", ".5", "5.", "NaN", "0x10", "1 0"]) assert.throws(() => normalizeAmount(bad), TargetError, bad);
  assert.throws(() => normalizeAmount(1e-7), TargetError); // String(1e-7) is "1e-7"
});

test("buildIntent: alias or address means USDT unless told otherwise", () => {
  const i = buildIntent({ target: "maria", amount: "5" }, USDT);
  assert.ok(i.asset.kind === "token" && i.asset.mint.equals(USDT) && i.reference === null);
  const s = buildIntent({ target: alice.toBase58(), amount: 1, mint: "SOL" }, USDT);
  assert.equal(s.asset.kind, "sol");
  assert.equal(s.amount, "1");
});

test("buildIntent: a link supplies the asset and the reference", () => {
  const token = buildIntent({ target: `solana:${alice.toBase58()}?amount=3&spl-token=${USDT.toBase58()}&reference=${ref.toBase58()}`, amount: "3.00" }, USDT);
  assert.ok(token.asset.kind === "token" && token.asset.mint.equals(USDT));
  assert.ok(token.reference?.equals(ref));
  // No spl-token in the link means SOL (Solana Pay), never silently USDT.
  const sol = buildIntent({ target: `solana:${alice.toBase58()}?amount=0.5`, amount: "0.5" }, USDT);
  assert.equal(sol.asset.kind, "sol");
  // A link without an amount takes the argument.
  assert.equal(buildIntent({ target: `solana:${alice.toBase58()}`, amount: "2", mint: "SOL" }, USDT).amount, "2");
});

test("buildIntent: a link that disagrees with the arguments is refused", () => {
  const url = `solana:${alice.toBase58()}?amount=3&spl-token=${USDT.toBase58()}`;
  assert.throws(() => buildIntent({ target: url, amount: "30" }, USDT), /link asks for 3/);
  assert.throws(() => buildIntent({ target: url, amount: "3", mint: "SOL" }, USDT), /does not match the asset/);
  assert.throws(() => buildIntent({ target: `solana:${alice.toBase58()}?amount=1`, amount: "1", mint: "USDT" }, USDT), /does not match the asset/);
});
