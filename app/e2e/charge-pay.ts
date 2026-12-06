// Test helper: an ordinary wallet (a plain keypair, as Phantom would be) and an on-chain charge.
// Prints one JSON line. Run with node. Any charge currency: the token program is read from the
// mint account's owner (SPL Token or Token-2022), the decimals from the mint.
//   node charge-pay.ts fund <payer.json> <mint-authority.json> <whole tokens> [rpc] [--mint <code|address>]
//        airdrops 1 SOL and mints test tokens (default USDT) to the payer (local validator only)
//   node charge-pay.ts request <payer.json> <solana: charge link> [rpc]
//        what a Solana Pay wallet does: POST { account } to the link's /api/pay, sign, send
//        -> {"ok":true,"sig":...} | {"ok":false,"status":409,"error":"..."}
//   node charge-pay.ts onchain - <solana: charge link> [rpc]
//        reads the open charge account of the link's recipient and reference (no key needed)
//        -> {"open":true,"wallet":...,"reference":...,"amount":"<base units>","mint":...} | {"open":false}
//   node charge-pay.ts direct <payer.json> <solana: charge link> [rpc]
//        a hand-built pay_charge for the same charge, sent without the app
//        -> {"ok":true,"sig":...} | {"ok":false,"logs":[...]} (the program's refusal)
//   node charge-pay.ts transfer <payer.json> <solana: charge link> [rpc]
//        a PLAIN token transfer of exactly the charge's amount, in its mint, to the recipient's token
//        account, carrying the charge's reference as a read-only key (as a Solana Pay transfer
//        request would): a deposit, which must never close the charge
//        -> {"ok":true,"sig":...}
//   node charge-pay.ts balance <owner address> <mint address> [rpc]
//        -> {"amount":"<base units>"|null,"tokenProgram":...}
import { readFileSync } from "node:fs";
import { Connection, Keypair, PublicKey, Transaction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { chargePda, decodeChargeAccount, payChargeIx } from "../../client/src/program.ts";
import { currencyOfCode } from "../src/lib/currencies.ts";

const argv = process.argv.slice(2);
const mintFlag = argv.indexOf("--mint");
const mintArg = mintFlag >= 0 ? argv.splice(mintFlag, 2)[1] : undefined;
const [mode, payerPath, arg, third, fourth] = argv;
if (!mode || !payerPath || !arg) throw new Error("usage: charge-pay.ts fund|request|onchain|direct|transfer|balance <payer.json> ...");
const rpc = (mode === "fund" ? fourth : third) ?? "http://127.0.0.1:8899";
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(rpc)) throw new Error("local validator only");

const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN_2022 = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const ata = (owner: PublicKey, mint: PublicKey, tokenProgram: PublicKey) =>
  PublicKey.findProgramAddressSync([owner.toBytes(), tokenProgram.toBytes(), mint.toBytes()], ATA_PROGRAM)[0];
const load = (p: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(p, "utf8")) as number[]));
const connection = new Connection(rpc, "confirmed");

/** The token program (the mint account's owner) and decimals of `mint`. */
async function mintMeta(mint: PublicKey) {
  const info = await connection.getAccountInfo(mint);
  if (!info || !(info.owner.equals(TOKEN) || info.owner.equals(TOKEN_2022))) throw new Error(`${mint.toBase58()} is not a mint here`);
  return { tokenProgram: info.owner, decimals: info.data[44]! };
}
/** "12.5" in base units of `decimals`, exactly. */
const units = (text: string, decimals: number) => {
  const [w = "0", f = ""] = text.split(".");
  if (f.length > decimals) throw new Error(`${text}: more than ${decimals} decimals`);
  return BigInt(w) * 10n ** BigInt(decimals) + BigInt(f.padEnd(decimals, "0") || "0");
};

