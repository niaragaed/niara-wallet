// On-chain charges (docs/program-v2-spec.md §15.6): the status reader, the list index, the list
// session opened by the on-chain session key, and the session delegation contacts and agent names
// are signed with.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { Keypair, PublicKey, type Connection, type VersionedTransactionResponse } from "@solana/web3.js";
import { DISC } from "../src/lib/accounts.ts";
import { base58Encode, concat, fromBase64Url, hex, toBase64Url } from "../src/lib/bytes.ts";
import { CHARGE_OLD, CHARGE_SESSION_TTL_SEC, chargeChallenge, delegationMessage, listProofMessage, publicView, validateLabel, type OldChargeRecord } from "../src/lib/charges.ts";
import { chargeState, labelHash, labelMatches, stateJson } from "../src/lib/charge-chain.ts";
import { verifyDelegation, parseDelegation } from "../src/lib/charge-verify.ts";
import { chargeBlock } from "../src/lib/approval-gate.ts";
import { DEVNET_CHAIN_TAG, PROGRAM_ID, base64url, chargePda, chargeSessionPda, compressP256, deviceHistoryPda, executePayloadPreimage } from "../src/lib/niara.ts";
import { insertCharge } from "../src/lib/server/charge-store.ts";
import { readCookie, sessionKey, signSession, verifySession } from "../src/lib/server/charge-session.ts";
import { guard, listFor, nonceFor, openSession, publicCharge, registerCharge, removeCharge } from "../src/lib/server/charges-api.ts";
import { generateSessionKey, signWithSessionKey } from "../src/lib/charge-session-key.ts";

// No Upstash variables in the unit tests: the in-memory store is used.
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.KV_REST_API_URL;

// ---- a wallet with one software passkey, as the chain would show it
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const jwk = publicKey.export({ format: "jwk" });
const passkey = new Uint8Array([Buffer.from(jwk.y!, "base64url")[31]! & 1 ? 3 : 2, ...Buffer.from(jwk.x!, "base64url")]);
const otherDevice = new Uint8Array(33).fill(3);
const wallet = Keypair.generate().publicKey;
const USDT = new PublicKey("8iWQ7VxYrkUv471vEoZ664eLwDzWinPiCJpRvcTUA24y");
const NOW = 1_800_000_000;

const u32 = (n: number) => Uint8Array.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24]);
const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigInt64(0, n, true);
  return b;
};
const walletData = concat(DISC.wallet, new Uint8Array(32), u32(1), passkey, new Uint8Array(32), u64(0n), Uint8Array.of(255), Uint8Array.of(1), u64(0n), new Uint8Array(64), u32(0)); // threshold, SOL allowance, its 24-hour window (W7j), no mint allowances

const chargeData = (p: { reference: PublicKey; amount: bigint; label: Uint8Array; creatorKind?: number; rentPayer?: PublicKey }) =>
  concat(
    DISC.charge,
    Uint8Array.of(1),
    wallet.toBytes(),
    USDT.toBytes(),
    u64(p.amount),
    p.reference.toBytes(),
    p.label,
    u64(BigInt(NOW - 60)),
    Uint8Array.of(p.creatorKind ?? 2),
    Keypair.generate().publicKey.toBytes(),
    (p.rentPayer ?? wallet).toBytes(),
    Uint8Array.of(254),
  );
const sessionData = (key: Uint8Array, expiresAt: number, device = passkey) =>
  concat(DISC.chargeSession, wallet.toBytes(), key, device, u64(BigInt(expiresAt)), u64(0n), wallet.toBytes(), Uint8Array.of(255));

/** A fake chain: accounts by address, and transactions by reference (newest first). */
function chain(accounts: Map<string, Uint8Array> = new Map(), history: { signature: string; err?: unknown; tx: VersionedTransactionResponse | null }[] = []): Connection {
  return {
    async getAccountInfo(key: PublicKey) {
      if (key.equals(wallet)) return { owner: PROGRAM_ID, data: Buffer.from(walletData), lamports: 1, executable: false };
      const d = accounts.get(key.toBase58());
      return d ? { owner: PROGRAM_ID, data: Buffer.from(d), lamports: 1, executable: false } : null;
    },
    async getSignaturesForAddress() {
      return history.map((h) => ({ signature: h.signature, err: h.err ?? null }));
    },
    async getTransaction(signature: string) {
      return history.find((h) => h.signature === signature)?.tx ?? null;
    },
  } as unknown as Connection;
}

