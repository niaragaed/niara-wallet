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
const rpc = (getSignaturesForAddress: (...a: unknown[]) => Promise<unknown>) => ({ getSignaturesForAddress }) as unknown as Connection;

test("a reference with a successful signature is refused as already paid", async () => {
  let args: unknown[] = [];
  const c = rpc(async (...a) => ((args = a), [{ signature: "s", err: null }]));
  await assert.rejects(assertChargeUnpaid(c, reference), (e: unknown) => e instanceof PayRequestError && e.code === "already-paid" && e.message === ALREADY_PAID);
  assert.ok((args[0] as PublicKey).equals(reference));
  assert.deepEqual(args[1], { limit: 20 });
  assert.equal(args[2], "confirmed");
});

test("a newer failed signature does not hide an older successful one", async () => {
  const failed = { signature: "new", err: { InstructionError: [0, "Custom"] } };
  const c = rpc(async () => [failed, failed, { signature: "old", err: null }]);
  await assert.rejects(assertChargeUnpaid(c, reference), (e: unknown) => e instanceof PayRequestError && e.code === "already-paid");
});

test("buildPayTransaction stops at the guard: nothing else is read when the charge is paid", async () => {
  const c = rpc(async () => [{ signature: "s", err: null }]);
  await assert.rejects(buildPayTransaction(c, parsePayParams(q(good)), Keypair.generate().publicKey), (e: unknown) => e instanceof PayRequestError && e.code === "already-paid");
});

test("an unpaid reference (none, or only a failed attempt) passes the guard", async () => {
  await assertChargeUnpaid(rpc(async () => []), reference);
  await assertChargeUnpaid(rpc(async () => [{ signature: "s", err: { InstructionError: [0, "Custom"] } }]), reference);
});

test("if the RPC fails the guard fails closed", async () => {
  const c = rpc(async () => {
    throw new Error("503 from https://rpc.example/?api-key=SECRET");
  });
  await assert.rejects(assertChargeUnpaid(c, reference), (e: unknown) => e instanceof PayRequestError && e.code === "rpc-unavailable" && !e.message.includes("SECRET"));
  await assert.rejects(buildPayTransaction(c, parsePayParams(q(good)), Keypair.generate().publicKey), (e: unknown) => e instanceof PayRequestError && e.code === "rpc-unavailable");
});

test("the response message says what is being paid", () => {
  assert.equal(payMessage(parsePayParams(q(good))), "Paying 12.5 USDT to Niara Wallet");
  assert.equal(payMessage(parsePayParams(q({ ...good, message: "Lunch" }))), "Paying 12.5 USDT to Niara Wallet: Lunch");
});