if (mode === "onchain") {
  const api = new URL(decodeURIComponent(arg.slice("solana:".length)));
  const info = await connection.getAccountInfo(chargePda(new PublicKey(api.searchParams.get("recipient")!), new PublicKey(api.searchParams.get("reference")!)));
  if (!info) {
    console.log(JSON.stringify({ open: false }));
  } else {
    const c = decodeChargeAccount(info.data);
    console.log(JSON.stringify({ open: true, wallet: c.wallet.toBase58(), reference: c.reference.toBase58(), amount: c.amount.toString(), mint: c.mint.toBase58() }));
  }
  process.exit(0);
}

if (mode === "balance") {
  const owner = new PublicKey(payerPath);
  const mint = new PublicKey(arg);
  const { tokenProgram } = await mintMeta(mint);
  const bal = await connection.getTokenAccountBalance(ata(owner, mint, tokenProgram)).catch(() => null);
  console.log(JSON.stringify({ amount: bal?.value.amount ?? null, tokenProgram: tokenProgram.toBase58() }));
  process.exit(0);
}

const payer = load(payerPath);
const { createAtaIdempotentIx, mintToIx, transferCheckedIx } = await import("../src/lib/spl.ts");

if (mode === "fund") {
  const authority = load(arg);
  const mint = mintArg ? (currencyOfCode(mintArg)?.mint ?? new PublicKey(mintArg)) : currencyOfCode("USDT")!.mint;
  const { tokenProgram, decimals } = await mintMeta(mint);
  const amount = units(third!, decimals);
  await connection.confirmTransaction(await connection.requestAirdrop(payer.publicKey, 1_000_000_000), "confirmed");
  await connection.confirmTransaction(await connection.requestAirdrop(authority.publicKey, 100_000_000), "confirmed");
  const tx = new Transaction().add(
    createAtaIdempotentIx({ payer: authority.publicKey, owner: payer.publicKey, mint, tokenProgram }),
    mintToIx({ mint, destination: ata(payer.publicKey, mint, tokenProgram), authority: authority.publicKey, amount, tokenProgram }),
  );
  const sig = await connection.sendTransaction(tx, [authority]);
  await connection.confirmTransaction(sig, "confirmed");
  console.log(JSON.stringify({ ok: true, sig, mint: mint.toBase58(), tokenProgram: tokenProgram.toBase58() }));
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

const wallet = new PublicKey(api.searchParams.get("recipient")!);
const reference = new PublicKey(api.searchParams.get("reference")!);
const mint = new PublicKey(api.searchParams.get("spl-token")!);
const { tokenProgram, decimals } = await mintMeta(mint);
const amount = units(api.searchParams.get("amount")!, decimals);

if (mode === "direct") {
  // The rent payer is read from the charge while it is open; once it is closed any key will do,
  // since the program refuses the closed charge first.
  const info = await connection.getAccountInfo(chargePda(wallet, reference));
  const rentPayer = info ? decodeChargeAccount(info.data).rentPayer : payer.publicKey;
  const ix = await payChargeIx({ payer: payer.publicKey, wallet, reference, rentPayer, mint, source: ata(payer.publicKey, mint, tokenProgram), destination: ata(wallet, mint, tokenProgram), tokenProgram, amount });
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

if (mode === "transfer") {
  const transfer = transferCheckedIx({ source: ata(payer.publicKey, mint, tokenProgram), mint, destination: ata(wallet, mint, tokenProgram), owner: payer.publicKey, amount, decimals, tokenProgram });
  transfer.keys.push({ pubkey: reference, isSigner: false, isWritable: false });
  const tx = new Transaction().add(createAtaIdempotentIx({ payer: payer.publicKey, owner: wallet, mint, tokenProgram }), transfer);
  const sig = await connection.sendTransaction(tx, [payer]);
  await connection.confirmTransaction(sig, "confirmed");
  console.log(JSON.stringify({ ok: true, sig }));
  process.exit(0);
}
throw new Error(`unknown mode ${mode}`);
