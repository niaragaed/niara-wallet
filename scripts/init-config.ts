// Sends niara_wallet `init_config` on devnet: chain tag "solana:devnet" and
// the two planned (rpId, origin) pairs. Must be signed by the program's
// upgrade authority (the deployer). Devnet only.
//
//   node scripts/init-config.ts <keypair.json> [--dry-run] [--url <devnet rpc>]
//
// --dry-run builds the instruction and prints its accounts and data without
// touching the network.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import {
  DEVNET_CHAIN_TAG,
  PLANNED_RELYING_PARTIES,
  PROGRAM_ID,
  configPda,
  initConfigIx,
  programDataAddress,
  relyingParty,
} from "../client/src/program.ts";

const DEVNET_URL = "https://api.devnet.solana.com";
const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const ACCOUNT_NAMES = ["admin", "config", "program", "program_data", "system_program"];

function usage(msg?: string): never {
  if (msg) console.error(`error: ${msg}`);
  console.error("usage: node scripts/init-config.ts <keypair.json> [--dry-run] [--url <devnet rpc>]");
  process.exit(2);
}

function parseArgs(argv: string[]) {
  let keypairPath: string | undefined;
  let dryRun = false;
  let url = DEVNET_URL;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--dry-run") dryRun = true;
    else if (a === "--url") url = argv[++i] ?? usage("--url needs a value");
    else if (a === "-h" || a === "--help") usage();
    else if (a.startsWith("-")) usage(`unknown option ${a}`);
    else if (keypairPath) usage("only one keypair path");
    else keypairPath = a;
  }
  if (!keypairPath) usage("keypair path is required");
  return { keypairPath: keypairPath.replace(/^~(?=\/)/, homedir()), dryRun, url };
}

function loadKeypair(path: string): Keypair {
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(raw) || raw.length !== 64) throw new Error(`${path}: expected a 64-byte keypair JSON array`);
  return Keypair.fromSecretKey(Uint8Array.from(raw as number[]));
}

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

/** ProgramData: u32 variant | u64 slot | u8 option | [u8; 32] authority. */
function upgradeAuthority(data: Uint8Array): PublicKey | null {
  if (data.length < 45 || data[12] !== 1) return null;
  return new PublicKey(data.subarray(13, 45));
}

async function main() {
  const { keypairPath, dryRun, url } = parseArgs(process.argv.slice(2));
  const admin = loadKeypair(keypairPath);
  const pairs = await Promise.all(
    PLANNED_RELYING_PARTIES.map(async (p) => ({ ...p, ...(await relyingParty(p.rpId, p.origin)) })),
  );
  const ix = await initConfigIx({ admin: admin.publicKey, chainTag: DEVNET_CHAIN_TAG, relyingParties: pairs });

  console.log(`program      ${PROGRAM_ID.toBase58()}`);
  console.log("accounts");
  ix.keys.forEach((k, i) => {
    const flags = `${k.isSigner ? "signer" : "      "} ${k.isWritable ? "writable" : "readonly"}`;
    console.log(`  ${i} ${ACCOUNT_NAMES[i]!.padEnd(15)} ${k.pubkey.toBase58().padEnd(44)} ${flags}`);
  });
  console.log("args");
  console.log(`  chain_tag    ${JSON.stringify(DEVNET_CHAIN_TAG)}`);
  pairs.forEach((p, i) =>
    console.log(`  pair ${i}       rpId ${JSON.stringify(p.rpId)} sha256 ${hex(p.rpIdHash)} origin ${JSON.stringify(p.origin)}`),
  );
  console.log(`data (${ix.data.length} bytes)`);
  console.log(`  discriminator ${hex(ix.data.subarray(0, 8))}`);
  console.log(`  borsh         ${hex(ix.data.subarray(8))}`);

  if (dryRun) {
    console.log("dry run: nothing sent");
    return;
  }

  const connection = new Connection(url, "confirmed");
  const genesis = await connection.getGenesisHash();
  if (genesis !== DEVNET_GENESIS_HASH) throw new Error(`${url} is not devnet (genesis ${genesis}); refusing`);

  if (await connection.getAccountInfo(configPda())) throw new Error(`config ${configPda().toBase58()} already exists`);
  const programData = await connection.getAccountInfo(programDataAddress(PROGRAM_ID));
  if (!programData) throw new Error(`program ${PROGRAM_ID.toBase58()} is not deployed on devnet`);
  const authority = upgradeAuthority(programData.data);
  if (!authority?.equals(admin.publicKey)) {
    throw new Error(`signer ${admin.publicKey.toBase58()} is not the upgrade authority (${authority?.toBase58() ?? "none"})`);
  }

  const sig = await sendAndConfirmTransaction(connection, new Transaction().add(ix), [admin]);
  console.log(`sent ${sig}`);
  console.log(`https://explorer.solana.com/tx/${sig}?cluster=devnet`);
}

main().catch((e: unknown) => {
  console.error(`error: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