const eventHead = (reference: PublicKey, amount: bigint, label: Uint8Array) =>
  concat(chargePda(wallet, reference).toBytes(), wallet.toBytes(), reference.toBytes(), USDT.toBytes(), u64(amount), label);
const paidEvent = (reference: PublicKey, amount: bigint, label: Uint8Array, payer: PublicKey) =>
  concat(DISC.chargePaid, eventHead(reference, amount, label), payer.toBytes(), Keypair.generate().publicKey.toBytes(), Keypair.generate().publicKey.toBytes(), Uint8Array.of(0), u64(BigInt(NOW - 60)), u64(BigInt(NOW)));
const revokedEvent = (reference: PublicKey, amount: bigint, label: Uint8Array) =>
  concat(DISC.chargeRevoked, eventHead(reference, amount, label), Uint8Array.of(2), Keypair.generate().publicKey.toBytes(), u64(BigInt(NOW)));

/** A transaction whose event is carried by an emit_cpi! self-invocation, or logged with emit!. */
function txWith(event: Uint8Array, how: "cpi" | "log", err: unknown = null): VersionedTransactionResponse {
  const payer = Keypair.generate().publicKey;
  return {
    slot: 1,
    blockTime: NOW,
    transaction: { message: { staticAccountKeys: [payer, PROGRAM_ID] }, signatures: [] },
    meta: {
      err,
      fee: 5000,
      preBalances: [0, 0],
      postBalances: [0, 0],
      loadedAddresses: { writable: [], readonly: [] },
      innerInstructions: how === "cpi" ? [{ index: 0, instructions: [{ programIdIndex: 1, accounts: [], data: base58Encode(concat(DISC.eventIxTag, event)) }] }] : [],
      logMessages:
        how === "log"
          ? [`Program ${PROGRAM_ID.toBase58()} invoke [1]`, `Program data: ${Buffer.from(event).toString("base64")}`, `Program ${PROGRAM_ID.toBase58()} success`]
          : [],
    },
  } as unknown as VersionedTransactionResponse;
}

async function passkeyProof(message: Uint8Array) {
  const clientDataJSON = Buffer.from(`{"type":"webauthn.get","challenge":"${base64url(await chargeChallenge(message))}","origin":"http://localhost:3000","crossOrigin":false}`);
  const authenticatorData = Buffer.concat([createHash("sha256").update("localhost").digest(), Buffer.from([0x05]), Buffer.alloc(4)]);
  const sig = sign("sha256", Buffer.concat([authenticatorData, createHash("sha256").update(clientDataJSON).digest()]), { key: privateKey, dsaEncoding: "der" });
  return { kind: "passkey" as const, passkey: hex(passkey), authenticatorData: toBase64Url(authenticatorData), clientDataJSON: toBase64Url(clientDataJSON), signature: toBase64Url(sig) };
}
const nonce = async () => (await nonceFor({ wallet: wallet.toBase58() })).body.nonce as string;
const deps = (c: Connection = chain()) => ({ connection: c, nowSec: NOW });

// ================================================================== label hash and status

test("the label hash binds the label, the message and where one ends", async () => {
  const h = await labelHash("maria", "Lunch");
  assert.equal(h.length, 32);
  assert.ok(await labelMatches(h, "maria", "Lunch"));
  assert.ok(!(await labelMatches(h, "maria", "Lunch ")));
  assert.ok(!(await labelMatches(await labelHash("ab", "c"), "a", "bc")), "length prefixes keep the boundary");
  assert.deepEqual(validateLabel({ label: "  maria ", message: undefined }), { label: "maria", message: "" });
  assert.throws(() => validateLabel({ label: "x\u0000y" }), /control characters/);
});

