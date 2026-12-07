// T1 (docs/unified-account-design.md §5.1; program-v2-spec §15.8): new wallets use rpId
// "wallet.niaraglobal.com" on "https://wallet.niaraglobal.com", existing wallets keep
// "niaraglobal.com" on the same origin. This script prepares the devnet `update_config` that keeps
// every existing (rpId, origin) pair, in the same order (`ClientDataJson::Compact` names a pair by
// its position), and appends the T1 pair. It NEVER signs and NEVER sends: there is no keypair
// argument. Sending it is the founder's call, with the admin key.
//
//   node scripts/t1-config-update.ts [--url <devnet rpc>] [--expect-binary <path to .so>]
//   node scripts/t1-config-update.ts --send --admin <path to keypair.json> [--url ...] [--expect-binary ...]
//
// Order of checks:
// 1. The RPC's genesis hash must be devnet's (EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG), before
//    anything else is read and before any simulation. Any other cluster is refused.
// 2. The devnet config is read and its pairs listed; the update is built with the client's
//    `updateConfigIx` (pairs unique on (rpId, origin), at most 8; the admin is a writable signer
//    and pays any growth of the config; the system program is the third account).
// 3. The program binary on devnet is compared with the W5 binary (byte length and SHA-256 of
//    ProgramData after its 45-byte header; `--expect-binary` compares with a local build instead).
//    Not the W5 binary yet (the upgrade has not happened): the instruction is printed and the
//    script exits WITHOUT simulating, since the deployed program refuses two pairs on one origin.
//    The W5 binary is live: the update is SIMULATED (sigVerify off, blockhash replaced) and the
//    config as the simulation leaves it is decoded and printed.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { Connection, Keypair, PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { DEVNET_GENESIS_HASH, parseKeypair, sendFailures } from "./t1-send-guards.ts";
import { MAX_CHAIN_TAG_LEN, MAX_ORIGIN_LEN, MAX_RELYING_PARTIES, PROGRAM_ID, configPda, sha256, updateConfigIx, type RelyingParty } from "../client/src/program.ts";

const DEVNET_URL = "https://api.devnet.solana.com";
const T1_PAIR = { rpId: "wallet.niaraglobal.com", origin: "https://wallet.niaraglobal.com" } as const;
/** The W5 binary (scripts/build.sh, Agave 4.1.2, commit "W5 task A"): program-v2-spec §15.8. */
const W5_BINARY = { bytes: 623_056, sha256: "b4177962f8a9422b8b5f5346d2824a374d3cb25bdd073486e745205341e705ac" };
/**
 * Config account size once grown, state.rs CONFIG_SPACE (1,137 bytes): discriminator | admin |
 * chain tag (len + 32) | pairs (len + 8 x (32 + len + 96)) | bump.
 */
const CONFIG_SPACE = 8 + 32 + (4 + MAX_CHAIN_TAG_LEN) + (4 + MAX_RELYING_PARTIES * (32 + 4 + MAX_ORIGIN_LEN)) + 1;
/** ProgramData header: u32 variant | u64 slot | u8 option | 32-byte upgrade authority. */
const PROGRAM_DATA_HEADER = 45;
/** rpIds whose sha256 the script names in its output; any other hash is printed as hex. */
const KNOWN_RP_IDS = ["localhost", "niaraglobal.com", "wallet.niaraglobal.com", "admin.niaraglobal.com"];

const enc = new TextEncoder();
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

/** Config: discriminator (8) | admin (32) | chain_tag (string) | relying_parties (vec) | bump (u8). */
function decodeConfig(data: Uint8Array): { admin: PublicKey; chainTag: string; pairs: RelyingParty[] } {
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
  const pairs: RelyingParty[] = [];
  for (let i = 0; i < count; i++) {
    const rpIdHash = data.slice(o, o + 32);
    o += 32;
    pairs.push({ rpIdHash, origin: str() });
  }
  return { admin, chainTag, pairs };
}

/** Is the program on the cluster this exact binary? Compares ProgramData after its header. */
async function binaryOnChain(connection: Connection, expected: { bytes: number; sha256: string }) {
  const program = await connection.getAccountInfo(PROGRAM_ID);
  if (!program || program.data.length < 36) throw new Error(`program ${PROGRAM_ID.toBase58()} not found`);
  const programData = new PublicKey(program.data.subarray(4, 36));
  const info = await connection.getAccountInfo(programData);
  if (!info) throw new Error(`program data ${programData.toBase58()} not found`);
  const capacity = info.data.length - PROGRAM_DATA_HEADER;
  const slice = info.data.subarray(PROGRAM_DATA_HEADER, PROGRAM_DATA_HEADER + expected.bytes);
  const onChain = createHash("sha256").update(slice).digest("hex");
  const rest = info.data.subarray(PROGRAM_DATA_HEADER + expected.bytes);
  const live = capacity >= expected.bytes && onChain === expected.sha256 && rest.every((b) => b === 0);
  return { programData, capacity, onChain, live };
}

