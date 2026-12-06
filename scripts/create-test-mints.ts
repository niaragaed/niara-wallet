// Creates the devnet TEST mints of the charge currencies (W4 step 2): classic SPL Token mints with
// the real tokens' decimals and names that cannot pass for the real ones, then mints a supply to the
// app's faucet. Devnet only (the genesis hash is checked first). Run locally; keys stay outside the
// repo and nothing secret is printed.
//
//   node scripts/create-test-mints.ts <authority-keypair.json> --faucet <faucet public key>
//        [--supply 1000000] [--only USDC,EURC] [--send] [--url <devnet rpc>]
//
// Without --send every transaction is only simulated (signatures verified), nothing is sent.
// The mint authority (and metadata update authority) is the given key: the devnet DEPLOYER, never
// the faucet (the faucet only ever receives a balance) and never a new key. Each mint's own keypair
// is generated in memory, signs its creation, and is dropped: the address is all that is kept.
//
// Decimals: the real mainnet mints, read 2026-12-05 from their mint accounts: USDC 6, EURC 6,
// BRS 6 (SPL Token); EURCV 2 (the real one is Token-2022; the test one is SPL Token, as decided).
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  type Signer,
} from "@solana/web3.js";

const DEVNET_URL = "https://api.devnet.solana.com";
const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ATA_PROGRAM_ID = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const METADATA_PROGRAM_ID = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
const MINT_SIZE = 82;

/** The test tokens: code, decimals of the real token, on-chain name and symbol (both unmistakably "test"). */
const TOKENS = [
  { code: "USDC", decimals: 6, name: "Niara test USDC", symbol: "NTUSDC" },
  { code: "EURC", decimals: 6, name: "Niara test EURC", symbol: "NTEURC" },
  { code: "EURCV", decimals: 2, name: "Niara test EURCV", symbol: "NTEURCV" },
  { code: "BRS", decimals: 6, name: "Niara test BRS", symbol: "NTBRS" },
] as const;

function usage(msg?: string): never {
  if (msg) console.error(`error: ${msg}`);
  console.error("usage: node scripts/create-test-mints.ts <authority-keypair.json> --faucet <pubkey> [--supply 1000000] [--only USDC,EURC] [--send] [--url <devnet rpc>]");
  process.exit(2);
}

function parseArgs(argv: string[]) {
  let keypairPath: string | undefined;
  let faucet: PublicKey | undefined;
  let supply = "1000000";
  let only: string[] | null = null;
  let send = false;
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
    } else if (a === "--supply") supply = value();
    else if (a === "--only") only = value().split(",").map((s) => s.trim().toUpperCase());
    else if (a === "--send") send = true;
    else if (a === "--url") url = value();
    else if (a === "-h" || a === "--help") usage();
    else if (a.startsWith("-")) usage(`unknown option ${a}`);
    else if (keypairPath) usage("only one keypair path");
    else keypairPath = a;
  }
  if (!keypairPath) usage("authority keypair path is required");
  if (!faucet) usage("--faucet is required");
  if (!/^[1-9]\d{0,9}$/.test(supply)) usage("--supply must be a whole number");
  if (only && only.some((c) => !TOKENS.some((t) => t.code === c))) usage(`--only takes ${TOKENS.map((t) => t.code).join(",")}`);
  return { keypairPath: keypairPath.replace(/^~(?=\/)/, homedir()), faucet, supply: BigInt(supply), only, send, url };
}

const ata = (owner: PublicKey, mint: PublicKey) =>
  PublicKey.findProgramAddressSync([owner.toBytes(), TOKEN_PROGRAM_ID.toBytes(), mint.toBytes()], ATA_PROGRAM_ID)[0];

/** SPL Token InitializeMint2 (20): decimals, mint authority, no freeze authority. */
function initializeMint2Ix(mint: PublicKey, decimals: number, authority: PublicKey): TransactionInstruction {
  const data = Buffer.alloc(67);
  data[0] = 20;
  data[1] = decimals;
  authority.toBuffer().copy(data, 2);
  data[34] = 0; // COption::None: no freeze authority
  return new TransactionInstruction({ programId: TOKEN_PROGRAM_ID, keys: [{ pubkey: mint, isSigner: false, isWritable: true }], data });
}

/** SPL Token MintTo (7). */
function mintToIx(mint: PublicKey, destination: PublicKey, authority: PublicKey, amount: bigint): TransactionInstruction {
  const data = Buffer.alloc(9);
  data[0] = 7;
  data.writeBigUInt64LE(amount, 1);
  return new TransactionInstruction({
    programId: TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: mint, isSigner: false, isWritable: true },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false },
    ],
    data,
  });
}

/** ATA CreateIdempotent (1). */
function createAtaIx(payer: PublicKey, owner: PublicKey, mint: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: ATA_PROGRAM_ID,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: ata(owner, mint), isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  });
}

const borshString = (s: string) => {
  const b = Buffer.from(s, "utf8");
  const len = Buffer.alloc(4);
  len.writeUInt32LE(b.length);
  return Buffer.concat([len, b]);
};

