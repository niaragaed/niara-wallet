// /api/pay's transaction builder against a local validator that runs the real
// niara_wallet program and a copy of the Token-2022 test USDT mint (with a
// local mint authority). Run through `npm run test:integration`.
// Charges are created on-chain by the owner (a software passkey through execute CreateCharge).
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Connection, Keypair, PublicKey, Transaction, sendAndConfirmTransaction, type TransactionInstruction } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID } from "../../src/lib/config.ts";
import { defaultCurrency } from "../../src/lib/currencies.ts";
import { PROGRAM_ID, chargePda, payChargeIx } from "../../src/lib/niara.ts";
import { PayRequestError, encodeTransactionRequest, parsePayQuery, transactionRequestLink, type PayQuery } from "../../src/lib/pay-request.ts";
import { buildPayTransaction } from "../../src/lib/server/pay-transaction.ts";
import { chargeState, labelHash } from "../../src/lib/charge-chain.ts";
import { associatedTokenAddress, createAtaIdempotentIx, decodeTokenAccount, mintToIx } from "../../src/lib/spl.ts";
import { createWallet, ownerExecute, type TestWallet } from "../../../mcp/test/integration/helpers.ts";

const USDT_MINT = defaultCurrency().mint;
const RPC = process.env.NIARA_TEST_RPC ?? "http://127.0.0.1:8899";
const authorityPath = process.env.NIARA_TEST_MINT_AUTHORITY;
if (!authorityPath) throw new Error("set NIARA_TEST_MINT_AUTHORITY (run through `npm run test:integration`)");
const authority = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(authorityPath, "utf8")) as number[]));

const c = new Connection(RPC, "confirmed");
const funder = Keypair.generate();
const buyer = Keypair.generate();
let owner: TestWallet;
let wallet: PublicKey;

const refused = (code: string) => (e: unknown) => e instanceof PayRequestError && e.code === code;
const USDT = (n: number) => BigInt(Math.round(n * 1_000_000));
const ata = (o: PublicKey) => associatedTokenAddress(o, USDT_MINT, TOKEN_2022_PROGRAM_ID);
async function balance(o: PublicKey): Promise<bigint> {
  const info = await c.getAccountInfo(ata(o));
  return info ? decodeTokenAccount(info.data).amount : 0n;
}
async function send(ixs: TransactionInstruction[], signers: Keypair[]) {
  return sendAndConfirmTransaction(c, new Transaction().add(...ixs), signers, { commitment: "confirmed" });
}
async function airdrop(to: PublicKey, sol: number) {
  await c.confirmTransaction(await c.requestAirdrop(to, sol * 1e9), "confirmed");
}

/** What a wallet app does: GET the link, POST { account }, decode the transaction. */
function params(recipient: PublicKey, amount: string, reference = Keypair.generate().publicKey): PayQuery {
  const url = encodeTransactionRequest("https://wallet.niaraglobal.com", { recipient, currency: defaultCurrency(), decimals: 6, amount: USDT(Number(amount)), reference, label: "it" });
  return parsePayQuery(transactionRequestLink(url)!.searchParams);
}

/** The owner opens a charge on-chain (the funder pays its rent). Returns the reference. */
async function openCharge(amount: string): Promise<PublicKey> {
  const reference = Keypair.generate().publicKey;
  await ownerExecute(c, funder, owner, { kind: "createCharge", reference, mint: USDT_MINT, amount: USDT(Number(amount)), labelHash: await labelHash("it", "") });
  return reference;
}

before(async () => {
  await airdrop(funder.publicKey, 5);
  await airdrop(buyer.publicKey, 1);
  await airdrop(authority.publicKey, 1);
  // A Niara wallet without a token account yet.
  owner = await createWallet(c, funder);
  wallet = owner.address;
  // 50 test USDT for the buyer.
  await send(
    [
      createAtaIdempotentIx({ payer: authority.publicKey, owner: buyer.publicKey, mint: USDT_MINT, tokenProgram: TOKEN_2022_PROGRAM_ID }),
      mintToIx({ mint: USDT_MINT, destination: ata(buyer.publicKey), authority: authority.publicKey, amount: USDT(50), tokenProgram: TOKEN_2022_PROGRAM_ID }),
    ],
    [authority],
  );
});

async function sendBuilt(built: { transaction: string }, signer: Keypair): Promise<string> {
  const tx = Transaction.from(Buffer.from(built.transaction, "base64"));
  tx.partialSign(signer);
  const sig = await c.sendRawTransaction(tx.serialize());
  const latest = await c.getLatestBlockhash("confirmed");
  await c.confirmTransaction({ signature: sig, blockhash: tx.recentBlockhash!, lastValidBlockHeight: latest.lastValidBlockHeight }, "confirmed");
  return sig;
}