test("status from the chain: the account = open; closed = the newest ChargePaid or ChargeRevoked of that charge", async () => {
  const label = await labelHash("maria", "Lunch");
  const reference = Keypair.generate().publicKey;
  const open = chain(new Map([[chargePda(wallet, reference).toBase58(), chargeData({ reference, amount: 12_500_000n, label })]]));
  const s = await chargeState(open, wallet, reference);
  assert.equal(s.state, "open");
  assert.equal(s.state === "open" && s.amount, 12_500_000n);
  assert.equal(stateJson(s).at, NOW - 60);

  const payer = Keypair.generate().publicKey;
  const paid = await chargeState(chain(new Map(), [{ signature: "paid1", tx: txWith(paidEvent(reference, 12_500_000n, label, payer), "cpi") }]), wallet, reference);
  assert.equal(paid.state, "paid");
  assert.ok(paid.state === "paid" && paid.payer.equals(payer) && paid.signature === "paid1");

  const revoked = await chargeState(chain(new Map(), [{ signature: "rev1", tx: txWith(revokedEvent(reference, 12_500_000n, label), "log") }]), wallet, reference);
  assert.equal(revoked.state, "revoked", "emit! inside execute is read from the logs");

  // A failed transaction, another charge's event, or a transaction with no event do not count.
  const other = Keypair.generate().publicKey;
  const noise = [
    { signature: "failed", err: { InstructionError: [0, "Custom"] }, tx: txWith(paidEvent(reference, 12_500_000n, label, payer), "cpi", { InstructionError: [0, "Custom"] }) },
    { signature: "other", tx: txWith(paidEvent(other, 1n, label, payer), "cpi") },
  ];
  assert.equal((await chargeState(chain(new Map(), noise), wallet, reference)).state, "none");
  // Not readable yet: never decide on partial data.
  await assert.rejects(chargeState(chain(new Map(), [{ signature: "late", tx: null }]), wallet, reference), /not available yet/);
});

// ================================================================== the list index

test("a charge is listed only when it is open on-chain with exactly that label and message", async () => {
  const reference = Keypair.generate().publicKey;
  const label = await labelHash("maria", "Lunch");
  const onChain = chain(new Map([[chargePda(wallet, reference).toBase58(), chargeData({ reference, amount: 1n, label })]]));
  const body = { wallet: wallet.toBase58(), reference: reference.toBase58(), label: "maria", message: "Lunch" };

  assert.equal((await guard(() => registerCharge(deps(), body))).body.code, "not-on-chain");
  assert.equal((await guard(() => registerCharge(deps(onChain), { ...body, message: "Dinner" }))).body.code, "label-mismatch");
  const r = await guard(() => registerCharge(deps(onChain), body));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.ownerWallet, undefined, "listing opens no session");
  assert.equal((await guard(() => registerCharge(deps(onChain), body))).status, 200, "a retried write is fine");
  const list = (await listFor(wallet.toBase58())).body.charges as { reference: string; v: number }[];
  assert.ok(list.some((c) => c.reference === reference.toBase58() && c.v === 3));

  const pub = await guard(() => publicCharge(deps(onChain), reference.toBase58()));
  assert.equal((pub.body.state as { state: string }).state, "open");
  assert.equal((pub.body.charge as { label: string }).label, "maria");
});

test("removing hides a closed or old charge; an open one must be revoked first", async () => {
  const reference = Keypair.generate().publicKey;
  const label = await labelHash("", "");
  const pda = chargePda(wallet, reference).toBase58();
  const accounts = new Map([[pda, chargeData({ reference, amount: 5n, label })]]);
  const c = chain(accounts);
  assert.equal((await guard(() => registerCharge(deps(c), { wallet: wallet.toBase58(), reference: reference.toBase58() }))).status, 200);
  assert.equal((await guard(() => removeCharge(deps(c), wallet.toBase58(), reference.toBase58()))).body.code, "still-open");
  assert.equal((await guard(() => removeCharge(deps(c), Keypair.generate().publicKey.toBase58(), reference.toBase58()))).status, 403);
  accounts.delete(pda); // paid or revoked on-chain
  const r = await guard(() => removeCharge(deps(c), wallet.toBase58(), reference.toBase58()));
  assert.equal(r.status, 200);
  assert.equal((r.body.charge as { deletedAt: number }).deletedAt, NOW);
});

test("an old (store-only) charge is shown as old and never as payable", async () => {
  const old: OldChargeRecord = { v: 2, reference: Keypair.generate().publicKey.toBase58(), wallet: wallet.toBase58(), amount: "100", mint: USDT.toBase58(), decimals: 6, label: "maria", message: "", createdAt: NOW - 86_400, deletedAt: null };
  assert.ok(await insertCharge(old));
  const pub = await guard(() => publicCharge(deps(), old.reference));
  assert.equal(pub.body.state, null);
  assert.deepEqual((pub.body.charge as ReturnType<typeof publicView>).old, { amount: "100", mint: USDT.toBase58(), decimals: 6, createdAt: NOW - 86_400 });
  assert.equal(CHARGE_OLD.en, "Old charge: create it again");
  assert.equal(chargeBlock({ kind: "old-charge" }), "old-charge", "Pay keeps the button off");
  assert.equal(chargeBlock({ kind: "record-invalid" }), "record-invalid");
  assert.equal(chargeBlock({ kind: "cancelled" }), "cancelled");
  assert.equal(chargeBlock({ kind: "charge", rentPayer: wallet }), null, "an open, matching charge is payable");
  // Removable from the list at once.
  assert.equal((await guard(() => removeCharge(deps(), wallet.toBase58(), old.reference))).status, 200);
});

