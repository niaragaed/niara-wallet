// Tops up the web app's faucet wallet on devnet with one test token of the charge
// allowlist (src/lib/currencies.ts). Run locally; the source key never goes
// to Vercel. Devnet only.
//
//   node app/scripts/fund-faucet.ts <source-keypair.json> --faucet <faucet public key>
//        [--token USDT] [--amount 1000] [--sol 0.2] [--mint] [--dry-run] [--url <devnet rpc>]
//
// --token  USDT (default; the Exchange's mock USDT), USDC, EURC, EURCV or BRS (the
//          "Niara test" mints, whose mint authority is the devnet deployer).
// --amount tokens to send (default 1000; --usdt is the same option). Taken from the
//          source's own token account, or minted with --mint when the source is
//          the mint authority.
// --sol    SOL to send for the faucet's fees and token-account rent (default 0).
// --dry-run prints what would be sent, without sending.
//
// The faucet only ever receives a balance: it is never given mint authority.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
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
import { CURRENCY_ORDER, currencyOfCode } from "../src/lib/currencies.ts";

const DEVNET_URL = "https://api.devnet.solana.com";
const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const ATA_PROGRAM_ID = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const TOKEN_PROGRAMS = [
  new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"),
  new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"),
];

function usage(msg?: string): never {
  if (msg) console.error(`error: ${msg}`);
  console.error(
    "usage: node app/scripts/fund-faucet.ts <source-keypair.json> --faucet <pubkey> [--token USDT] [--amount 1000] [--sol 0.2] [--mint] [--dry-run] [--url <devnet rpc>]",
  );
  process.exit(2);
}

function parseArgs(argv: string[]) {
  let keypairPath: string | undefined;
  let faucet: PublicKey | undefined;
  let token = "USDT";
  let amount = "1000";
  let sol = "0";
  let mint = false;
  let dryRun = false;
  let url = DEVNET_URL;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const value = () => argv[++i] ?? usage(`${a} needs a value`);
    if (a === "--faucet") {
      try {
        faucet = new PublicKey(value());
      } catch {
        usage("--faucet must be a public key");
      }
    } else if (a === "--amount" || a === "--usdt") amount = value();
    else if (a === "--token") token = value().toUpperCase();
    else if (a === "--sol") sol = value();
    else if (a === "--mint") mint = true;
    else if (a === "--dry-run") dryRun = true;
    else if (a === "--url") url = value();
    else if (a === "-h" || a === "--help") usage();
    else if (a.startsWith("-")) usage(`unknown option ${a}`);
    else if (keypairPath) usage("only one keypair path");
    else keypairPath = a;
  }
  if (!keypairPath) usage("source keypair path is required");
  if (!faucet) usage("--faucet is required");
  const currency = currencyOfCode(token, "devnet");
  if (!currency) usage(`--token takes ${CURRENCY_ORDER.join(", ")}`);
  if (!/^\d+(\.\d{1,18})?$/.test(amount)) usage("--amount must be a decimal");
  if (!/^\d+(\.\d{1,9})?$/.test(sol)) usage("--sol must be a decimal with at most 9 places");
  return {
    keypairPath: keypairPath.replace(/^~(?=\/)/, homedir()),
    faucet,
    code: currency.code,
    tokenMint: new PublicKey(currency.mint.toBase58()),
    amount,
    sol,
    mint,
    dryRun,
    url,
  };
}

function units(amount: string, decimals: number): bigint {
  const [w = "0", f = ""] = amount.split(".");
  if (f.length > decimals) throw new Error(`${amount}: at most ${decimals} decimal places`);
  return BigInt(w) * 10n ** BigInt(decimals) + BigInt(f.padEnd(decimals, "0") || "0");
}

function loadKeypair(path: string): Keypair {
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(raw) || raw.length !== 64) throw new Error(`${path}: expected a 64-byte keypair JSON array`);
  return Keypair.fromSecretKey(Uint8Array.from(raw as number[]));
}

const ata = (owner: PublicKey, mint: PublicKey, tokenProgram: PublicKey) =>
  PublicKey.findProgramAddressSync([owner.toBytes(), tokenProgram.toBytes(), mint.toBytes()], ATA_PROGRAM_ID)[0];

function createAtaIdempotent(payer: PublicKey, owner: PublicKey, mint: PublicKey, tokenProgram: PublicKey) {
  return new TransactionInstruction({
    programId: ATA_PROGRAM_ID,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: ata(owner, mint, tokenProgram), isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: tokenProgram, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  });
}