/**
 * Metaplex Token Metadata CreateMetadataAccountV3 (33): DataV2 { name, symbol, uri "",
 * seller_fee_basis_points 0, creators None, collection None, uses None }, is_mutable true,
 * collection_details None. The metadata is what wallets and explorers show as the token's name.
 */
function createMetadataIx(mint: PublicKey, authority: PublicKey, name: string, symbol: string): TransactionInstruction {
  const metadata = PublicKey.findProgramAddressSync([Buffer.from("metadata"), METADATA_PROGRAM_ID.toBuffer(), mint.toBuffer()], METADATA_PROGRAM_ID)[0];
  const data = Buffer.concat([
    Buffer.from([33]),
    borshString(name),
    borshString(symbol),
    borshString(""),
    Buffer.from([0, 0]), // seller_fee_basis_points u16
    Buffer.from([0, 0, 0]), // creators, collection, uses: None
    Buffer.from([1]), // is_mutable
    Buffer.from([0]), // collection_details: None
  ]);
  return new TransactionInstruction({
    programId: METADATA_PROGRAM_ID,
    keys: [
      { pubkey: metadata, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: authority, isSigner: true, isWritable: false },
      { pubkey: authority, isSigner: true, isWritable: true }, // payer
      { pubkey: authority, isSigner: false, isWritable: false }, // update authority
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  });
}

/** Simulates (signatures verified) and, with --send, sends and confirms. Returns the signature or "simulated". */
async function run(c: Connection, label: string, ixs: TransactionInstruction[], signers: Signer[], send: boolean): Promise<string> {
  const { blockhash, lastValidBlockHeight } = await c.getLatestBlockhash("confirmed");
  const tx = new Transaction({ feePayer: signers[0]!.publicKey, blockhash, lastValidBlockHeight }).add(...ixs);
  tx.sign(...signers);
  const sim = await c.simulateTransaction(tx, undefined, true);
  if (sim.value.err) {
    console.error(`${label}: simulation failed`, JSON.stringify(sim.value.err), sim.value.logs);
    throw new Error(`${label}: simulation failed`);
  }
  console.error(`${label}: simulation ok (${sim.value.unitsConsumed} CU)`);
  if (!send) return "simulated";
  const signature = await c.sendRawTransaction(tx.serialize(), { skipPreflight: false, preflightCommitment: "confirmed" });
  const res = await c.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, "confirmed");
  if (res.value.err) throw new Error(`${label}: failed on-chain (${signature})`);
  console.error(`${label}: confirmed ${signature}`);
  return signature;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const c = new Connection(o.url, "confirmed");
  const genesis = await c.getGenesisHash();
  if (genesis !== DEVNET_GENESIS_HASH) throw new Error(`not devnet: genesis ${genesis}`);
  const authority = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(o.keypairPath, "utf8")) as number[]));
  const before = await c.getBalance(authority.publicKey, "confirmed");
  console.error(`devnet genesis ${genesis}; authority ${authority.publicKey.toBase58()} holds ${before} lamports; ${o.send ? "SENDING" : "simulation only"}`);
  const rent = await c.getMinimumBalanceForRentExemption(MINT_SIZE);

  const out: Record<string, unknown>[] = [];
  for (const t of TOKENS.filter((t) => !o.only || o.only.includes(t.code))) {
    const mint = Keypair.generate();
    const create = await run(
      c,
      `${t.code} create`,
      [
        SystemProgram.createAccount({ fromPubkey: authority.publicKey, newAccountPubkey: mint.publicKey, lamports: rent, space: MINT_SIZE, programId: TOKEN_PROGRAM_ID }),
        initializeMint2Ix(mint.publicKey, t.decimals, authority.publicKey),
        createMetadataIx(mint.publicKey, authority.publicKey, t.name, t.symbol),
      ],
      [authority, mint],
      o.send,
    );
    // The supply goes to the faucet's token account: the faucet only ever holds a balance.
    // Simulated only after the mint exists (a dry run cannot simulate it against a mint that was never created).
    const amount = o.supply * 10n ** BigInt(t.decimals);
    const fund = o.send
      ? await run(c, `${t.code} supply to the faucet`, [createAtaIx(authority.publicKey, o.faucet, mint.publicKey), mintToIx(mint.publicKey, ata(o.faucet, mint.publicKey), authority.publicKey, amount)], [authority], true)
      : "not simulated (needs the mint)";
    out.push({ code: t.code, name: t.name, symbol: t.symbol, decimals: t.decimals, mint: mint.publicKey.toBase58(), faucetAccount: ata(o.faucet, mint.publicKey).toBase58(), supply: o.supply.toString(), create, fund });
  }
  const after = await c.getBalance(authority.publicKey, "confirmed");
  console.log(JSON.stringify({ cluster: "devnet", genesis, authority: authority.publicKey.toBase58(), faucet: o.faucet.toBase58(), lamportsBefore: before, lamportsAfter: after, tokens: out }, null, 2));
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
