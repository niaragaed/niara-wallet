// T1 (docs/unified-account-design.md §5.1): new wallets use rpId "wallet.niaraglobal.com" on
// "https://wallet.niaraglobal.com", existing wallets keep "niaraglobal.com". This script reads the
// devnet config, lists its (rpId, origin) pairs, and when the T1 pair is missing builds the
// `update_config` that adds it and SIMULATES it. It never signs and never sends: there is no
// keypair argument. Sending it is the founder's call.
//
//   node scripts/t1-config-update.ts [--url <devnet rpc>]
//
// The simulation runs with sigVerify off (the admin's signature is not needed to see the outcome)
// and a replaced blockhash. Devnet only: any other genesis hash is refused.
//
// Known result (2026-12-06): the program keeps ONE rpId per origin. `validate_relying_parties`
// refuses a second pair with the same origin (InvalidRelyingParties), and `Config::relying_party`
// looks a pair up by origin alone. The T1 pair shares its origin with the existing
// (niaraglobal.com, https://wallet.niaraglobal.com) pair, so the update is built with a raw
// encoder (the client's validateRelyingParties refuses it too) to show the program's own answer.
import { Connection, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { PROGRAM_ID, configPda, sha256 } from "../client/src/program.ts";

const DEVNET_URL = "https://api.devnet.solana.com";
const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const T1_PAIR = { rpId: "wallet.niaraglobal.com", origin: "https://wallet.niaraglobal.com" } as const;
/** rpIds whose sha256 the script names in its output; any other hash is printed as hex. */
const KNOWN_RP_IDS = ["localhost", "niaraglobal.com", "wallet.niaraglobal.com", "admin.niaraglobal.com"];

const enc = new TextEncoder();
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

interface Pair {
  rpIdHash: Uint8Array;
  origin: string;
}

/** Config: discriminator (8) | admin (32) | chain_tag (string) | relying_parties (vec) | bump (u8). */
function decodeConfig(data: Uint8Array): { admin: PublicKey; chainTag: string; pairs: Pair[] } {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let o = 8;
  const admin = new PublicKey(data.subarray(o, o + 32));
  o += 32;
  const str = () => {
    const n = view.getUint32(o, true);
    o += 4;
    const s = new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(o, o + n));
    o += n;
    return s;
  };
  const chainTag = str();
  const count = view.getUint32(o, true);
  o += 4;
  const pairs: Pair[] = [];
  for (let i = 0; i < count; i++) {
    const rpIdHash = data.slice(o, o + 32);
    o += 32;
    pairs.push({ rpIdHash, origin: str() });
  }
  return { admin, chainTag, pairs };
}

/** update_config(relying_parties, new_admin), Borsh, without the client's duplicate-origin check. */
async function rawUpdateConfigIx(admin: PublicKey, pairs: readonly Pair[]): Promise<TransactionInstruction> {
  const disc = (await sha256(enc.encode("global:update_config"))).subarray(0, 8);
  const parts: Uint8Array[] = [disc];
  const u32 = (n: number) => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, n, true);
    return b;
  };
  parts.push(u32(pairs.length));
  for (const p of pairs) {
    const origin = enc.encode(p.origin);
    parts.push(p.rpIdHash, u32(origin.length), origin);
  }
  parts.push(admin.toBytes());
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: admin, isSigner: true, isWritable: false },
      { pubkey: configPda(), isSigner: false, isWritable: true },
    ],
    data: Buffer.concat(parts),
  });
}

async function main() {
  const args = process.argv.slice(2);
  let url = DEVNET_URL;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--url") url = args[++i] ?? DEVNET_URL;
    else throw new Error(`unknown argument ${args[i]}`);
  }
  const connection = new Connection(url, "confirmed");
  const genesis = await connection.getGenesisHash();
  if (genesis !== DEVNET_GENESIS_HASH) throw new Error(`${url} is not devnet (genesis ${genesis}); refusing`);

  const info = await connection.getAccountInfo(configPda());
  if (!info || !info.owner.equals(PROGRAM_ID)) throw new Error(`config ${configPda().toBase58()} not found`);
  const config = decodeConfig(info.data);
  const names = new Map<string, string>();
  for (const id of KNOWN_RP_IDS) names.set(hex(await sha256(enc.encode(id))), id);
  const nameOf = (h: Uint8Array) => names.get(hex(h)) ?? `unknown sha256 ${hex(h)}`;

  console.log(`program   ${PROGRAM_ID.toBase58()}`);
  console.log(`config    ${configPda().toBase58()}`);
  console.log(`admin     ${config.admin.toBase58()}`);
  console.log(`chain tag ${config.chainTag}`);
  console.log(`pairs (${config.pairs.length} of 4)`);
  config.pairs.forEach((p, i) => console.log(`  ${i} rpId ${JSON.stringify(nameOf(p.rpIdHash))} origin ${JSON.stringify(p.origin)}`));

  const t1Hash = await sha256(enc.encode(T1_PAIR.rpId));
  const present = config.pairs.some((p) => p.origin === T1_PAIR.origin && hex(p.rpIdHash) === hex(t1Hash));
  if (present) {
    console.log(`T1 pair (${T1_PAIR.rpId}, ${T1_PAIR.origin}) is already configured: nothing to do`);
    return;
  }
  const sameOrigin = config.pairs.find((p) => p.origin === T1_PAIR.origin);
  if (sameOrigin) {
    console.log(
      `note: origin ${T1_PAIR.origin} already has rpId ${JSON.stringify(nameOf(sameOrigin.rpIdHash))}; ` +
        "the program allows one pair per origin, so the program is expected to refuse the update below",
    );
  }
  if (config.pairs.length >= 4) throw new Error("the config already holds 4 pairs");

  const proposed = [...config.pairs, { rpIdHash: t1Hash, origin: T1_PAIR.origin }];
  const ix = await rawUpdateConfigIx(config.admin, proposed);
  console.log("proposed update_config (admin unchanged)");
  proposed.forEach((p, i) => console.log(`  ${i} rpId ${JSON.stringify(nameOf(p.rpIdHash))} origin ${JSON.stringify(p.origin)}`));
  console.log(`  data (${ix.data.length} bytes) ${hex(ix.data)}`);

  const tx = new Transaction().add(ix);
  tx.feePayer = config.admin;
  tx.recentBlockhash = (await connection.getLatestBlockhash("confirmed")).blockhash;
  // Simulation only: sigVerify off, blockhash replaced. Nothing is signed, nothing is sent.
  const sim = await connection.simulateTransaction(tx.compileMessage(), undefined, false);
  console.log("simulation");
  console.log(`  err   ${JSON.stringify(sim.value.err)}`);
  console.log(`  units ${sim.value.unitsConsumed ?? "?"}`);
  for (const line of sim.value.logs ?? []) console.log(`  log   ${line}`);
  console.log("STOP: not sent. Sending needs the admin key and the founder's go-ahead.");
}

main().catch((e: unknown) => {
  console.error(`error: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
