import { test } from "node:test";
import assert from "node:assert/strict";
import { Connection, Keypair } from "@solana/web3.js";
import { ALLOWED_METHODS, MAX_RPC_BODY_BYTES, checkRpcBody } from "../src/lib/rpc/allowlist.ts";
import { PROGRAM_ID } from "../src/lib/niara.ts";
import { TOKEN_2022_PROGRAM_ID } from "../src/lib/config.ts";
import { payTx } from "./helpers/pay-tx.ts";

const body = (method: string, params: unknown[] = [], id: unknown = 1) => JSON.stringify({ jsonrpc: "2.0", id, method, params });
const refused = (text: string) => {
  const r = checkRpcBody(text);
  assert.equal(r.ok, false);
  return r as Extract<typeof r, { ok: false }>;
};

test("rejects methods that are not listed", () => {
  for (const m of ["simulateTransaction", "requestAirdrop", "getBlock", "getTokenLargestAccounts", "getVoteAccounts", "__proto__", "constructor", "toString"]) {
    const r = refused(body(m, ["x"]));
    assert.equal(r.status, 403, m);
    assert.equal(r.code, "method-not-allowed", m);
  }
});

test("rejects batches, bad JSON, non-objects and a wrong envelope", () => {
  assert.equal(refused(JSON.stringify([JSON.parse(body("getBlockHeight"))])).code, "batch");
  assert.equal(refused("{nope").code, "bad-request");
  assert.equal(refused("42").code, "bad-request");
  assert.equal(refused(JSON.stringify({ jsonrpc: "1.0", id: 1, method: "getBlockHeight" })).code, "bad-request");
  assert.equal(refused(JSON.stringify({ jsonrpc: "2.0", id: { a: 1 }, method: "getBlockHeight" })).code, "bad-request");
  assert.equal(refused(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getBlockHeight", params: "x" })).code, "bad-params");
});

test("rejects bodies over the size limit", () => {
  const big = body("getAccountInfo", ["x".repeat(MAX_RPC_BODY_BYTES)]);
  const r = refused(big);
  assert.equal(r.status, 413);
  assert.equal(r.code, "too-large");
});

test("getProgramAccounts only for niara_wallet and only filtered", () => {
  const filters = [{ dataSize: 109 }];
  assert.equal(checkRpcBody(body("getProgramAccounts", [PROGRAM_ID.toBase58(), { filters }])).ok, true);
  assert.equal(refused(body("getProgramAccounts", [TOKEN_2022_PROGRAM_ID.toBase58(), { filters }])).code, "bad-params");
  assert.equal(refused(body("getProgramAccounts", [PROGRAM_ID.toBase58()])).code, "bad-params");
  assert.equal(refused(body("getProgramAccounts", [PROGRAM_ID.toBase58(), { filters: [] }])).code, "bad-params");
});

test("getSignaturesForAddress needs a bounded limit; account lists are bounded", () => {
  const a = Keypair.generate().publicKey.toBase58();
  assert.equal(checkRpcBody(body("getSignaturesForAddress", [a, { limit: 25 }])).ok, true);
  assert.equal(refused(body("getSignaturesForAddress", [a])).code, "bad-params");
  assert.equal(refused(body("getSignaturesForAddress", [a, { limit: 26 }])).code, "bad-params");
  assert.equal(refused(body("getSignaturesForAddress", [a, { limit: 0 }])).code, "bad-params");
  assert.equal(refused(body("getMultipleAccounts", [Array(9).fill(a)])).code, "bad-params");
  assert.equal(refused(body("getSignatureStatuses", [[]])).code, "bad-params");
});

test("the rebuilt request carries only known fields", () => {
  const r = checkRpcBody(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "getBlockHeight", params: [], extra: "x", url: "http://evil" }));
  assert.deepEqual(r, { ok: true, request: { jsonrpc: "2.0", id: 7, method: "getBlockHeight", params: [] } });
});

test("accepts every request the app's web3.js calls actually send", async () => {
  const sent: string[] = [];
  const conn = new Connection("http://localhost:3000/api/rpc", {
    disableRetryOnRateLimit: true,
    fetch: (async (_url: unknown, init?: RequestInit) => {
      sent.push(String(init?.body));
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: null }), { status: 200 });
    }) as typeof fetch,
  });
  const k = Keypair.generate().publicKey;
  // A charge payment signed by its payer (the hardware and sign-only wallet path).
  const payer = Keypair.generate();
  const pay = await payTx({ payer: payer.publicKey, recipient: k, reference: Keypair.generate().publicKey, amount: 1n });
  pay.sign(payer);
  const signedPayment = pay.serialize();
  const calls = [
    () => conn.getAccountInfo(k),
    () => conn.getMultipleAccountsInfo([k, k]),
    () => conn.getMinimumBalanceForRentExemption(534),
    () => conn.getProgramAccounts(PROGRAM_ID, { filters: [{ dataSize: 109 }, { memcmp: { offset: 8, bytes: k.toBase58() } }] }),
    () => conn.getSignaturesForAddress(k, { limit: 15 }),
    () => conn.getTransaction("5".repeat(88), { maxSupportedTransactionVersion: 0, commitment: "confirmed" }),
    () => conn.getSignatureStatuses(["5".repeat(88)], { searchTransactionHistory: true }),
    () => conn.getBlockHeight(),
    () => conn.sendRawTransaction(signedPayment, { preflightCommitment: "confirmed" }),
  ];
  for (const call of calls) await call().catch(() => {});
  assert.equal(sent.length, calls.length);
  for (const text of sent) {
    const r = checkRpcBody(text);
    assert.equal(r.ok, true, text);
  }
  assert.deepEqual(
    sent.map((t) => (JSON.parse(t) as { method: string }).method).sort(),
    Object.keys(ALLOWED_METHODS).sort(),
  );
});
