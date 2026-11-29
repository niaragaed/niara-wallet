import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { USDT_MINT } from "../src/lib/config.ts";
import { DISC, SIZE } from "../src/lib/accounts.ts";
import { PROGRAM_ID } from "../src/lib/niara.ts";
import {
  PayRequestError,
  encodeTransactionRequest,
  isOwnPayLink,
  parsePayParams,
  payLink,
  transactionRequestLink,
} from "../src/lib/pay-request.ts";
import { associatedTokenAddress } from "../src/lib/spl.ts";
import { fakeSource, fakeTx } from "./fake-tx.ts";
import { ALREADY_PAID, assertChargeUnpaid, buildPayTransaction, parseAccount, payMessage } from "../src/lib/server/pay-transaction.ts";

const recipient = Keypair.generate().publicKey;
const reference = Keypair.generate().publicKey;
const ORIGIN = "https://wallet.niaraglobal.com";

const q = (o: Record<string, string>) => new URLSearchParams(o);
const good = { recipient: recipient.toBase58(), amount: "12.5", "spl-token": USDT_MINT.toBase58(), reference: reference.toBase58() };
const code = (f: () => unknown, c: string) => assert.throws(f, (e: unknown) => e instanceof PayRequestError && e.code === c);

test("parameters are validated", () => {
  const p = parsePayParams(q({ ...good, label: "maria", message: "Lunch" }));
  assert.ok(p.recipient.equals(recipient) && p.reference.equals(reference));
  assert.equal(p.amount, 12_500_000n);
  assert.equal(p.message, "Lunch");
  code(() => parsePayParams(q({ ...good, "spl-token": Keypair.generate().publicKey.toBase58() })), "bad-mint");
  code(() => parsePayParams(q({ ...good, "spl-token": "" })), "bad-mint");
  for (const amount of ["0", "-1", "1e9", "10000.000001", "999999999999", "1.1234567", "abc", ""]) {
    code(() => parsePayParams(q({ ...good, amount })), "bad-amount");
  }
  parsePayParams(q({ ...good, amount: "10000" }));
  code(() => parsePayParams(q({ ...good, reference: "not-a-key" })), "bad-reference");
  const two = q(good);
  two.append("reference", Keypair.generate().publicKey.toBase58());
  code(() => parsePayParams(two), "bad-reference");
  code(() => parsePayParams(q({ ...good, recipient: "x" })), "bad-recipient");
  code(() => parsePayParams(q({ ...good, message: "a".repeat(141) })), "bad-text");
});

test("the solana: URL is the URL-encoded link, and only this app's link is accepted", () => {
  const p = parsePayParams(q({ ...good, message: "Café & cake" }));
  const url = encodeTransactionRequest(ORIGIN, p);
  assert.ok(url.startsWith("solana:https%3A%2F%2Fwallet.niaraglobal.com%2Fapi%2Fpay%3F"));
  const link = transactionRequestLink(url)!;
  assert.equal(link.href, payLink(ORIGIN, p));
  assert.equal(parsePayParams(link.searchParams).message, "Café & cake");
  assert.ok(isOwnPayLink(link, [ORIGIN]));
  assert.ok(!isOwnPayLink(new URL(payLink("https://evil.example", p)), [ORIGIN]));
  assert.ok(!isOwnPayLink(new URL(`${ORIGIN}/api/relay?x=1`), [ORIGIN]));
  assert.equal(transactionRequestLink(`solana:${recipient.toBase58()}?amount=1`), null);
});

test("account must be a signing wallet", () => {
  assert.ok(parseAccount(recipient.toBase58()).equals(recipient));
  const pda = PublicKey.findProgramAddressSync([Buffer.from("x")], PROGRAM_ID)[0];
  assert.throws(() => parseAccount(pda.toBase58()), PayRequestError);
  assert.throws(() => parseAccount(42), PayRequestError);
});

/** Just enough of a Connection for the builder. */
function fakeConnection(accounts: Map<string, { owner: PublicKey; data: Uint8Array }>): Connection {
  return {
    getAccountInfo: async (k: PublicKey) => {
      const a = accounts.get(k.toBase58());
      return a ? { ...a, lamports: 1, executable: false, rentEpoch: 0 } : null;
    },
    getSignaturesForAddress: async () => [],
    getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1 }),
  } as unknown as Connection;
}

