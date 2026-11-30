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

// ---- point 3: create_charge fails closed

import { PublicKey } from "@solana/web3.js";
import { DISC } from "../../app/src/lib/accounts.ts";
import { concat } from "../../app/src/lib/bytes.ts";
import { DEVNET_GENESIS_HASH } from "../../app/src/lib/config.ts";
import { PROGRAM_ID } from "../../client/src/index.ts";

const u32 = (n: number) => Uint8Array.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24]);
const walletKey = Keypair.generate().publicKey;
const walletData = concat(DISC.wallet, new Uint8Array(32), u32(1), Uint8Array.of(2), new Uint8Array(32), new Uint8Array(32), new Uint8Array(8), Uint8Array.of(255), Uint8Array.of(1), new Uint8Array(24), u32(0));
/** Devnet, one Niara wallet; any other account is missing. */
const devnet = {
  getGenesisHash: async () => DEVNET_GENESIS_HASH,
  getAccountInfo: async (k: PublicKey) => (k.equals(walletKey) ? { owner: PROGRAM_ID, data: Buffer.from(walletData), lamports: 1, executable: false } : null),
} as unknown as Connection;

function withApp(app: (path: string, body: unknown) => Response | Promise<Response>) {
  const requests: string[] = [];
  const a = new NiaraAgent({
    settings: loadSettings({ NIARA_APP_URL: "http://localhost:3000", NIARA_WALLET: walletKey.toBase58() } as unknown as NodeJS.ProcessEnv),
    keypair: Keypair.generate(),
    connection: devnet,
    fetch: (async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      requests.push(path);
      return app(path, init?.body ? JSON.parse(String(init.body)) : undefined);
    }) as unknown as typeof fetch,
  });
  return { agent: a, requests };
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const nonceOk = () => json(200, { ok: true, nonce: "A".repeat(43), chainTag: "solana:devnet" });

test("create_charge fails closed: no link and no QR when the charge cannot be registered", async () => {
  const cases: [string, (path: string) => Response | Promise<Response>, RegExp][] = [
    ["app unreachable", () => Promise.reject(new TypeError("fetch failed")), /could not be reached/],
    ["nonce refused", () => json(503, { ok: false, error: "The charges service could not answer; try again" }), /did not answer/],
    ["agent not active", (p) => (p.endsWith("/nonce") ? nonceOk() : json(400, { ok: false, code: "refused", error: "this agent is revoked" })), /refused it \(this agent is revoked\)/],
    ["signature refused", (p) => (p.endsWith("/nonce") ? nonceOk() : json(400, { ok: false, code: "refused", error: "the agent's signature is not valid" })), /signature is not valid/],
  ];
  for (const [what, app, why] of cases) {
    const { agent: a, requests } = withApp(app);
    await assert.rejects(
      () => a.createCharge({ amount: "5", note: "test" }),
      (e: unknown) => e instanceof ConnectorError && /The charge was not created/.test(e.message) && why.test(e.message) && /No payment link or QR code/.test(e.message) && !/solana:/.test(e.message),
      what,
    );
    assert.ok(requests.includes("/api/charges/nonce"), what);
  }
});

test("create_charge signs the registration with the agent key and the signer's time before returning the link", async () => {
  let sent: Record<string, unknown> | null = null;
  const { agent: a } = withApp((p, body) => {
    if (p.endsWith("/nonce")) return nonceOk();
    sent = body as Record<string, unknown>;
    return json(200, { ok: true, charge: {} });
  });
  // The USDT account lookup after registration has no account here: the result carries a warning, not an error.
  const out = await a.createCharge({ amount: "0.5", mint: "SOL" });
  assert.ok(sent);
  const s = sent as Record<string, any>;
  assert.equal(s.wallet, walletKey.toBase58());
  assert.equal(s.fields.amount, "500000000");
  assert.equal(s.fields.mint, null);
  assert.equal(s.proof.kind, "agent");
  assert.ok(Math.abs(s.at - Date.now() / 1000) < 60);
  assert.equal(out.data.registered, true);
  assert.equal(out.data.reference, s.fields.reference);
  assert.match(String(out.data.chargeLink), /\/c\//);
});

// ---- phase 1, item 2: a record with no proof is never payable

test("check_payment says a charge with no proof must be created again, and looks up no payment", async () => {
  const reference = Keypair.generate().publicKey.toBase58();
  const unsigned = { v: 1, reference, wallet: walletKey.toBase58(), amount: "5000000", mint: "8iWQ7VxYrkUv471vEoZ664eLwDzWinPiCJpRvcTUA24y", decimals: 6, label: "", message: "", createdAt: 1_800_000_000, created: null, revokedAt: null, revocation: null, status: "open" };
  const { agent: a, requests } = withApp((path) => (path === `/api/charges/${reference}` ? json(200, { ok: true, charge: unsigned }) : json(404, { ok: false })));
  // `devnet` has no getSignaturesForAddress: a payment lookup would throw.
  const out = await a.checkPayment(reference);
  assert.match(out.text, /^THIS CHARGE MUST BE CREATED AGAIN\./);
  assert.deepEqual(out.data, { found: false, mustBeCreatedAgain: true });
  assert.deepEqual(requests, [`/api/charges/${reference}`]);
});