function transferChecked(mint: PublicKey, source: PublicKey, dest: PublicKey, owner: PublicKey, amount: bigint, decimals: number, tokenProgram: PublicKey) {
  const data = Buffer.alloc(10);
  data[0] = 12;
  data.writeBigUInt64LE(amount, 1);
  data[9] = decimals;
  return new TransactionInstruction({
    programId: tokenProgram,
    keys: [
      { pubkey: source, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: dest, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: true, isWritable: false },
    ],
    data,
  });
}

function mintTo(mint: PublicKey, dest: PublicKey, authority: PublicKey, amount: bigint, tokenProgram: PublicKey) {
  const data = Buffer.alloc(9);
  data[0] = 7;
  data.writeBigUInt64LE(amount, 1);
  return new TransactionInstruction({
    programId: tokenProgram,
    keys: [
      { pubkey: mint, isSigner: false, isWritable: true },
      { pubkey: dest, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false },
    ],
    data,
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const source = loadKeypair(args.keypairPath);
  if (source.publicKey.equals(args.faucet)) throw new Error("source and faucet are the same key");

  const connection = new Connection(args.url, "confirmed");
  const genesis = await connection.getGenesisHash();
  if (genesis !== DEVNET_GENESIS_HASH) throw new Error(`${args.url} is not devnet (genesis ${genesis}); refusing`);

  const tokenMint = args.tokenMint;
  const mintInfo = await connection.getAccountInfo(tokenMint);
  // The token program is the mint account's owner: SPL Token or Token-2022, never assumed.
  const tokenProgram = TOKEN_PROGRAMS.find((p) => mintInfo?.owner.equals(p));
  if (!mintInfo || !tokenProgram) throw new Error(`test ${args.code} mint not found on devnet`);
  const decimals = mintInfo.data[44]!;
  if (args.mint) {
    const authority = mintInfo.data.readUInt32LE(0) === 1 ? new PublicKey(mintInfo.data.subarray(4, 36)) : null;
    if (!authority?.equals(source.publicKey)) throw new Error("--mint: the source key is not the mint authority");
  }

  const amount = units(args.amount, decimals);
  const lamports = units(args.sol, 9);
  const faucetAta = ata(args.faucet, tokenMint, tokenProgram);
  const sourceAta = ata(source.publicKey, tokenMint, tokenProgram);

  const ixs: TransactionInstruction[] = [createAtaIdempotent(source.publicKey, args.faucet, tokenMint, tokenProgram)];
  if (amount > 0n) {
    ixs.push(
      args.mint
        ? mintTo(tokenMint, faucetAta, source.publicKey, amount, tokenProgram)
        : transferChecked(tokenMint, sourceAta, faucetAta, source.publicKey, amount, decimals, tokenProgram),
    );
  }
  if (lamports > 0n) ixs.push(SystemProgram.transfer({ fromPubkey: source.publicKey, toPubkey: args.faucet, lamports }));

  console.log(`source        ${source.publicKey.toBase58()}${args.mint ? " (mint authority, minting)" : ""}`);
  console.log(`faucet        ${args.faucet.toBase58()}`);
  console.log(`faucet ${args.code.padEnd(6)} ${faucetAta.toBase58()}`);
  console.log(`send          ${args.amount} test ${args.code}${lamports > 0n ? ` + ${args.sol} SOL` : ""}`);
  const [faucetSol, faucetToken] = await Promise.all([
    connection.getBalance(args.faucet),
    connection.getTokenAccountBalance(faucetAta).catch(() => null),
  ]);
  console.log(`faucet now    ${faucetToken?.value.uiAmountString ?? "0"} ${args.code}, ${faucetSol / LAMPORTS_PER_SOL} SOL`);

  // Every send is simulated first (signatures verified); --dry-run stops after the simulation.
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const tx = new Transaction({ feePayer: source.publicKey, blockhash, lastValidBlockHeight }).add(...ixs);
  tx.sign(source);
  const sim = await connection.simulateTransaction(tx, undefined, true);
  if (sim.value.err) throw new Error(`simulation failed: ${JSON.stringify(sim.value.err)} ${(sim.value.logs ?? []).join(" | ")}`);
  console.log(`simulation ok (${sim.value.unitsConsumed} CU)`);
  if (args.dryRun) {
    console.log("dry run: nothing sent");
    return;
  }
  const sig = await sendAndConfirmTransaction(connection, tx, [source]);
  console.log(`sent ${sig}`);
  console.log(`https://explorer.solana.com/tx/${sig}?cluster=devnet`);
}

main().catch((e: unknown) => {
  console.error(`error: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