test("the builder refuses a recipient that is not a Niara wallet", async () => {
  const p = parsePayParams(q(good));
  const payer = Keypair.generate().publicKey;
  await assert.rejects(buildPayTransaction(fakeConnection(new Map()), p, payer), (e: unknown) => e instanceof PayRequestError && e.code === "not-a-wallet");
  // An account of the program that is not a Wallet (wrong discriminator) is refused too.
  const notWallet = new Uint8Array(SIZE.wallet);
  notWallet.set(DISC.alias, 0);
  const accounts = new Map([[recipient.toBase58(), { owner: PROGRAM_ID, data: notWallet }]]);
  await assert.rejects(buildPayTransaction(fakeConnection(accounts), p, payer), (e: unknown) => e instanceof PayRequestError && e.code === "not-a-wallet");
  await assert.rejects(buildPayTransaction(fakeConnection(accounts), p, recipient), PayRequestError);
  // The transaction it builds is checked on a local validator: test/integration/pay-request.integration.test.ts.
});

// The duplicate-payment guard, with a mocked RPC (/api/pay maps already-paid to 409 and rpc-unavailable to 503).
// The rule itself (lib/payment-proof.ts) is tested in payment-proof.test.ts.
const T22 = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const charge = parsePayParams(q(good));
const ata = associatedTokenAddress(recipient, USDT_MINT, T22);
const payerKey = Keypair.generate().publicKey;
const paying = (amount: bigint) =>
  fakeTx({
    keys: [payerKey, ata, reference],
    tokens: [
      { index: 0, mint: USDT_MINT, owner: payerKey, pre: 100_000_000n, post: 100_000_000n - amount },
      { index: 1, mint: USDT_MINT, owner: recipient, pre: 0n, post: amount },
    ],
  });
const asConn = (s: unknown) => s as Connection;

test("a reference with a valid payment of exactly the amount is refused as already paid", async () => {
  const src = fakeSource([{ signature: "s", tx: paying(12_500_000n) }]);
  await assert.rejects(assertChargeUnpaid(asConn(src), charge, T22), (e: unknown) => e instanceof PayRequestError && e.code === "already-paid" && e.message === ALREADY_PAID);
  assert.deepEqual(src.calls, [{ address: reference.toBase58(), options: { limit: 20 }, commitment: "confirmed" }]);
});

test("a transaction that only lists the reference does not make the charge paid", async () => {
  const fake = fakeTx({ keys: [payerKey, reference], lamports: { pre: [10_000, 0], post: [5_000, 0] } });
  await assertChargeUnpaid(asConn(fakeSource([{ signature: "spam", tx: fake }])), charge, T22);
  // Nor does a wrong amount to the right account.
  await assertChargeUnpaid(asConn(fakeSource([{ signature: "less", tx: paying(12_000_000n) }])), charge, T22);
});

test("a newer failed signature does not hide an older valid payment", async () => {
  const failed = { signature: "new", err: { InstructionError: [0, "Custom"] } };
  const src = fakeSource([failed, failed, { signature: "old", tx: paying(12_500_000n) }]);
  await assert.rejects(assertChargeUnpaid(asConn(src), charge, T22), (e: unknown) => e instanceof PayRequestError && e.code === "already-paid");
});

test("an unpaid reference (none, or only a failed attempt) passes the guard", async () => {
  await assertChargeUnpaid(asConn(fakeSource([])), charge, T22);
  await assertChargeUnpaid(asConn(fakeSource([{ signature: "s", err: { InstructionError: [0, "Custom"] } }])), charge, T22);
});

test("if the RPC fails the guard fails closed", async () => {
  const c = asConn({
    async getSignaturesForAddress() {
      throw new Error("503 from https://rpc.example/?api-key=SECRET");
    },
  });
  await assert.rejects(assertChargeUnpaid(c, charge, T22), (e: unknown) => e instanceof PayRequestError && e.code === "rpc-unavailable" && !e.message.includes("SECRET"));
});

test("the response message says what is being paid", () => {
  assert.equal(payMessage(parsePayParams(q(good))), "Paying 12.5 USDT to Niara Wallet");
  assert.equal(payMessage(parsePayParams(q({ ...good, message: "Lunch" }))), "Paying 12.5 USDT to Niara Wallet: Lunch");
});
