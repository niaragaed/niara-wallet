// create_charge without a chain or an app: what it refuses before anything is built.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, type Connection } from "@solana/web3.js";
import { NiaraAgent, ConnectorError } from "../src/agent.ts";
import { loadSettings } from "../src/settings.ts";

// No RPC request may happen for these: the connection throws on any use.
const offline = new Proxy({}, { get: () => () => Promise.reject(new Error("no RPC expected")) }) as unknown as Connection;
const agent = () =>
  new NiaraAgent({
    settings: loadSettings({ NIARA_APP_URL: "http://localhost:3000" } as unknown as NodeJS.ProcessEnv),
    keypair: Keypair.generate(),
    connection: offline,
    fetch: (() => Promise.reject(new Error("no app request expected"))) as unknown as typeof fetch,
  });

test("create_charge refuses a charge with no amount or an amount of zero or less", async () => {
  for (const amount of [undefined, "", "  ", "0", "0.0", "-1", "abc"]) {
    await assert.rejects(
      () => agent().createCharge({ amount: amount as unknown as string }),
      (e: unknown) => e instanceof ConnectorError && /amount/i.test(e.message),
      String(amount),
    );
  }
});

// ---- on-chain charges: create_charge creates the charge with the agent's key; check_payment reads the chain

import { PublicKey } from "@solana/web3.js";
import { DISC } from "../../app/src/lib/accounts.ts";
import { concat } from "../../app/src/lib/bytes.ts";
import { DEVNET_GENESIS_HASH } from "../../app/src/lib/config.ts";
import { PROGRAM_ID } from "../../client/src/index.ts";

const u32 = (n: number) => Uint8Array.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24]);
const walletKey = Keypair.generate().publicKey;
const walletData = concat(DISC.wallet, new Uint8Array(32), u32(1), Uint8Array.of(2), new Uint8Array(32), new Uint8Array(32), new Uint8Array(8), Uint8Array.of(255), Uint8Array.of(1), new Uint8Array(8 + 64), u32(0)); // threshold, SOL allowance and its 24-hour window (W7j), no mint allowances
/** Devnet, one Niara wallet and nothing else; no transaction history. */
const devnet = {
  getGenesisHash: async () => DEVNET_GENESIS_HASH,
  getAccountInfo: async (k: PublicKey) => (k.equals(walletKey) ? { owner: PROGRAM_ID, data: Buffer.from(walletData), lamports: 1, executable: false } : null),
  getSignaturesForAddress: async () => [],
  getBalance: async () => 1_000_000_000,
} as unknown as Connection;

function withApp(app: (path: string, body: unknown) => Response | Promise<Response>, connection: Connection = devnet) {
  const requests: string[] = [];
  const a = new NiaraAgent({
    settings: loadSettings({ NIARA_APP_URL: "http://localhost:3000", NIARA_WALLET: walletKey.toBase58() } as unknown as NodeJS.ProcessEnv),
    keypair: Keypair.generate(),
    connection,
    fetch: (async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      requests.push(path);
      return app(path, init?.body ? JSON.parse(String(init.body)) : undefined);
    }) as unknown as typeof fetch,
  });
  return { agent: a, requests };
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("create_charge refuses SOL and tokens outside the allowlist; any amount is a deposit to the address", async () => {
  const { agent: a, requests } = withApp(() => json(500, {}));
  for (const currency of ["SOL", "BRLA", Keypair.generate().publicKey.toBase58()]) {
    await assert.rejects(() => a.createCharge({ amount: "1", currency }), (e: unknown) => e instanceof ConnectorError && /USDT/.test(e.message) && /deposit/.test(e.message), currency);
  }
  assert.deepEqual(requests, []);
});

test("create_charge fails closed: when the program refuses it, no link and no QR", async () => {
  const refusing = {
    ...devnet,
    getAccountInfo: async (k: PublicKey) =>
      k.equals(walletKey) ? { owner: PROGRAM_ID, data: Buffer.from(walletData), lamports: 1, executable: false } : k.toBase58() === "8iWQ7VxYrkUv471vEoZ664eLwDzWinPiCJpRvcTUA24y" ? { owner: new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"), data: Buffer.from(concat(new Uint8Array(44), Uint8Array.of(6), Uint8Array.of(1), new Uint8Array(36))), lamports: 1, executable: false } : null,
    getLatestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1 }),
    simulateTransaction: async () => ({ value: { err: { InstructionError: [0, { Custom: 6039 }] }, logs: ["Program log: AnchorError occurred. Error Code: InvalidChargeAuthority. Error Number: 6059. Error Message: Not an agent policy or charge session of this wallet."] } }),
    sendRawTransaction: async () => {
      throw new Error("nothing may be sent");
    },
  } as unknown as Connection;
  const { agent: a, requests } = withApp(() => json(500, {}), refusing);
  await assert.rejects(
    () => a.createCharge({ amount: "5", note: "test" }),
    (e: unknown) => e instanceof ConnectorError && /The charge was not created/.test(e.message) && /No payment link or QR code/.test(e.message) && !/solana:/.test(e.message),
  );
  assert.deepEqual(requests, [], "nothing is listed when nothing was created");
});

test("check_payment reads the chain: an old (store-only) charge must be created again; anything else unknown", async () => {
  const reference = Keypair.generate().publicKey.toBase58();
  const old = { v: 2, reference, wallet: walletKey.toBase58(), label: "", message: "", old: { amount: "5000000", mint: "8iWQ7VxYrkUv471vEoZ664eLwDzWinPiCJpRvcTUA24y", decimals: 6, createdAt: 1_800_000_000 } };
  const { agent: a } = withApp((path) => (path === `/api/charges/${reference}` ? json(200, { ok: true, charge: old, state: null }) : json(404, { ok: false })));
  const out = await a.checkPayment(reference);
  assert.match(out.text, /^OLD CHARGE: CREATE IT AGAIN\./);
  assert.deepEqual(out.data, { found: false, state: "old", mustBeCreatedAgain: true });

  const { agent: b } = withApp(() => json(404, { ok: false }));
  const unknown = await b.checkPayment(Keypair.generate().publicKey.toBase58());
  assert.match(unknown.text, /^UNKNOWN CHARGE/);
  assert.equal(unknown.data.found, false);
});
