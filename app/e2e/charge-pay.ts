// Test helper: an ordinary wallet (a plain keypair, as Phantom would be) and an on-chain charge.
// Prints one JSON line. Run with node.
//   node charge-pay.ts fund <payer.json> <mint-authority.json> <whole USDT> [rpc]
//        airdrops 1 SOL and mints test USDT to the payer (local validator only)
//   node charge-pay.ts request <payer.json> <solana: charge link> [rpc]
//        what a Solana Pay wallet does: POST { account } to the link's /api/pay, sign, send
//        -> {"ok":true,"sig":...} | {"ok":false,"status":409,"error":"..."}
//   node charge-pay.ts onchain - <solana: charge link> [rpc]
//        reads the open charge account of the link's recipient and reference (no key needed)
//        -> {"open":true,"wallet":...,"reference":...,"amount":"<base units>","mint":...} | {"open":false}
//   node charge-pay.ts direct <payer.json> <solana: charge link> [rpc]
//        a hand-built pay_charge for the same charge, sent without the app
//        -> {"ok":true,"sig":...} | {"ok":false,"logs":[...]} (the program's refusal)
import { readFileSync } from "node:fs";
import { Connection, Keypair, PublicKey, Transaction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { chargePda, decodeChargeAccount, payChargeIx } from "../../client/src/program.ts";

const [mode, payerPath, arg, third, fourth] = process.argv.slice(2);
if (!mode || !payerPath || !arg) throw new Error("usage: charge-pay.ts fund|request|direct <payer.json> ...");
const rpc = (mode === "fund" ? fourth : third) ?? "http://127.0.0.1:8899";
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(rpc)) throw new Error("local validator only");

const USDT_MINT = new PublicKey("8iWQ7VxYrkUv471vEoZ664eLwDzWinPiCJpRvcTUA24y");
const TOKEN_2022 = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const ata = (owner: PublicKey) => PublicKey.findProgramAddressSync([owner.toBytes(), TOKEN_2022.toBytes(), USDT_MINT.toBytes()], ATA_PROGRAM)[0];
const load = (p: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(p, "utf8")) as number[]));

if (mode === "onchain") {
  const api = new URL(decodeURIComponent(arg.slice("solana:".length)));
  const info = await new Connection(rpc, "confirmed").getAccountInfo(chargePda(new PublicKey(api.searchParams.get("recipient")!), new PublicKey(api.searchParams.get("reference")!)));
  if (!info) {
    console.log(JSON.stringify({ open: false }));
  } else {
    const c = decodeChargeAccount(info.data);
    console.log(JSON.stringify({ open: true, wallet: c.wallet.toBase58(), reference: c.reference.toBase58(), amount: c.amount.toString(), mint: c.mint.toBase58() }));
  }
  process.exit(0);
}

const payer = load(payerPath);
const connection = new Connection(rpc, "confirmed");

if (mode === "fund") {
  const authority = load(arg);
  const amount = BigInt(Math.round(Number(third) * 1_000_000));
  await connection.confirmTransaction(await connection.requestAirdrop(payer.publicKey, 1_000_000_000), "confirmed");
  await connection.confirmTransaction(await connection.requestAirdrop(authority.publicKey, 100_000_000), "confirmed");
  const { createAtaIdempotentIx, mintToIx } = await import("../src/lib/spl.ts");
  const tx = new Transaction().add(
    createAtaIdempotentIx({ payer: authority.publicKey, owner: payer.publicKey, mint: USDT_MINT, tokenProgram: TOKEN_2022 }),
    mintToIx({ mint: USDT_MINT, destination: ata(payer.publicKey), authority: authority.publicKey, amount, tokenProgram: TOKEN_2022 }),
  );
  const sig = await connection.sendTransaction(tx, [authority]);
  await connection.confirmTransaction(sig, "confirmed");
  console.log(JSON.stringify({ ok: true, sig }));
  process.exit(0);
}

const api = new URL(decodeURIComponent(arg.slice("solana:".length)));
if (mode === "request") {
  const res = await fetch(api, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ account: payer.publicKey.toBase58() }) });
  const body = (await res.json()) as { transaction?: string; error?: string; message?: string };
  if (!res.ok || !body.transaction) {
    console.log(JSON.stringify({ ok: false, status: res.status, error: body.error, message: body.message }));
    process.exit(0);
  }
  const tx = Transaction.from(Buffer.from(body.transaction, "base64"));
  tx.partialSign(payer);
  const sig = await connection.sendRawTransaction(tx.serialize());
  await connection.confirmTransaction(sig, "confirmed");
  console.log(JSON.stringify({ ok: true, sig }));
  process.exit(0);
}

if (mode === "direct") {
  const wallet = new PublicKey(api.searchParams.get("recipient")!);
  const reference = new PublicKey(api.searchParams.get("reference")!);
  const amount = BigInt(Math.round(Number(api.searchParams.get("amount")) * 1_000_000));
  // The rent payer is read from the charge while it is open; once it is closed any key will do,
  // since the program refuses the closed charge first.
  const info = await connection.getAccountInfo(chargePda(wallet, reference));
  const rentPayer = info ? decodeChargeAccount(info.data).rentPayer : payer.publicKey;
  const ix = await payChargeIx({ payer: payer.publicKey, wallet, reference, rentPayer, mint: USDT_MINT, source: ata(payer.publicKey), destination: ata(wallet), tokenProgram: TOKEN_2022, amount });
  const { blockhash } = await connection.getLatestBlockhash();
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: blockhash, instructions: [ix] }).compileToV0Message());
  tx.sign([payer]);
  const sim = await connection.simulateTransaction(tx);
  if (sim.value.err) {
    console.log(JSON.stringify({ ok: false, logs: sim.value.logs ?? [] }));
    process.exit(0);
  }
  const sig = await connection.sendRawTransaction(tx.serialize());
  await connection.confirmTransaction(sig, "confirmed");
  console.log(JSON.stringify({ ok: true, sig }));
  process.exit(0);
}
throw new Error(`unknown mode ${mode}`);
