// Prepares a local solana-test-validator for the end-to-end tests: SOL for the
// relayer and the faucet, and test USDT in the faucet (minted with a local
// copy of the mock USDT mint whose authority is a throwaway test key).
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

const RPC = process.env.E2E_RPC_URL ?? "http://127.0.0.1:8899";
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(RPC)) throw new Error("setup-local only runs against a local validator");

const USDT_MINT = new PublicKey("8iWQ7VxYrkUv471vEoZ664eLwDzWinPiCJpRvcTUA24y");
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

const faucetAta = PublicKey.findProgramAddressSync([faucet.publicKey.toBytes(), TOKEN_2022.toBytes(), USDT_MINT.toBytes()], ATA_PROGRAM)[0];
const create = new TransactionInstruction({
  programId: ATA_PROGRAM,
  keys: [
    { pubkey: authority.publicKey, isSigner: true, isWritable: true },
    { pubkey: faucetAta, isSigner: false, isWritable: true },
    { pubkey: faucet.publicKey, isSigner: false, isWritable: false },
    { pubkey: USDT_MINT, isSigner: false, isWritable: false },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    { pubkey: TOKEN_2022, isSigner: false, isWritable: false },
  ],
  data: Buffer.from([1]),
});
const data = Buffer.alloc(9);
data[0] = 7; // MintTo
data.writeBigUInt64LE(10_000_000_000n, 1); // 10,000 USDT
const mint = new TransactionInstruction({
  programId: TOKEN_2022,
  keys: [
    { pubkey: USDT_MINT, isSigner: false, isWritable: true },
    { pubkey: faucetAta, isSigner: false, isWritable: true },
    { pubkey: authority.publicKey, isSigner: true, isWritable: false },
  ],
  data,
});
await sendAndConfirmTransaction(connection, new Transaction().add(create, mint), [authority]);
const bal = await connection.getTokenAccountBalance(faucetAta);
console.log(`relayer ${relayer.publicKey.toBase58()} funded; faucet ${faucet.publicKey.toBase58()} holds ${bal.value.uiAmountString} test USDT`);
