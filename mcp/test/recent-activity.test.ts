// recent_activity is the Statement (W6f): money in and money out only. A wallet whose recent transactions
// are agent configuration or charges an agent made lists none of them, and the tool does not fail on them
// (W7j: an agent-config row went down the transfer path and made recent_activity throw).
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { NiaraAgent } from "../src/agent.ts";
import { loadSettings } from "../src/settings.ts";
import { ACTION_KINDS, DISC } from "../../app/src/lib/accounts.ts";
import { concat } from "../../app/src/lib/bytes.ts";
import { DEVNET_GENESIS_HASH } from "../../app/src/lib/config.ts";
import { encodeAction } from "../../app/src/lib/niara.ts";
import { PROGRAM_ID } from "../../client/src/index.ts";
import { fakeTx } from "../../app/test/fake-tx.ts";

const u32 = (n: number) => Uint8Array.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24]);
const u64 = (n: bigint) => new Uint8Array(new BigUint64Array([n]).buffer);
const walletKey = Keypair.generate().publicKey;
const walletData = concat(DISC.wallet, new Uint8Array(32), u32(1), Uint8Array.of(2), new Uint8Array(32), new Uint8Array(32), new Uint8Array(8), Uint8Array.of(255), Uint8Array.of(1), new Uint8Array(8 + 64), u32(0));

const TOKEN_2022 = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
/** A 6-decimal mint account (the layout fetchMintMeta reads). */
const mintData = concat(new Uint8Array(44), Uint8Array.of(6), Uint8Array.of(1), new Uint8Array(36));

/** Devnet, one Niara wallet whose history is `txs` (newest first); every other account is a mint. */
function devnet(txs: { signature: string; tx: ReturnType<typeof fakeTx> }[]): Connection {
  return {
    getGenesisHash: async () => DEVNET_GENESIS_HASH,
    getAccountInfo: async (k: PublicKey) =>
      k.equals(walletKey) ? { owner: PROGRAM_ID, data: Buffer.from(walletData), lamports: 1, executable: false } : { owner: TOKEN_2022, data: Buffer.from(mintData), lamports: 1, executable: false },
    getSignaturesForAddress: async (k: PublicKey) =>
      k.equals(walletKey) ? txs.map((t, i) => ({ signature: t.signature, slot: 100 - i, err: null, memo: null, blockTime: 1_800_000_000 - i })) : [],
    getTransaction: async (sig: string) => txs.find((t) => t.signature === sig)?.tx ?? null,
    getBalance: async () => 1_000_000_000,
  } as unknown as Connection;
}

function agent(connection: Connection) {
  return new NiaraAgent({
    settings: loadSettings({ NIARA_APP_URL: "http://localhost:3000", NIARA_WALLET: walletKey.toBase58() } as unknown as NodeJS.ProcessEnv),
    keypair: Keypair.generate(),
    connection,
    fetch: (() => Promise.reject(new Error("no app request expected"))) as unknown as typeof fetch,
  });
}

/** The owner's `execute` of `action`, with the program's OwnerActionExecuted event in the logs. */
function ownerExecute(action: Parameters<typeof encodeAction>[0]) {
  const tx = fakeTx({
    keys: [walletKey, PROGRAM_ID],
    instructions: [{ programIdIndex: 1, accountKeyIndexes: [0], data: concat(DISC.ixExecute, encodeAction(action), u64(7n), u64(1n), Uint8Array.of(0, 0, 0, 0)) }],
  });
  const ev = concat(DISC.ownerActionExecuted, walletKey.toBytes(), u64(1n), Uint8Array.of(ACTION_KINDS.indexOf(action.kind as (typeof ACTION_KINDS)[number])), Uint8Array.of(1));
  const id = PROGRAM_ID.toBase58();
  tx.meta!.logMessages = [`Program ${id} invoke [1]`, `Program data: ${Buffer.from(ev).toString("base64")}`, `Program ${id} success`];
  return tx;
}

test("recent_activity is the statement: an agent the owner added is not listed", async () => {
  const added = Keypair.generate().publicKey;
  const tx = ownerExecute({ kind: "addAgent", agent: added, limits: { mints: [], recipients: [], expiresAt: 1_900_000_000n } });
  const out = await agent(devnet([{ signature: "sigAdd", tx }])).recentActivity(5);
  assert.equal(out.text, "No money in or out yet.");
  assert.deepEqual((out.data as { activity: unknown[] }).activity, []);
});

test("recent_activity does not list a charge an agent created or cancelled (they are followed in Charges)", async () => {
  const agentKey = Keypair.generate().publicKey;
  const mint = Keypair.generate().publicKey;
  const id = PROGRAM_ID.toBase58();
  const chargeTx = (name: "chargeCreated" | "chargeRevoked") => {
    const tx = fakeTx({ keys: [agentKey, walletKey] });
    const ev = concat(DISC[name], Keypair.generate().publicKey.toBytes(), walletKey.toBytes(), Keypair.generate().publicKey.toBytes(), mint.toBytes(), u64(2_500_000n), new Uint8Array(32), Uint8Array.of(1), agentKey.toBytes(), u64(1_800_000_000n));
    tx.meta!.logMessages = [`Program ${id} invoke [1]`, `Program data: ${Buffer.from(ev).toString("base64")}`, `Program ${id} success`];
    return tx;
  };
  const out = await agent(devnet([{ signature: "sigRevoke", tx: chargeTx("chargeRevoked") }, { signature: "sigCreate", tx: chargeTx("chargeCreated") }])).recentActivity(5);
  assert.equal(out.text, "No money in or out yet.");
});