async function main() {
  const args = process.argv.slice(2);
  let url = DEVNET_URL;
  let expected = W5_BINARY;
  let send = false;
  let adminPath: string | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--url") url = args[++i] ?? DEVNET_URL;
    else if (args[i] === "--send") send = true;
    else if (args[i] === "--admin") adminPath = args[++i];
    else if (args[i] === "--expect-binary") {
      const so = readFileSync(args[++i] ?? "");
      expected = { bytes: so.length, sha256: createHash("sha256").update(so).digest("hex") };
    } else throw new Error(`unknown argument ${args[i]}`);
  }

  if (send && !adminPath) throw new Error("--send needs --admin <path to keypair>");
  if (!send && adminPath) throw new Error("--admin is only used with --send");
  // The keypair is parsed up front so a bad file fails before any network call; it is not used
  // for anything until every send guard has passed.
  const signer: Keypair | undefined = send ? parseKeypair(readFileSync(adminPath!, "utf8")) : undefined;
  if (signer) console.log(`signer    ${signer.publicKey.toBase58()} (public key of --admin)`);

  // 1. Devnet only, checked before anything else.
  const connection = new Connection(url, "confirmed");
  const genesis = await connection.getGenesisHash();
  if (genesis !== DEVNET_GENESIS_HASH) throw new Error(`${url} is not devnet (genesis ${genesis}); refusing`);
  console.log(`genesis   ${genesis} (devnet)`);

  // 2. The config and the proposed update.
  const info = await connection.getAccountInfo(configPda());
  if (!info || !info.owner.equals(PROGRAM_ID)) throw new Error(`config ${configPda().toBase58()} not found`);
  const config = decodeConfig(info.data);
  const names = new Map<string, string>();
  for (const id of KNOWN_RP_IDS) names.set(hex(await sha256(enc.encode(id))), id);
  const nameOf = (h: Uint8Array) => names.get(hex(h)) ?? `unknown sha256 ${hex(h)}`;
  const list = (pairs: readonly RelyingParty[]) =>
    pairs.forEach((p, i) => console.log(`  ${i} rpId ${JSON.stringify(nameOf(p.rpIdHash))} origin ${JSON.stringify(p.origin)}`));

  console.log(`program   ${PROGRAM_ID.toBase58()}`);
  console.log(`config    ${configPda().toBase58()} (${info.data.length} bytes, ${info.lamports} lamports)`);
  console.log(`admin     ${config.admin.toBase58()}`);
  console.log(`chain tag ${config.chainTag}`);
  console.log(`pairs (${config.pairs.length} of ${MAX_RELYING_PARTIES})`);
  list(config.pairs);

  const t1Hash = await sha256(enc.encode(T1_PAIR.rpId));
  if (config.pairs.some((p) => p.origin === T1_PAIR.origin && hex(p.rpIdHash) === hex(t1Hash))) {
    console.log(`T1 pair (${T1_PAIR.rpId}, ${T1_PAIR.origin}) is already configured: nothing to do`);
    return;
  }
  if (config.pairs.length >= MAX_RELYING_PARTIES) throw new Error(`the config already holds ${MAX_RELYING_PARTIES} pairs`);
  const proposed: RelyingParty[] = [...config.pairs, { rpIdHash: t1Hash, origin: T1_PAIR.origin }];
  // Admin unchanged; the client refuses a pair twice or more than 8.
  const ix = await updateConfigIx({ admin: config.admin, relyingParties: proposed, newAdmin: config.admin });
  const rent = await connection.getMinimumBalanceForRentExemption(CONFIG_SPACE);
  console.log("proposed update_config (existing pairs first, unchanged and in order; admin unchanged)");
  list(proposed);
  console.log(`  accounts ${ix.keys.map((k) => `${k.pubkey.toBase58()}${k.isSigner ? " (signer)" : ""}${k.isWritable ? " (writable)" : ""}`).join(", ")}`);
  console.log(`  data (${ix.data.length} bytes) ${hex(ix.data)}`);
  console.log(
    `  config grows ${info.data.length} -> ${CONFIG_SPACE} bytes; rent for ${CONFIG_SPACE} bytes ${rent} lamports; ` +
      `the admin pays ${Math.max(0, rent - info.lamports)} lamports of rent (plus the fee)`,
  );

  // 3. Simulate only on the upgraded program.
  const binary = await binaryOnChain(connection, expected);
  console.log(`program data ${binary.programData.toBase58()}: ${binary.capacity} bytes of capacity; sha256 of its first ${Math.min(binary.capacity, expected.bytes)} bytes ${binary.onChain}`);
  if (!binary.live) {
    console.log(`the expected binary (${expected.bytes} bytes, sha256 ${expected.sha256}) is NOT live on devnet yet`);
    console.log("STOP: not simulated (the deployed program refuses two pairs on one origin). Upgrade first, then run this again.");
    if (send) throw new Error("send guards failed: ProgramData does not hold the W5 binary; nothing was signed or sent");
    return;
  }
  console.log("the expected binary is live: simulating");

  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const message = new TransactionMessage({ payerKey: config.admin, recentBlockhash: blockhash, instructions: [ix] }).compileToV0Message();
  // Simulation only: unsigned and sigVerify off. In send mode the blockhash is the real one, so the
  // simulated message is byte for byte the one that is signed next; otherwise it is replaced.
  const sim = await connection.simulateTransaction(new VersionedTransaction(message), {
    sigVerify: false,
    replaceRecentBlockhash: !send,
    accounts: { encoding: "base64", addresses: [configPda().toBase58()] },
  });
  console.log("simulation");
  console.log(`  err   ${JSON.stringify(sim.value.err)}`);
  console.log(`  units ${sim.value.unitsConsumed ?? "?"}`);
  for (const line of sim.value.logs ?? []) console.log(`  log   ${line}`);
  const after = sim.value.accounts?.[0];
  if (!sim.value.err && after) {
    const data = Buffer.from(after.data[0], "base64");
    const decoded = decodeConfig(data);
    console.log(`config after (${data.length} bytes, ${after.lamports} lamports)`);
    list(decoded.pairs);
    const kept = config.pairs.every((p, i) => decoded.pairs[i]?.origin === p.origin && hex(decoded.pairs[i]!.rpIdHash) === hex(p.rpIdHash));
    console.log(`  existing pairs kept in place: ${kept ? "yes" : "NO"}; chain tag ${decoded.chainTag}; admin ${decoded.admin.toBase58()}`);
  }
  if (!send || !signer) {
    console.log("STOP: not sent. Sending needs the admin key and the founder's go-ahead (--send --admin <keypair>).");
    return;
  }

  // 4. Send mode: every guard in the same run, then sign. `genesis` was read at the top of this run.
  const failures = sendFailures({
    genesis,
    binaryLive: binary.live,
    signer: signer.publicKey,
    configAdmin: config.admin,
    simulated: true,
    simulationErr: sim.value.err,
  });
  if (failures.length > 0) {
    for (const f of failures) console.log(`REFUSED: ${f}`);
    throw new Error("send guards failed; nothing was signed or sent");
  }
  console.log("send guards passed (devnet genesis, W5 binary, admin key, simulation err null): signing");
  const tx = new VersionedTransaction(message);
  tx.sign([signer]);
  const signature = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: false, preflightCommitment: "confirmed" });
  console.log(`signature ${signature}`);
  const done = await connection.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, "confirmed");
  if (done.value.err) throw new Error(`transaction ${signature} failed: ${JSON.stringify(done.value.err)}`);
  console.log(`confirmed  https://explorer.solana.com/tx/${signature}?cluster=devnet`);
  const final = await connection.getAccountInfo(configPda(), "confirmed");
  if (!final) throw new Error("config not found after confirmation");
  const readBack = decodeConfig(final.data);
  console.log(`config read back (${final.data.length} bytes), pairs (${readBack.pairs.length} of ${MAX_RELYING_PARTIES})`);
  list(readBack.pairs);
  const ok =
    readBack.pairs.length === proposed.length &&
    proposed.every((p, i) => readBack.pairs[i]!.origin === p.origin && hex(readBack.pairs[i]!.rpIdHash) === hex(p.rpIdHash));
  console.log(`  matches the proposed pairs: ${ok ? "yes" : "NO"}`);
  if (!ok) process.exitCode = 1;
}

main().catch((e: unknown) => {
  console.error(`error: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
