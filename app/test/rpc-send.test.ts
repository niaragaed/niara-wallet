// The send path of /api/rpc: every check of send-policy.ts, the on-chain check, and the send limits.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { ComputeBudgetProgram, Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { MAX_COMPUTE_UNIT_LIMIT, MAX_COMPUTE_UNIT_PRICE, MAX_SEND_TX_BYTES, checkChargeOnChain, inspectPaySend } from "../src/lib/rpc/send-policy.ts";
import { checkRpcBody } from "../src/lib/rpc/allowlist.ts";
import { SEND_PER_IP, SEND_PER_PAYER, admitSend, checkSendOnChain, countPayerSend, limitSendIp } from "../src/lib/server/rpc-send.ts";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "../src/lib/config.ts";
import { chargeCurrencies, defaultCurrency } from "../src/lib/currencies.ts";
import { DISC } from "../src/lib/accounts.ts";
import { chargePda } from "../src/lib/niara.ts";
import { STORE_MISSING_MESSAGE } from "../src/lib/server/rate-limit.ts";
import { payTx } from "./helpers/pay-tx.ts";

delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.KV_REST_API_URL;

const USDT_MINT = defaultCurrency().mint;
const recipient = Keypair.generate().publicKey;
const reference = Keypair.generate().publicKey;