test("the built transaction is pay_charge: it pays the wallet exactly, closes the charge, and the reference finds it", async () => {
  const reference = await openCharge("12.5");
  const built = await buildPayTransaction(c, params(wallet, "12.5", reference), buyer.publicKey);
  const tx = Transaction.from(Buffer.from(built.transaction, "base64"));
  assert.ok(tx.feePayer!.equals(buyer.publicKey), "the payer pays the fee");
  assert.equal(tx.signatures.length, 1, "only the payer signs");
  assert.equal(tx.instructions.length, 2);
  const pay = tx.instructions[1]!;
  assert.ok(pay.programId.equals(PROGRAM_ID), "pay_charge, not a plain transfer");
  const ref = pay.keys.find((k) => k.pubkey.equals(reference))!;
  assert.ok(ref && !ref.isSigner && !ref.isWritable, "reference is read-only, non-signer");

  tx.partialSign(buyer);
  const sim = await c.simulateTransaction(tx);
  assert.equal(sim.value.err, null, JSON.stringify(sim.value.logs));
  const sig = await sendBuilt(built, buyer);
  assert.equal(await balance(wallet), USDT(12.5)); // its token account was created in the same transaction
  assert.equal(await balance(buyer.publicKey), USDT(37.5));
  assert.equal(await c.getAccountInfo(chargePda(wallet, reference)), null, "the charge account is closed");
  const found = await c.getSignaturesForAddress(reference, {}, "confirmed");
  assert.equal(found[0]!.signature, sig);
  const s = await chargeState(c, wallet, reference);
  assert.ok(s.state === "paid" && s.signature === sig && s.payer.equals(buyer.publicKey));

  // Asked again after it was paid: refused, nothing built (/api/pay answers 409).
  await assert.rejects(buildPayTransaction(c, params(wallet, "12.5", reference), buyer.publicKey), refused("already-paid"));
  // A hand-built second pay_charge is refused by the program: the charge account is gone.
  const replay = await payChargeIx({ payer: buyer.publicKey, wallet, reference, rentPayer: funder.publicKey, mint: USDT_MINT, source: ata(buyer.publicKey), destination: ata(wallet), tokenProgram: TOKEN_2022_PROGRAM_ID, amount: USDT(12.5) });
  await assert.rejects(send([replay], [buyer]), /custom program error/);
  assert.equal(await balance(wallet), USDT(12.5), "paid once");
});

test("a revoked charge, an unknown reference and a link that does not match the charge get no transaction", async () => {
  const reference = await openCharge("2");
  await ownerExecute(c, funder, owner, { kind: "revokeCharge", reference }, { rentPayer: funder.publicKey });
  await assert.rejects(buildPayTransaction(c, params(wallet, "2", reference), buyer.publicKey), refused("charge-cancelled"));
  const replay = await payChargeIx({ payer: buyer.publicKey, wallet, reference, rentPayer: funder.publicKey, mint: USDT_MINT, source: ata(buyer.publicKey), destination: ata(wallet), tokenProgram: TOKEN_2022_PROGRAM_ID, amount: USDT(2) });
  await assert.rejects(send([replay], [buyer]), /custom program error/, "the program refuses to pay a revoked charge");
  assert.equal((await chargeState(c, wallet, reference)).state, "revoked");

  await assert.rejects(buildPayTransaction(c, params(wallet, "2"), buyer.publicKey), refused("not-a-charge"));
  const open = await openCharge("3");
  await assert.rejects(buildPayTransaction(c, params(wallet, "4", open), buyer.publicKey), refused("charge-mismatch"));
});

test("a recipient that is not a niara_wallet PDA is refused", async () => {
  await assert.rejects(buildPayTransaction(c, params(funder.publicKey, "1"), buyer.publicKey), refused("not-a-wallet"));
  const offCurve = PublicKey.findProgramAddressSync([Buffer.from("not-a-wallet")], new PublicKey("62hYjowYhyhzWNTxMeoNi4fzABn6LaS3qvGeCfitXYSA"))[0];
  await assert.rejects(buildPayTransaction(c, params(offCurve, "1"), buyer.publicKey), refused("not-a-wallet"));
});

test("a wrong mint and an absurd amount are refused before anything is built", () => {
  const q = transactionRequestLink(encodeTransactionRequest("https://wallet.niaraglobal.com", { recipient: wallet, currency: defaultCurrency(), decimals: 6, amount: USDT(1), reference: Keypair.generate().publicKey }))!.searchParams;
  const wrongMint = new URLSearchParams(q);
  wrongMint.set("spl-token", Keypair.generate().publicKey.toBase58());
  assert.throws(() => parsePayQuery(wrongMint), refused("bad-mint"));
  for (const amount of ["10000.000001", "123456789012", "0"]) {
    const absurd = new URLSearchParams(q);
    absurd.set("amount", amount);
    assert.throws(() => parsePayQuery(absurd), refused("bad-amount"));
  }
});

test("a payer without enough test USDT gets a clear refusal", async () => {
  await assert.rejects(buildPayTransaction(c, params(wallet, "100", await openCharge("100")), buyer.publicKey), refused("insufficient-token"));
  await assert.rejects(buildPayTransaction(c, params(wallet, "1", await openCharge("1")), Keypair.generate().publicKey), refused("no-token"));
});
