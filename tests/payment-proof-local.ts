// The shared paid rule (app/src/lib/payment-proof.ts) against real transactions on a LOCAL
// solana-test-validator only (app/e2e/local-validator.sh). A transaction that merely lists a
// charge's reference must never count as paid; an exact transfer must.
//   node tests/payment-proof-local.ts [rpc]
// Keys: the throwaway local mint authority in ~/niara-logs/e2e-local/ and fresh in-memory keys.
import { readFileSync } from "node:fs";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { verifyPayment, type ExpectedPayment, type PaymentVerdict } from "../app/src/lib/payment-proof.ts";
import { associatedTokenAddress, createAtaIdempotentIx, mintToIx, transferCheckedIx } from "../app/src/lib/spl.ts";

const RPC = process.argv[2] ?? "http://127.0.0.1:8899";
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(RPC)) throw new Error("local validator only");
const c = new Connection(RPC, "confirmed");
const MINT = new PublicKey("8iWQ7VxYrkUv471vEoZ664eLwDzWinPiCJpRvcTUA24y");
const T22 = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const authority = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${process.env.HOME}/niara-logs/e2e-local/local-mint-authority.json`, "utf8"))));

async function send(ixs: TransactionInstruction[], signers: Keypair[]): Promise<string> {
  const { blockhash } = await c.getLatestBlockhash();
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: signers[0]!.publicKey, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message());
  tx.sign(signers);
  const sig = await c.sendRawTransaction(tx.serialize());
  await c.confirmTransaction(sig, "confirmed");
  return sig;
}
const withRef = (ix: TransactionInstruction, reference: PublicKey) => (ix.keys.push({ pubkey: reference, isSigner: false, isWritable: false }), ix);

const attacker = Keypair.generate();
const payer = Keypair.generate();
const recipient = Keypair.generate().publicKey; // the charging wallet
const bystander = Keypair.generate().publicKey;
for (const k of [attacker.publicKey, payer.publicKey, authority.publicKey]) await c.confirmTransaction(await c.requestAirdrop(k, 2 * LAMPORTS_PER_SOL), "confirmed");
const ata = (o: PublicKey) => associatedTokenAddress(o, MINT, T22);
await send(
  [
    ...[recipient, bystander, attacker.publicKey, payer.publicKey].map((owner) => createAtaIdempotentIx({ payer: authority.publicKey, owner, mint: MINT, tokenProgram: T22 })),
    mintToIx({ mint: MINT, destination: ata(payer.publicKey), authority: authority.publicKey, amount: 100_000_000n, tokenProgram: T22 }),
    mintToIx({ mint: MINT, destination: ata(attacker.publicKey), authority: authority.publicKey, amount: 100_000_000n, tokenProgram: T22 }),
  ],
  [authority],
);
const pay = (from: Keypair, to: PublicKey, amount: bigint, reference: PublicKey) =>
  send([withRef(transferCheckedIx({ source: ata(from.publicKey), mint: MINT, destination: ata(to), owner: from.publicKey, amount, decimals: 6, tokenProgram: T22 }), reference)], [from]);

const rows: [string, boolean, string][] = [];
const check = (name: string, v: PaymentVerdict, expected: PaymentVerdict["state"], extra = true) => {
  const ok = v.state === expected && extra;
  rows.push([name, ok, v.state === "paid" ? `paid (${v.payments.length} payment(s), ${v.invalid.length} invalid)` : v.state === "invalid" ? `reference used, payment not valid (${v.invalid.length})` : "unpaid"]);
};

// A 5 USDT charge to `recipient`.
const ref = Keypair.generate().publicKey;
const charge: ExpectedPayment = { reference: ref, recipient, asset: { kind: "token", mint: MINT, tokenProgram: T22 }, amount: 5_000_000n };
check("1 nothing sent yet", await verifyPayment(c, charge), "unpaid");
// 2. The attack: a cheap transaction that only lists the reference (1 lamport to itself).
await send([withRef(SystemProgram.transfer({ fromPubkey: attacker.publicKey, toPubkey: attacker.publicKey, lamports: 1 }), ref)], [attacker]);
check("2 a transaction that only includes the reference", await verifyPayment(c, charge), "invalid");
await pay(attacker, recipient, 4_999_999n, ref);
check("3 one base unit short, to the right account", await verifyPayment(c, charge), "invalid");
await pay(attacker, bystander, 5_000_000n, ref);
check("4 the exact amount to another wallet's account", await verifyPayment(c, charge), "invalid");
const good = await pay(payer, recipient, 5_000_000n, ref);
const v5 = await verifyPayment(c, charge);
check("5 the exact amount to the recipient's token account (transferChecked)", v5, "paid", v5.state === "paid" && v5.signature === good && v5.payments[0]!.from?.equals(payer.publicKey) === true && v5.invalid.length === 3);
await pay(payer, recipient, 5_000_000n, ref);
const v6 = await verifyPayment(c, charge);
check("6 paid twice: both valid payments are reported", v6, "paid", v6.state === "paid" && v6.payments.length === 2);

// SOL charge.
const solRef = Keypair.generate().publicKey;
const solCharge: ExpectedPayment = { reference: solRef, recipient, asset: { kind: "sol" }, amount: 10_000_000n };
await send([withRef(SystemProgram.transfer({ fromPubkey: attacker.publicKey, toPubkey: recipient, lamports: 9_999_999 }), solRef)], [attacker]);
check("7 SOL: one lamport short", await verifyPayment(c, solCharge), "invalid");
await send([withRef(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: recipient, lamports: 10_000_000 }), solRef)], [payer]);
check("8 SOL: the exact amount to the recipient", await verifyPayment(c, solCharge), "paid");

console.log("| check | result | verdict |\n|---|---|---|");
for (const [n, ok, v] of rows) console.log(`| ${n} | ${ok ? "PASS" : "FAIL"} | ${v} |`);
if (rows.some((r) => !r[1])) process.exit(1);