/** A signed charge payment; `edit` may change its instructions before signing. */
async function signed(edit?: (tx: Transaction) => void, payer = Keypair.generate()) {
  const tx = await payTx({ payer: payer.publicKey, recipient, reference, amount: 5_000_000n });
  edit?.(tx);
  tx.sign(payer);
  return { tx, payer, b64: tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64") };
}
const why = (b64: string) => {
  const r = inspectPaySend(b64);
  assert.equal(r.ok, false);
  return (r as { why: string }).why;
};
const limit = (units: number) => ComputeBudgetProgram.setComputeUnitLimit({ units });
const price = (microLamports: bigint) => ComputeBudgetProgram.setComputeUnitPrice({ microLamports });

test("a charge payment passes and names what it pays", async () => {
  const s = await signed();
  const r = inspectPaySend(s.b64);
  assert.equal(r.ok, true);
  const send = (r as Extract<typeof r, { ok: true }>).send;
  assert.equal(send.payer.toBase58(), s.payer.publicKey.toBase58());
  assert.equal(send.wallet.toBase58(), recipient.toBase58());
  assert.equal(send.amount, 5_000_000n);
  assert.equal(send.charge.toBase58(), chargePda(recipient, reference).toBase58());
});

test("ComputeBudget: a unit limit and a price are accepted within the caps, and only once each, first", async () => {
  const withBudget = async (...ixs: ReturnType<typeof limit>[]) => (await signed((tx) => tx.instructions.unshift(...ixs))).b64;
  assert.equal(inspectPaySend(await withBudget(limit(200_000), price(100_000n))).ok, true);
  assert.equal(inspectPaySend(await withBudget(price(MAX_COMPUTE_UNIT_PRICE))).ok, true);
  assert.equal(inspectPaySend(await withBudget(limit(MAX_COMPUTE_UNIT_LIMIT))).ok, true);
  assert.match(why(await withBudget(limit(MAX_COMPUTE_UNIT_LIMIT + 1))), /compute unit limit is capped/);
  assert.match(why(await withBudget(price(MAX_COMPUTE_UNIT_PRICE + 1n))), /priority fee is capped/);
  assert.match(why(await withBudget(limit(1), limit(2))), /once each/);
  assert.match(why(await withBudget(ComputeBudgetProgram.requestHeapFrame({ bytes: 32 * 1024 }))), /once each/);
  // Not after the payment, and not between its two instructions.
  assert.match(why((await signed((tx) => tx.add(limit(1)))).b64), /only a charge payment/);
  assert.match(why((await signed((tx) => tx.instructions.splice(1, 0, limit(1)))).b64), /only a charge payment/);
});

test("refuses: size, trailing bytes, non-canonical base64, extra signers, unsigned", async () => {
  const s = await signed();
  assert.match(why(Buffer.alloc(MAX_SEND_TX_BYTES + 1).toString("base64")), /at most 1232 bytes/);
  assert.match(why(Buffer.concat([s.tx.serialize(), Buffer.from([0])]).toString("base64")), /not part of it/);
  assert.match(why(s.b64.replace(/=+$/, "")), /canonical base64/);
  const two = await signed((tx) => (tx.instructions[1]!.keys[2]!.isSigner = true));
  assert.match(why(two.b64), /only the payer signs|not signed/);
  const unsigned = await payTx({ payer: s.payer.publicKey, recipient, reference, amount: 1n });
  assert.match(why(unsigned.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64")), /not signed/);
});

test("refuses a payment whose accounts are not this charge's (mint, token accounts, PDA, programs)", async () => {
  const other = Keypair.generate().publicKey;
  const cases: [string, (tx: Transaction) => void][] = [
    ["mint of pay_charge", (tx) => (tx.instructions[1]!.keys[3]!.pubkey = other)],
    ["mint of the create", (tx) => (tx.instructions[0]!.keys[3]!.pubkey = other)],
    ["charge PDA", (tx) => (tx.instructions[1]!.keys[1]!.pubkey = other)],
    ["destination", (tx) => (tx.instructions[1]!.keys[5]!.pubkey = other)],
    ["source", (tx) => (tx.instructions[1]!.keys[4]!.pubkey = other)],
    ["created account", (tx) => (tx.instructions[0]!.keys[1]!.pubkey = other)],
    ["token program", (tx) => (tx.instructions[1]!.keys[7]!.pubkey = other)],
    ["event authority", (tx) => (tx.instructions[1]!.keys[8]!.pubkey = other)],
    ["program account", (tx) => (tx.instructions[1]!.keys[9]!.pubkey = other)],
    ["payer of the create", (tx) => (tx.instructions[0]!.keys[0]!.pubkey = other)],
    ["recipient (charge PDA no longer matches)", (tx) => (tx.instructions[0]!.keys[2]!.pubkey = other)],
  ];
  for (const [name, edit] of cases) assert.match(why((await signed(edit)).b64), /accounts are not those|not a token program|only a charge payment|only the payer signs|not one of the accepted charge currencies/, name);
  // Token-2022 is a token program too, but its ATAs differ: a mix is refused.
  assert.match(why((await signed((tx) => (tx.instructions[0]!.keys[5]!.pubkey = TOKEN_2022_PROGRAM_ID))).b64), /accounts are not those/);
  assert.notEqual(USDT_MINT.toBase58(), other.toBase58());
});

test("checkRpcBody hands the validated payment to the route; reads carry none", async () => {
  const s = await signed();
  const send = checkRpcBody(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sendTransaction", params: [s.b64, { encoding: "base64" }] }));
  assert.equal(send.ok && send.send?.payer.toBase58(), s.payer.publicKey.toBase58());
  const read = checkRpcBody(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getBlockHeight", params: [] }));
  assert.equal(read.ok && read.send, undefined);
});

// ---- the chain check

const chargeData = (o: { amount: bigint; mint?: PublicKey; rentPayer: PublicKey }) =>
  Buffer.concat([
    DISC.charge, Buffer.from([1]), recipient.toBuffer(), (o.mint ?? USDT_MINT).toBuffer(),
    Buffer.from(new BigUint64Array([o.amount]).buffer), reference.toBuffer(), Buffer.alloc(32),
    Buffer.alloc(8), Buffer.from([2]), Keypair.generate().publicKey.toBuffer(), o.rentPayer.toBuffer(), Buffer.from([254]),
  ]);
/** A mint account (82 bytes, decimals at 44) owned by `owner`. */
const mintData = (decimals = 6) => {
  const d = Buffer.alloc(82);
  d[44] = decimals;
  return d;
};
/** The charge account `data` at any key except a mint, which is owned by `mintOwner` (null: no mint account). */
async function chainFor(data: Buffer | null, mintOwner: PublicKey | null = TOKEN_PROGRAM_ID, mints: PublicKey[] = [USDT_MINT]) {
  const { PROGRAM_ID } = await import("../src/lib/niara.ts");
  return {
    async getAccountInfo(key: PublicKey) {
      if (mints.some((m) => m.equals(key))) return mintOwner ? { owner: mintOwner, data: mintData(), lamports: 1, executable: false } : null;
      return data ? { owner: PROGRAM_ID, data, lamports: 1, executable: false } : null;
    },
  };
}
const sendOf = async () => {
  const s = await signed();
  const r = inspectPaySend(s.b64) as Extract<ReturnType<typeof inspectPaySend>, { ok: true }>;
  return r.send;
};

test("the charge must exist and be open on chain, with the transaction's mint, amount and rent payer", async () => {
  const send = await sendOf();
  const good = chargeData({ amount: 5_000_000n, rentPayer: send.rentPayer });
  assert.deepEqual(await checkChargeOnChain(await chainFor(good), send), { ok: true });
  const closed = await checkChargeOnChain(await chainFor(null), send);
  assert.equal(closed.ok === false && closed.status, 409);
  const amount = await checkChargeOnChain(await chainFor(chargeData({ amount: 4_000_000n, rentPayer: send.rentPayer })), send);
  assert.equal(amount.ok === false && amount.status, 400);
  const mint = await checkChargeOnChain(await chainFor(chargeData({ amount: 5_000_000n, mint: Keypair.generate().publicKey, rentPayer: send.rentPayer })), send);
  assert.equal(mint.ok === false && mint.status, 400);
  const rent = await checkChargeOnChain(await chainFor(chargeData({ amount: 5_000_000n, rentPayer: Keypair.generate().publicKey })), send);
  assert.equal(rent.ok === false && rent.status, 400);
});

test("every allowlisted mint is accepted, on either token program, when the program is the mint's owner", async () => {
  const currencies = chargeCurrencies();
  assert.deepEqual(currencies.map((c) => c.code), ["USDT", "USDC", "EURC", "BRS"]);
  for (const c of currencies) {
    for (const [program, other] of [[TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID], [TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID]] as const) {
      const payer = Keypair.generate();
      const tx = await payTx({ payer: payer.publicKey, recipient, reference, amount: 5_000_000n, mint: c.mint, tokenProgram: program });
      tx.sign(payer);
      const r = inspectPaySend(tx.serialize().toString("base64"));
      assert.equal(r.ok, true, `${c.code} on ${program.toBase58()}`);
      const send = (r as Extract<typeof r, { ok: true }>).send;
      assert.ok(send.mint.equals(c.mint) && send.tokenProgram.equals(program));
      const charge = chargeData({ amount: 5_000_000n, mint: c.mint, rentPayer: send.rentPayer });
      assert.deepEqual(await checkChargeOnChain(await chainFor(charge, program, [c.mint]), send), { ok: true }, c.code);
      // The transaction names the other program than the mint's owner: refused.
      const wrong = await checkChargeOnChain(await chainFor(charge, other, [c.mint]), send);
      assert.equal(wrong.ok === false && wrong.status, 400, `${c.code}: wrong token program`);
      // The mint account is not a mint (owned by neither token program): refused.
      const notMint = await checkChargeOnChain(await chainFor(charge, Keypair.generate().publicKey, [c.mint]), send);
      assert.equal(notMint.ok === false && notMint.status, 400, `${c.code}: not a mint`);
    }
  }
});

test("any mint outside the cluster's allowlist is refused, mainnet mints included", async () => {
  const outside = [
    Keypair.generate().publicKey,
    ...chargeCurrencies("mainnet-beta").map((c) => c.mint), // data only: never chargeable on devnet
  ];
  for (const mint of outside) {
    for (const tokenProgram of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
      const payer = Keypair.generate();
      const tx = await payTx({ payer: payer.publicKey, recipient, reference, amount: 5_000_000n, mint, tokenProgram });
      tx.sign(payer);
      assert.match(why(tx.serialize().toString("base64")), /not one of the accepted charge currencies/, mint.toBase58());
    }
  }
  // An allowlisted transaction whose charge on chain is in another mint: refused by the chain check.
  const send = await sendOf();
  const other = await checkChargeOnChain(await chainFor(chargeData({ amount: 5_000_000n, mint: chargeCurrencies()[1]!.mint, rentPayer: send.rentPayer })), send);
  assert.equal(other.ok === false && other.status, 400);
});

test("an RPC failure on the chain check answers 503 and nothing is forwarded", async () => {
  const send = await sendOf();
  const log = mock.method(console, "error", () => {});
  try {
    const refused = await checkSendOnChain({ getAccountInfo: async () => { throw new Error("rpc down"); } }, send);
    assert.equal(refused?.status, 503);
    assert.equal(await checkSendOnChain(await chainFor(chargeData({ amount: 5_000_000n, rentPayer: send.rentPayer })), send), null);
  } finally {
    log.mock.restore();
  }
});

// ---- the send limits

const env = process.env as Record<string, string | undefined>;
async function withEnv(vars: Record<string, string | undefined>, fn: () => Promise<void>) {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, env[k]]));
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete env[k]; else env[k] = v;
  try { await fn(); } finally { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete env[k]; else env[k] = v; }
}
const payerSend = async (p = Keypair.generate()) => {
  const s = await signed(undefined, p);
  return (inspectPaySend(s.b64) as Extract<ReturnType<typeof inspectPaySend>, { ok: true }>).send;
};

test("10 sends per IP per 10 minutes: the 11th is refused with 429", async () => {
  assert.equal(SEND_PER_IP, 10);
  for (let i = 0; i < 10; i++) assert.equal(await limitSendIp("9.9.9.9"), null, `send ${i + 1}`);
  const refused = await limitSendIp("9.9.9.9");
  assert.equal(refused?.status, 429);
  assert.equal(refused?.headers?.["Retry-After"], "60");
  assert.equal(await limitSendIp("9.9.9.10"), null, "another IP has its own budget");
});

test("5 sends per payer per 10 minutes, from any IP: the 6th is refused with 429", async () => {
  assert.equal(SEND_PER_PAYER, 5);
  const payer = Keypair.generate();
  for (let i = 0; i < 5; i++) assert.equal(await countPayerSend(await payerSend(payer)), null, `send ${i + 1}`);
  assert.equal((await countPayerSend(await payerSend(payer)))?.status, 429);
  assert.equal(await countPayerSend(await payerSend()), null, "another payer has its own budget");
});

// ---- W7f task B: nobody can use up another payer's budget

/** The route's send path: checkRpcBody (shape and the payer's signature), then admitSend. */
async function routeSend(b64: string, ip: string, charge: "open" | "closed"): Promise<number> {
  const checked = checkRpcBody(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sendTransaction", params: [b64, { encoding: "base64" }] }));
  if (!checked.ok) return checked.status;
  if (!checked.send) return 400;
  const chain = await chainFor(charge === "open" ? chargeData({ amount: 5_000_000n, rentPayer: checked.send.rentPayer }) : null);
  const refused = await admitSend(() => chain, checked.send, ip);
  return refused ? refused.status : 200;
}
let forged = 0;
/** Every forged request from its own address, as from a botnet: the per-IP limit never stops them. */
const nextIp = () => `10.77.${Math.floor(++forged / 250)}.${forged % 250}`;

test("forged sends naming a victim payer, signed by someone else, never touch the victim's budget", async () => {
  const victim = Keypair.generate();
  const attacker = Keypair.generate();
  const open = "open";
  for (let i = 0; i < 50; i++) {
    // The victim as fee payer, signed by the attacker's key in the victim's slot: no valid signature.
    const tx = await payTx({ payer: victim.publicKey, recipient, reference, amount: 5_000_000n });
    const msg = tx.serializeMessage();
    const { ed25519 } = await import("@noble/curves/ed25519");
    tx.addSignature(victim.publicKey, Buffer.from(ed25519.sign(msg, attacker.secretKey.slice(0, 32))));
    assert.equal(await routeSend(tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64"), nextIp(), open), 400);
    // Unsigned, naming the victim.
    const unsigned = await payTx({ payer: victim.publicKey, recipient, reference, amount: 5_000_000n });
    assert.equal(await routeSend(unsigned.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64"), nextIp(), open), 400);
  }
  // The victim still has the full budget: 5 real payments pass, the 6th is refused.
  for (let i = 0; i < SEND_PER_PAYER; i++) assert.equal(await routeSend((await signed(undefined, victim)).b64, nextIp(), open), 200, `victim send ${i + 1}`);
  assert.equal(await routeSend((await signed(undefined, victim)).b64, nextIp(), open), 429);
});

test("replays of a victim's real signed payment do not use up the victim's budget", async () => {
  const victim = Keypair.generate();
  const paid = await signed(undefined, victim); // public once it landed: anyone can send these bytes again
  const closed = "closed"; // the charge it paid is closed
  for (let i = 0; i < 50; i++) assert.equal(await routeSend(paid.b64, nextIp(), closed), 409, `replay ${i + 1} of a paid charge`);
  // A payment still open (it failed, or is in flight): its repeats are forwarded but counted once.
  const open = "open";
  const inFlight = await signed(undefined, victim);
  for (let i = 0; i < 50; i++) assert.equal(await routeSend(inFlight.b64, nextIp(), open), 200, `repeat ${i + 1} of one transaction`);
  // So the victim used one send of five: four more pass, then 429.
  for (let i = 0; i < SEND_PER_PAYER - 1; i++) assert.equal(await routeSend((await signed(undefined, victim)).b64, nextIp(), open), 200, `victim send ${i + 2}`);
  assert.equal(await routeSend((await signed(undefined, victim)).b64, nextIp(), open), 429);
});

test("the per-IP limit comes before any chain read; the payer's budget after the chain check", async () => {
  let reads = 0;
  const ip = "198.18.0.77";
  const through = async () => {
    const send = await payerSend();
    const open = await chainFor(chargeData({ amount: 5_000_000n, rentPayer: send.rentPayer }));
    return admitSend(() => ({ getAccountInfo: (k: PublicKey) => (reads++, open.getAccountInfo(k)) }), send, ip);
  };
  for (let i = 0; i < SEND_PER_IP; i++) assert.equal(await through(), null);
  const before = reads;
  assert.equal((await through())?.status, 429);
  assert.equal(reads, before, "refused per IP without reading the chain");
});

test("without the shared store the send path answers 503 (production), and so does a store error", async () => {
  const send = await payerSend();
  await withEnv({ NODE_ENV: "production", NIARA_ALLOW_LOCAL_VALIDATOR: undefined, SOLANA_RPC_URL: undefined }, async () => {
    for (const refused of [await limitSendIp("7.7.7.7"), await countPayerSend(send)]) {
      assert.equal(refused?.status, 503);
      assert.equal(refused?.message, STORE_MISSING_MESSAGE);
    }
  });
  const log = mock.method(console, "error", () => {});
  const fetchMock = mock.method(globalThis, "fetch", async () => new Response("boom", { status: 500 }));
  try {
    await withEnv({ NODE_ENV: "production", UPSTASH_REDIS_REST_URL: "https://example.upstash.io", UPSTASH_REDIS_REST_TOKEN: "t" }, async () => {
      assert.equal((await limitSendIp("7.7.7.8"))?.status, 503, "a store that fails closes the path");
      assert.equal((await countPayerSend(send))?.status, 503, "a store that fails closes the path");
    });
  } finally {
    fetchMock.mock.restore();
    log.mock.restore();
  }
});

