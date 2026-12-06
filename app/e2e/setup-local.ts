// Prepares a local solana-test-validator for the end-to-end tests: SOL for the
// relayer and the faucet, and every devnet charge currency in the faucet
// (minted with local copies of the devnet mints whose authority is a
// throwaway test key; see local-validator.sh).
// Local validator only: refuses any other RPC.
//
//   node setup-local.ts <relayer.json> <faucet.json> <local-mint-authority.json>
import { readFileSync } from "node:fs";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { chargeCurrencies } from "../src/lib/currencies.ts";

const RPC = process.env.E2E_RPC_URL ?? "http://127.0.0.1:8899";
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(RPC)) throw new Error("setup-local only runs against a local validator");

const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN_2022 = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

const load = (p: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(p, "utf8")) as number[]));
const [relayerPath, faucetPath, authorityPath] = process.argv.slice(2);
if (!relayerPath || !faucetPath || !authorityPath) throw new Error("usage: setup-local.ts <relayer.json> <faucet.json> <mint-authority.json>");
const relayer = load(relayerPath);
const faucet = load(faucetPath);
const authority = load(authorityPath);

const connection = new Connection(RPC, "confirmed");

async function airdrop(to: PublicKey, sol: number) {
  const sig = await connection.requestAirdrop(to, sol * LAMPORTS_PER_SOL);
  await connection.confirmTransaction(sig, "confirmed");
}

await airdrop(relayer.publicKey, 20);
await airdrop(faucet.publicKey, 5);
await airdrop(authority.publicKey, 1);

// Every devnet charge currency (lib/currencies.ts): the faucet gets 10,000 of each. The token
// program is the mint account's owner (Token-2022 for the mock USDT, SPL Token for the others).
const held: string[] = [];
for (const c of chargeCurrencies("devnet")) {
  const info = await connection.getAccountInfo(c.mint);
  if (!info || !(info.owner.equals(TOKEN) || info.owner.equals(TOKEN_2022))) throw new Error(`${c.code}: mint ${c.mint.toBase58()} is not on the local validator`);
  const tokenProgram = info.owner;
  const decimals = info.data[44]!;
  const faucetAta = PublicKey.findProgramAddressSync([faucet.publicKey.toBytes(), tokenProgram.toBytes(), c.mint.toBytes()], ATA_PROGRAM)[0];
  const create = new TransactionInstruction({
    programId: ATA_PROGRAM,
    keys: [
      { pubkey: authority.publicKey, isSigner: true, isWritable: true },
      { pubkey: faucetAta, isSigner: false, isWritable: true },
      { pubkey: faucet.publicKey, isSigner: false, isWritable: false },
      { pubkey: c.mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: tokenProgram, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  });
  const data = Buffer.alloc(9);
  data[0] = 7; // MintTo
  data.writeBigUInt64LE(10_000n * 10n ** BigInt(decimals), 1); // 10,000 tokens
  const mint = new TransactionInstruction({
    programId: tokenProgram,
    keys: [
      { pubkey: c.mint, isSigner: false, isWritable: true },
      { pubkey: faucetAta, isSigner: false, isWritable: true },
      { pubkey: authority.publicKey, isSigner: true, isWritable: false },
    ],
    data,
  });
  await sendAndConfirmTransaction(connection, new Transaction().add(create, mint), [authority]);
  const bal = await connection.getTokenAccountBalance(faucetAta);
  held.push(`${bal.value.uiAmountString} ${c.code} (${tokenProgram.equals(TOKEN) ? "SPL Token" : "Token-2022"})`);
}
console.log(`relayer ${relayer.publicKey.toBase58()} funded; faucet ${faucet.publicKey.toBase58()} holds ${held.join(", ")}`);