// ================================================================== the list session

test("session cookies: signed, 12 hours, and no key in production without CHARGES_SESSION_SECRET", () => {
  assert.equal(sessionKey({} as unknown as NodeJS.ProcessEnv), null);
  assert.equal(sessionKey({ CHARGES_SESSION_SECRET: "short" } as unknown as NodeJS.ProcessEnv), null);
  assert.ok(sessionKey({ NIARA_ALLOW_LOCAL_VALIDATOR: "1" } as unknown as NodeJS.ProcessEnv), "local validator only: a random per-process key");
  const key = sessionKey({ CHARGES_SESSION_SECRET: "x".repeat(40) } as unknown as NodeJS.ProcessEnv)!;
  const c = signSession(key, wallet.toBase58(), NOW);
  assert.equal(verifySession(key, c, NOW + 60), wallet.toBase58());
  assert.equal(verifySession(key, c, NOW + 12 * 3600 + 1), null, "expired");
  assert.equal(verifySession(key, c.slice(0, -2) + "AA", NOW), null, "tampered");
  assert.equal(readCookie(`a=1; niara_charges=${c}; b=2`), c);
});

async function sessionChain(key: Uint8Array, expiresAt: number, device = passkey) {
  return chain(new Map([[(await chargeSessionPda(wallet, compressP256(key))).toBase58(), sessionData(compressP256(key), expiresAt, device)]]));
}
async function listProof(k: { privateKey: CryptoKey }, n: string) {
  return toBase64Url(await signWithSessionKey(k.privateKey, listProofMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, nonce: n })));
}

test("the list opens with the on-chain session key: proof of the key, a live session, its device still on the wallet", async () => {
  const k = await generateSessionKey();
  const compressed = hex(compressP256(k.publicKey));
  const expiresAt = NOW + 3600;
  const c = await sessionChain(k.publicKey, expiresAt);
  const open = async (conn: Connection, over: Record<string, unknown> = {}) => {
    const n = await nonce();
    const signature = await listProof(k, n);
    return guard(() => openSession(deps(conn), { wallet: wallet.toBase58(), sessionKey: compressed, nonce: n, signature, ...over }));
  };
  const r = await open(c);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.ownerWallet, wallet.toBase58());
  assert.equal(r.sessionExpiresAt, expiresAt, "the cookie ends with the on-chain session");

  // The same signature cannot be replayed: the nonce is single use.
  const n = await nonce();
  const sig = await listProof(k, n);
  assert.equal((await guard(() => openSession(deps(c), { wallet: wallet.toBase58(), sessionKey: compressed, nonce: n, signature: sig }))).status, 200);
  assert.match(String((await guard(() => openSession(deps(c), { wallet: wallet.toBase58(), sessionKey: compressed, nonce: n, signature: sig }))).body.error), /already used/);

  // Another key's signature, an unregistered key, an expired session, a removed device.
  const stranger = await generateSessionKey();
  const n2 = await nonce();
  const strangerSig = await listProof(stranger, n2);
  assert.match(String((await guard(() => openSession(deps(c), { wallet: wallet.toBase58(), sessionKey: compressed, nonce: n2, signature: strangerSig }))).body.error), /not valid/);
  assert.match(String((await open(chain())).body.error), /not registered on-chain/);
  assert.match(String((await open(await sessionChain(k.publicKey, NOW - 1))).body.error), /ended/);
  assert.match(String((await open(await sessionChain(k.publicKey, expiresAt, otherDevice))).body.error), /no longer on the wallet/);
});

// ================================================================== the delegation contacts and agent names use

