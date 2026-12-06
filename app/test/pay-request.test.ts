import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID } from "../src/lib/config.ts";
import { defaultCurrency } from "../src/lib/currencies.ts";
import { DISC, SIZE } from "../src/lib/accounts.ts";
import { PROGRAM_ID } from "../src/lib/niara.ts";
import {
  PayRequestError,
  encodeTransactionRequest,
  isOwnPayLink,
  parsePayQuery,
  payLink,
  payParams,
  transactionRequestLink,
} from "../src/lib/pay-request.ts";
import { ALREADY_PAID, CHARGE_CANCELLED, NOT_A_CHARGE, buildPayTransaction, openChargeFor, parseAccount, payMessage } from "../src/lib/server/pay-transaction.ts";
import { base58Encode, concat } from "../src/lib/bytes.ts";
import { chargePda } from "../src/lib/niara.ts";

const USDT_MINT = defaultCurrency().mint;
/** The mock USDT has 6 decimals (read from its mint by /api/pay; fixed here, as the fake mint below says). */
const parsePayParams = (query: URLSearchParams) => payParams(parsePayQuery(query), 6);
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
  const p = parsePayQuery(q(good));
  const payer = Keypair.generate().publicKey;
  const mint = new Uint8Array(82);
  mint[44] = 6;
  const usdt: [string, { owner: PublicKey; data: Uint8Array }] = [USDT_MINT.toBase58(), { owner: TOKEN_2022_PROGRAM_ID, data: mint }];
  await assert.rejects(buildPayTransaction(fakeConnection(new Map([usdt])), p, payer), (e: unknown) => e instanceof PayRequestError && e.code === "not-a-wallet");
  // An account of the program that is not a Wallet (wrong discriminator) is refused too.
  const notWallet = new Uint8Array(SIZE.wallet);
  notWallet.set(DISC.alias, 0);
  const accounts = new Map([usdt, [recipient.toBase58(), { owner: PROGRAM_ID, data: notWallet }]]);
  await assert.rejects(buildPayTransaction(fakeConnection(accounts), p, payer), (e: unknown) => e instanceof PayRequestError && e.code === "not-a-wallet");
  await assert.rejects(buildPayTransaction(fakeConnection(accounts), p, recipient), PayRequestError);
  // The transaction it builds is checked on a local validator: test/integration/pay-request.integration.test.ts.
});

// Which charge /api/pay pays: only an open on-chain charge matching the link (/api/pay maps
// already-paid to 409, charge-cancelled to 410, not-a-charge to 404, rpc-unavailable to 503).
// A second payment is refused by the program itself (the account is gone): see test_charges.rs.
const charge = parsePayParams(q(good));
const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};
const label = new Uint8Array(32).fill(7);
const accountData = (amount: bigint, mint = USDT_MINT) =>
  concat(DISC.charge, Uint8Array.of(1), recipient.toBytes(), mint.toBytes(), u64(amount), reference.toBytes(), label, u64(1n), Uint8Array.of(2), recipient.toBytes(), recipient.toBytes(), Uint8Array.of(255));
const closedTx = (disc: Uint8Array, tail: Uint8Array) => ({
  blockTime: 1,
  transaction: { message: { staticAccountKeys: [recipient, PROGRAM_ID] } },
  meta: {
    err: null,
    loadedAddresses: { writable: [], readonly: [] },
    logMessages: [],
    innerInstructions: [
      { index: 0, instructions: [{ programIdIndex: 1, accounts: [], data: base58Encode(concat(DISC.eventIxTag, disc, chargePda(recipient, reference).toBytes(), recipient.toBytes(), reference.toBytes(), USDT_MINT.toBytes(), u64(12_500_000n), label, tail)) }] },
    ],
  },
});
const paidTail = concat(recipient.toBytes(), recipient.toBytes(), recipient.toBytes(), Uint8Array.of(0), u64(1n), u64(2n));
const revokedTail = concat(Uint8Array.of(0), recipient.toBytes(), u64(2n));
function conn(open: Uint8Array | null, history: unknown[] = []): Connection {
  return {
    async getAccountInfo(k: PublicKey) {
      return open && k.equals(chargePda(recipient, reference)) ? { owner: PROGRAM_ID, data: Buffer.from(open) } : null;
    },
    async getSignaturesForAddress() {
      return history.map((_, i) => ({ signature: `s${i}`, err: null }));
    },
    async getTransaction(sig: string) {
      return history[Number(sig.slice(1))] ?? null;
    },
  } as unknown as Connection;
}

test("an open on-chain charge with exactly the link's amount and token is the one paid", async () => {
  const c = await openChargeFor(conn(accountData(12_500_000n)), charge);
  assert.equal(c.amount, 12_500_000n);
  for (const bad of [accountData(12_000_000n), accountData(12_500_000n, Keypair.generate().publicKey)]) {
    await assert.rejects(openChargeFor(conn(bad), charge), (e: unknown) => e instanceof PayRequestError && e.code === "charge-mismatch");
  }
});

test("a paid or revoked charge, or a reference with no charge, gets no transaction", async () => {
  await assert.rejects(openChargeFor(conn(null, [closedTx(DISC.chargePaid, paidTail)]), charge), (e: unknown) => e instanceof PayRequestError && e.code === "already-paid" && e.message === ALREADY_PAID);
  await assert.rejects(openChargeFor(conn(null, [closedTx(DISC.chargeRevoked, revokedTail)]), charge), (e: unknown) => e instanceof PayRequestError && e.code === "charge-cancelled" && e.message === CHARGE_CANCELLED);
  await assert.rejects(openChargeFor(conn(null), charge), (e: unknown) => e instanceof PayRequestError && e.code === "not-a-charge" && e.message === NOT_A_CHARGE);
});

test("if the RPC fails, nothing is built (fails closed, no secret in the message)", async () => {
  const c = {
    async getAccountInfo() {
      throw new Error("503 from https://rpc.example/?api-key=SECRET");
    },
  } as unknown as Connection;
  await assert.rejects(openChargeFor(c, charge), (e: unknown) => e instanceof PayRequestError && e.code === "rpc-unavailable" && !e.message.includes("SECRET"));
});

test("the response message says what is being paid", () => {
  assert.equal(payMessage(parsePayParams(q(good))), "Paying 12.5 USDT to Niara Wallet");
  assert.equal(payMessage(parsePayParams(q({ ...good, message: "Lunch" }))), "Paying 12.5 USDT to Niara Wallet: Lunch");
});
