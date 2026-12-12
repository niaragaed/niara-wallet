// W7e task B: per-wallet limits are the main limit for owner-signed writes, counted only once the
// owner's signature verified; per-IP limits are a high ceiling; on Vercel the client address comes
// from x-forwarded-for only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import { clientIp } from "../src/lib/server/env.ts";
import { IP_CEILING, OWNER_WRITES_PER_WALLET, RELAY_PER_WALLET, WalletRateLimited, countOwnerWrite } from "../src/lib/server/limits.ts";
import { guard, openSession } from "../src/lib/server/charges-api.ts";

// No Upstash variables in the unit tests: the in-memory counters are used.
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.KV_REST_API_URL;

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");

test("on Vercel the address is x-forwarded-for's first entry; a client's x-real-ip is ignored", () => {
  const h = new Headers({ "x-real-ip": "203.0.113.9", "x-forwarded-for": "198.51.100.7" });
  assert.equal(clientIp(h, true), "198.51.100.7");
  assert.equal(clientIp(new Headers({ "x-real-ip": "203.0.113.9" }), true), "unknown");
  assert.equal(clientIp(new Headers({ "x-forwarded-for": "198.51.100.7, 10.0.0.1" }), true), "198.51.100.7");
});

test("off Vercel (next dev, the local e2e) x-real-ip first, then x-forwarded-for", () => {
  assert.equal(clientIp(new Headers({ "x-real-ip": "203.0.113.9", "x-forwarded-for": "198.51.100.7" }), false), "203.0.113.9");
  assert.equal(clientIp(new Headers({ "x-forwarded-for": "198.51.100.7" }), false), "198.51.100.7");
  assert.equal(clientIp(new Headers(), false), "unknown");
});

test("per-IP limits are ceilings well above one user; per-wallet limits are the tighter, main ones", () => {
  for (const c of Object.values(IP_CEILING)) assert.ok(c.max >= 300 && c.windowSec === 600, "about one request a second per address, or more");
  assert.ok(OWNER_WRITES_PER_WALLET.max < IP_CEILING.chargesWrite.max);
  assert.ok(RELAY_PER_WALLET.max < IP_CEILING.relay.max);
});

test("a wallet's owner-write budget: 60 per 10 minutes, then 429", async () => {
  const wallet = Keypair.generate().publicKey.toBase58();
  for (let i = 0; i < OWNER_WRITES_PER_WALLET.max; i++) await countOwnerWrite(wallet);
  await assert.rejects(countOwnerWrite(wallet), WalletRateLimited);
  const other = Keypair.generate().publicKey.toBase58();
  await countOwnerWrite(other); // per wallet, not shared
});

test("a request that only names a wallet does not use up that wallet's budget", async () => {
  const victim = Keypair.generate().publicKey.toBase58();
  const deps = { connection: null as never, nowSec: Math.floor(Date.now() / 1000) };
  // 200 forged list-session writes naming the victim: well-formed, but no valid nonce or signature,
  // so refused, and never counted against the victim.
  const sessionKey = `02${"11".repeat(32)}`;
  const signature = "A".repeat(86);
  for (let i = 0; i < 200; i++) {
    const r = await guard(() => openSession(deps, { wallet: victim, sessionKey, signature, nonce: Buffer.alloc(32, i + 1).toString("base64url") }));
    assert.equal(r.status, 400);
    assert.match((r.body as { error: string }).error, /already used or has expired/);
  }
  // The owner's own writes still have the whole budget.
  for (let i = 0; i < OWNER_WRITES_PER_WALLET.max; i++) await countOwnerWrite(victim);
  await assert.rejects(countOwnerWrite(victim), WalletRateLimited);
});

test("the guard answers a wallet over its budget with 429", async () => {
  const r = await guard(() => Promise.reject(new WalletRateLimited()));
  assert.equal(r.status, 429);
  assert.equal((r.body as { code: string }).code, "rate-limited");
});

test("where the wallet is counted: after the owner proof, after the relay simulation; never on a named wallet before", () => {
  const http = src("lib/server/charges-http.ts");
  assert.doesNotMatch(http, /charges:wallet/);
  assert.match(http, /IP_CEILING\.chargesWrite/);
  const vault = src("lib/server/contacts-vault-api.ts");
  assert.match(vault, /const signer = await verifyWriteProof\([^)]*\);\s*\/\/[^\n]*\n\s*await countOwnerWrite\(wallet\.toBase58\(\)\);/);
  const api = src("lib/server/charges-api.ts");
  assert.match(api, /await verifyWriteProof\(deps\.connection, wallet, message, proof, \{ allowAgent: false, allowSession: true, activeAt: at \}\);\s*await countOwnerWrite\(wallet\.toBase58\(\)\);/);
  const relay = src("app/api/relay/route.ts");
  assert.match(relay, /simulateAndSend\(relayer, instructions, MAX_SPEND_LAMPORTS, async \(\) => \{[\s\S]*?hit\(\[walletLimit\]\)/);
  assert.doesNotMatch(relay, /name: "relay:wallet", key: wallet, max:/);
  const send = src("lib/server/send.ts");
  assert.match(send, /await beforeSend\?\.\(\);\s*const signature = await connection\.sendRawTransaction/);
});
