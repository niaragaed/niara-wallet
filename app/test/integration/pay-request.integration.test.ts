// /api/pay's transaction builder against a local validator that runs the real
// niara_wallet program and a copy of the Token-2022 test USDT mint (with a
// local mint authority). Run through `npm run test:integration`.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Connection, Keypair, PublicKey, Transaction, sendAndConfirmTransaction, type TransactionInstruction } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, USDT_MINT } from "../../src/lib/config.ts";
import { createWalletIx, walletPda } from "../../src/lib/niara.ts";
import { PayRequestError, encodeTransactionRequest, parsePayParams, transactionRequestLink, type PayParams } from "../../src/lib/pay-request.ts";
import { buildPayTransaction } from "../../src/lib/server/pay-transaction.ts";
import { associatedTokenAddress, createAtaIdempotentIx, decodeTokenAccount, mintToIx } from "../../src/lib/spl.ts";

const RPC = process.env.NIARA_TEST_RPC ?? "http://127.0.0.1:8899";
const authorityPath = process.env.NIARA_TEST_MINT_AUTHORITY;
if (!authorityPath) throw new Error("set NIARA_TEST_MINT_AUTHORITY (run through `npm run test:integration`)");
const authority = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(authorityPath, "utf8")) as number[]));

const c = new Connection(RPC, "confirmed");
const funder = Keypair.generate();
const buyer = Keypair.generate();
let wallet: PublicKey;

const refused = (code: string) => (e: unknown) => e instanceof PayRequestError && e.code === code;
const USDT = (n: number) => BigInt(Math.round(n * 1_000_000));
const ata = (owner: PublicKey) => associatedTokenAddress(owner, USDT_MINT, TOKEN_2022_PROGRAM_ID);
async function balance(owner: PublicKey): Promise<bigint> {
  const info = await c.getAccountInfo(ata(owner));
  return info ? decodeTokenAccount(info.data).amount : 0n;
}
async function send(ixs: TransactionInstruction[], signers: Keypair[]) {
  return sendAndConfirmTransaction(c, new Transaction().add(...ixs), signers, { commitment: "confirmed" });
}
async function airdrop(to: PublicKey, sol: number) {
  await c.confirmTransaction(await c.requestAirdrop(to, sol * 1e9), "confirmed");
}

/** What a wallet app does: GET the link, POST { account }, decode the transaction. */
function params(recipient: PublicKey, amount: string, reference = Keypair.generate().publicKey): PayParams {
  const url = encodeTransactionRequest("https://wallet.niaraglobal.com", { recipient, amount: USDT(Number(amount)), reference, label: "it" });
  return parsePayParams(transactionRequestLink(url)!.searchParams);
}

before(async () => {
  await airdrop(funder.publicKey, 5);
  await airdrop(buyer.publicKey, 1);
  await airdrop(authority.publicKey, 1);
  // A Niara wallet (create_wallet only checks the key prefix), without a token account yet.
  const passkey = Uint8Array.from([2, ...Keypair.generate().publicKey.toBytes()]);
  wallet = await walletPda(passkey);
  await send([await createWalletIx({ payer: funder.publicKey, passkey: { pubkey: passkey, credentialIdHash: new Uint8Array(32) } })], [funder]);
  // 50 test USDT for the buyer.
  await send(
    [
      createAtaIdempotentIx({ payer: authority.publicKey, owner: buyer.publicKey, mint: USDT_MINT, tokenProgram: TOKEN_2022_PROGRAM_ID }),
      mintToIx({ mint: USDT_MINT, destination: ata(buyer.publicKey), authority: authority.publicKey, amount: USDT(50), tokenProgram: TOKEN_2022_PROGRAM_ID }),
    ],
    [authority],
  );
});

test("the built Token-2022 transaction simulates, then pays the wallet exactly, with the reference on it", async () => {
  const reference = Keypair.generate().publicKey;
  const built = await buildPayTransaction(c, params(wallet, "12.5", reference), buyer.publicKey);
  const tx = Transaction.from(Buffer.from(built.transaction, "base64"));
  assert.ok(tx.feePayer!.equals(buyer.publicKey), "the payer pays the fee");
  assert.equal(tx.signatures.length, 1, "only the payer signs");
  assert.equal(tx.instructions.length, 2);
  const transfer = tx.instructions[1]!;
  assert.ok(transfer.programId.equals(TOKEN_2022_PROGRAM_ID));
  const ref = transfer.keys.find((k) => k.pubkey.equals(reference))!;
  assert.ok(ref && !ref.isSigner && !ref.isWritable, "reference is read-only, non-signer");

  tx.partialSign(buyer);
  const sim = await c.simulateTransaction(tx);
  assert.equal(sim.value.err, null, JSON.stringify(sim.value.logs));

  const sig = await c.sendRawTransaction(tx.serialize());
  // A deserialized transaction has no lastValidBlockHeight: confirm by signature.
  const latest = await c.getLatestBlockhash("confirmed");
  await c.confirmTransaction({ signature: sig, blockhash: tx.recentBlockhash!, lastValidBlockHeight: latest.lastValidBlockHeight }, "confirmed");
  assert.equal(await balance(wallet), USDT(12.5)); // its token account was created in the same transaction
  assert.equal(await balance(buyer.publicKey), USDT(37.5));
  const found = await c.getSignaturesForAddress(reference, {}, "confirmed");
  assert.deepEqual(found.map((s) => s.signature), [sig]);

  // The same charge asked again after it was paid: refused, nothing built (what /api/pay answers with 409).
  await assert.rejects(buildPayTransaction(c, params(wallet, "12.5", reference), buyer.publicKey), refused("already-paid"));

  // Second payment: the token account exists, CreateIdempotent is a no-op.
  const again = Transaction.from(Buffer.from((await buildPayTransaction(c, params(wallet, "2"), buyer.publicKey)).transaction, "base64"));
  again.partialSign(buyer);
  assert.equal((await c.simulateTransaction(again)).value.err, null);
});

test("a recipient that is not a niara_wallet PDA is refused", async () => {
  await assert.rejects(buildPayTransaction(c, params(funder.publicKey, "1"), buyer.publicKey), refused("not-a-wallet"));
  const offCurve = PublicKey.findProgramAddressSync([Buffer.from("not-a-wallet")], new PublicKey("62hYjowYhyhzWNTxMeoNi4fzABn6LaS3qvGeCfitXYSA"))[0];
  await assert.rejects(buildPayTransaction(c, params(offCurve, "1"), buyer.publicKey), refused("not-a-wallet"));
});

test("a wrong mint and an absurd amount are refused before anything is built", () => {
  const q = transactionRequestLink(encodeTransactionRequest("https://wallet.niaraglobal.com", { recipient: wallet, amount: USDT(1), reference: Keypair.generate().publicKey }))!.searchParams;
  const wrongMint = new URLSearchParams(q);
  wrongMint.set("spl-token", Keypair.generate().publicKey.toBase58());
  assert.throws(() => parsePayParams(wrongMint), refused("bad-mint"));
  for (const amount of ["10000.000001", "123456789012", "0"]) {
    const absurd = new URLSearchParams(q);
    absurd.set("amount", amount);
    assert.throws(() => parsePayParams(absurd), refused("bad-amount"));
  }
});

test("a payer without enough test USDT gets a clear refusal", async () => {
  await assert.rejects(buildPayTransaction(c, params(wallet, "100"), buyer.publicKey), refused("insufficient-usdt"));
  await assert.rejects(buildPayTransaction(c, params(wallet, "1"), Keypair.generate().publicKey), refused("no-usdt"));
});