test("the session delegation is the execute that registered the key on-chain, checked like a passkey assertion", async () => {
  const k = await generateSessionKey();
  const expiresAt = NOW + CHARGE_SESSION_TTL_SEC;
  const action = { kind: "openChargeSession" as const, sessionKey: compressP256(k.publicKey), expiresAt: BigInt(expiresAt) };
  const preimage = executePayloadPreimage(DEVNET_CHAIN_TAG, wallet, action, 7n, BigInt(NOW + 300));
  const d = parseDelegation({ v: 2, sessionKey: hex(k.publicKey), expiresAt, walletNonce: "7", txExpiresAt: NOW + 300, proof: await passkeyProof(preimage) });
  assert.equal(await verifyDelegation(chain(), wallet, d, NOW), hex(passkey));
  // Any field changed: the assertion no longer matches.
  for (const bad of [{ ...d, expiresAt: expiresAt + 1 }, { ...d, walletNonce: "8" }, { ...d, txExpiresAt: NOW + 301 }]) {
    await assert.rejects(verifyDelegation(chain(), wallet, bad, NOW), /passkey approval refused/);
  }
  // The older off-chain delegation (v1) still verifies, for records signed with it.
  const n = await nonce();
  const v1 = delegationMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, sessionKey: k.publicKey, expiresAt, nonce: n });
  const old = parseDelegation({ sessionKey: hex(k.publicKey), expiresAt, nonce: n, message: toBase64Url(v1), proof: await passkeyProof(v1) });
  assert.equal(await verifyDelegation(chain(), wallet, old, NOW), hex(passkey));
  assert.equal(fromBase64Url(toBase64Url(v1)).length, v1.length);
});

// ================================================================== device history (spec §7)

/** The wallet after `passkey` was removed (only otherDevice left), and its on-chain device history. */
function chainAfterRemoval(addedAt: number, removedAt: number): Connection {
  const now = concat(DISC.wallet, new Uint8Array(32), u32(1), otherDevice, new Uint8Array(32), u64(0n), Uint8Array.of(255), Uint8Array.of(1), u64(0n), new Uint8Array(64), u32(0)); // threshold, SOL allowance, its 24-hour window (W7j), no mint allowances
  const entry = (k: Uint8Array, a: number, r: number) => concat(k, u64(BigInt(a)), u64(BigInt(r)));
  const history = concat(DISC.deviceHistory, Uint8Array.of(1), wallet.toBytes(), Uint8Array.of(255), u32(2), entry(passkey, addedAt, removedAt), entry(otherDevice, 0, 0));
  return {
    async getAccountInfo(key: PublicKey) {
      if (key.equals(wallet)) return { owner: PROGRAM_ID, data: Buffer.from(now), lamports: 1, executable: false };
      if (key.equals(deviceHistoryPda(wallet))) return { owner: PROGRAM_ID, data: Buffer.from(history), lamports: 1, executable: false };
      return null;
    },
  } as unknown as Connection;
}

test("a record signed by a device before its removal still verifies, even when it was removed outside the app", async () => {
  const k = await generateSessionKey();
  const expiresAt = NOW + CHARGE_SESSION_TTL_SEC;
  const action = { kind: "openChargeSession" as const, sessionKey: compressP256(k.publicKey), expiresAt: BigInt(expiresAt) };
  const preimage = executePayloadPreimage(DEVNET_CHAIN_TAG, wallet, action, 7n, BigInt(NOW + 300));
  const d = parseDelegation({ v: 2, sessionKey: hex(k.publicKey), expiresAt, walletNonce: "7", txExpiresAt: NOW + 300, proof: await passkeyProof(preimage) });
  const c = chainAfterRemoval(NOW - 1000, NOW + 100);
  // Before the removal (chain clock): verifies although the key is no longer on the wallet.
  assert.equal(await verifyDelegation(c, wallet, d, NOW), hex(passkey));
  assert.equal(await verifyDelegation(c, wallet, d, NOW + 99), hex(passkey));
  // A record claiming a time at or after the removal: refused (a back-dated device cannot sign "later").
  await assert.rejects(verifyDelegation(c, wallet, d, NOW + 100), /after its device was removed/);
  await assert.rejects(verifyDelegation(c, wallet, d, NOW + 5000), /after its device was removed/);
  // Before the device was added: refused.
  await assert.rejects(verifyDelegation(chainAfterRemoval(NOW + 50, NOW + 100), wallet, d, NOW), /before its device was added/);
  // Without a history the removed key is simply not a device.
  const bare = { async getAccountInfo(key: PublicKey) { return key.equals(wallet) ? (await c.getAccountInfo(wallet)) : null; } } as unknown as Connection;
  await assert.rejects(verifyDelegation(bare, wallet, d, NOW), /not a device of the wallet/);
});
