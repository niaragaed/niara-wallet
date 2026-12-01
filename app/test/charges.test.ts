import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519";
import { DISC } from "../src/lib/accounts.ts";
import { concat, hex, toBase64Url } from "../src/lib/bytes.ts";
import { CHARGE_SESSION_TTL_SEC, CHARGE_UNSIGNED, ChargeError, chargeChallenge, chargeMessage, delegationMessage, chargeStatus, finalFor, validateFields, type ChargeFields, type ChargeRecord } from "../src/lib/charges.ts";
import { checkRecord, recordBlock, verifiedStatus } from "../src/lib/charge-verify.ts";
import { chargeBlock } from "../src/lib/approval-gate.ts";
import { DEVNET_CHAIN_TAG, PROGRAM_ID, agentPda, base64url } from "../src/lib/niara.ts";
import { consumeNonce, issueNonce } from "../src/lib/server/charge-store.ts";
import { readCookie, sessionKey, signSession, verifySession } from "../src/lib/server/charge-session.ts";
import { changeCharge, createCharge, guard, listFor, nonceFor, openSession, publicCharge } from "../src/lib/server/charges-api.ts";

// No Upstash variables in the unit tests: the in-memory store is used.
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.KV_REST_API_URL;

// ---- a wallet with one software passkey, and an agent, as the chain would show them
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const jwk = publicKey.export({ format: "jwk" });
const passkey = new Uint8Array([Buffer.from(jwk.y!, "base64url")[31]! & 1 ? 3 : 2, ...Buffer.from(jwk.x!, "base64url")]);
const wallet = Keypair.generate().publicKey;
const agent = Keypair.generate();
const NOW = 1_800_000_000;

const u32 = (n: number) => Uint8Array.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24]);
const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigInt64(0, n, true);
  return b;
};
const walletData = concat(DISC.wallet, new Uint8Array(32), u32(1), passkey, new Uint8Array(32), u64(0n), Uint8Array.of(255), Uint8Array.of(1), u64(0n), u64(0n), u64(0n), u32(0));
const policyData = (expiresAt: bigint, revoked: boolean) => concat(DISC.agentPolicy, wallet.toBytes(), agent.publicKey.toBytes(), u64(expiresAt), Uint8Array.of(revoked ? 1 : 0), u64(0n), u32(0), u32(0));
function chain(policy: Uint8Array | null): Connection {
  return {
    async getAccountInfo(key: PublicKey) {
      if (key.equals(wallet)) return { owner: PROGRAM_ID, data: Buffer.from(walletData), lamports: 1, executable: false };
      if (policy && key.equals(agentPda(wallet, agent.publicKey))) return { owner: PROGRAM_ID, data: Buffer.from(policy), lamports: 1, executable: false };
      return null;
    },
  } as unknown as Connection;
}

async function passkeyProof(message: Uint8Array, origin = "http://localhost:3000") {
  const clientDataJSON = Buffer.from(`{"type":"webauthn.get","challenge":"${base64url(await chargeChallenge(message))}","origin":"${origin}","crossOrigin":false}`);
  const authenticatorData = Buffer.concat([createHash("sha256").update("localhost").digest(), Buffer.from([0x05]), Buffer.alloc(4)]);
  const sig = sign("sha256", Buffer.concat([authenticatorData, createHash("sha256").update(clientDataJSON).digest()]), { key: privateKey, dsaEncoding: "der" });
  return { kind: "passkey", passkey: hex(passkey), authenticatorData: toBase64Url(authenticatorData), clientDataJSON: toBase64Url(clientDataJSON), signature: toBase64Url(sig) };
}
const agentProof = (message: Uint8Array, key = agent, signer = key) => ({ kind: "agent", agent: key.publicKey.toBase58(), signature: toBase64Url(ed25519.sign(message, signer.secretKey.subarray(0, 32))) });

const fields = (over: Partial<ChargeFields> = {}): ChargeFields => ({
  reference: Keypair.generate().publicKey.toBase58(),
  amount: "12500000",
  mint: "8iWQ7VxYrkUv471vEoZ664eLwDzWinPiCJpRvcTUA24y",
  decimals: 6,
  label: "maria",
  message: "Lunch",
  ...over,
});
const deps = (policy: Uint8Array | null = policyData(BigInt(NOW + 3600), false)) => ({ connection: chain(policy), nowSec: NOW });
const nonce = async () => (await nonceFor({ wallet: wallet.toBase58() })).body.nonce as string;

test("the signed message binds every field, the action, the wallet, the chain tag, the time and the nonce", async () => {
  const n = await nonce();
  const base = { chainTag: DEVNET_CHAIN_TAG, wallet, at: NOW, action: "create" as const, fields: fields({ reference: wallet.toBase58() }), nonce: n };
  const m = chargeMessage(base);
  assert.deepEqual(chargeMessage(base), m, "deterministic");
  for (const other of [
    { ...base, fields: { ...base.fields, amount: "12500001" } },
    { ...base, fields: { ...base.fields, label: "mariA" } },
    { ...base, fields: { ...base.fields, message: "" } },
    { ...base, fields: { ...base.fields, mint: null, decimals: 9 } },
    { ...base, chainTag: "solana:mainnet" },
    { ...base, wallet: Keypair.generate().publicKey },
    { ...base, at: NOW + 1 },
  ]) {
    assert.notDeepEqual(chargeMessage(other), m);
  }
  assert.notDeepEqual(chargeMessage({ ...base, action: "revoke", reference: base.fields.reference }), chargeMessage({ ...base, action: "delete", reference: base.fields.reference }));
  assert.ok(new TextDecoder().decode(m).startsWith("niara-wallet:charges:v2"));
});

test("fields are validated as the server stores them", () => {
  assert.deepEqual(validateFields(fields({ label: "  maria  " })).label, "maria");
  for (const bad of [{ amount: "0" }, { amount: "1.5" }, { amount: "-1" }, { mint: "nope" }, { decimals: 19 }, { mint: null, decimals: 6 }, { label: "x".repeat(81) }, { message: "a\nb" }, { reference: "short" }]) {
    assert.throws(() => validateFields(fields(bad as Partial<ChargeFields>)), ChargeError, JSON.stringify(bad));
  }
});

test("a charge with no amount, or an amount of zero or less, is rejected by the registry", async () => {
  for (const amount of [undefined, null, "", "0", "00", "-5"]) {
    assert.throws(() => validateFields({ ...fields(), amount }), ChargeError, String(amount));
  }
  const f = { ...fields(), amount: undefined };
  const n = await nonce();
  const r = await guard(() => createCharge(deps(), { wallet: wallet.toBase58(), at: NOW, nonce: n, fields: f, proof: { kind: "agent", agent: agent.publicKey.toBase58(), signature: "A".repeat(86) } }));
  assert.equal(r.status, 400);
  assert.match(String(r.body.error), /fixed amount/);
});

test("nonces are single use and bound to their wallet", async () => {
  const n = await issueNonce(wallet.toBase58());
  assert.equal(await consumeNonce(n, Keypair.generate().publicKey.toBase58()), false, "another wallet");
  const m = await issueNonce(wallet.toBase58());
  assert.equal(await consumeNonce(m, wallet.toBase58()), true);
  assert.equal(await consumeNonce(m, wallet.toBase58()), false, "second use");
});

test("the owner creates a charge with one passkey; the record has no expiry", async () => {
  const f = fields();
  const n = await nonce();
  const proof = await passkeyProof(chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at: NOW, action: "create", fields: f, nonce: n }));
  const r = await guard(() => createCharge(deps(), { wallet: wallet.toBase58(), at: NOW, nonce: n, fields: f, proof }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.ownerWallet, wallet.toBase58(), "a passkey write also opens the session");
  const pub = await publicCharge(f.reference);
  assert.equal((pub.body.charge as { status: string }).status, "open");
  assert.equal("expiresAt" in (pub.body.charge as object), false);
  // The same nonce cannot be used twice, and the same reference cannot be registered twice.
  const again = await guard(() => createCharge(deps(), { wallet: wallet.toBase58(), at: NOW, nonce: n, fields: f, proof }));
  assert.equal(again.status, 400);
});

test("a passkey approval for other fields, from another site, or by a key that is not a device of the wallet is refused", async () => {
  const f = fields();
  const n1 = await nonce();
  const forOther = await passkeyProof(chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at: NOW, action: "create", fields: { ...f, amount: "1" }, nonce: n1 }));
  assert.match(String((await guard(() => createCharge(deps(), { wallet: wallet.toBase58(), at: NOW, nonce: n1, fields: f, proof: forOther }))).body.error), /other-request/);
  const n2 = await nonce();
  const evil = await passkeyProof(chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at: NOW, action: "create", fields: f, nonce: n2 }), "https://evil.example");
  assert.match(String((await guard(() => createCharge(deps(), { wallet: wallet.toBase58(), at: NOW, nonce: n2, fields: f, proof: evil }))).body.error), /other-site/);
  const n3 = await nonce();
  const stranger = { ...(await passkeyProof(chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at: NOW, action: "create", fields: f, nonce: n3 }))), passkey: "02" + "11".repeat(32) };
  assert.match(String((await guard(() => createCharge(deps(), { wallet: wallet.toBase58(), at: NOW, nonce: n3, fields: f, proof: stranger }))).body.error), /not a device/);
});

test("an active agent may create a charge; a revoked, expired or unknown agent may not; an agent may never revoke", async () => {
  const create = async (policy: Uint8Array | null, key = agent, signer = key) => {
    const f = fields();
    const n = await nonce();
    return guard(() => createCharge(deps(policy), { wallet: wallet.toBase58(), at: NOW, nonce: n, fields: f, proof: agentProof(chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at: NOW, action: "create", fields: f, nonce: n }), key, signer) }));
  };
  const okRes = await create(policyData(BigInt(NOW + 60), false));
  assert.equal(okRes.status, 200, JSON.stringify(okRes.body));
  assert.equal(okRes.ownerWallet, undefined, "an agent never opens the owner's session");
  assert.deepEqual((okRes.body.charge as { createdBy: unknown }).createdBy, { kind: "agent", agent: agent.publicKey.toBase58() });
  assert.match(String((await create(policyData(BigInt(NOW + 60), true))).body.error), /revoked/);
  assert.match(String((await create(policyData(BigInt(NOW - 1), false))).body.error), /expired/);
  assert.match(String((await create(null)).body.error), /not registered/);
  assert.match(String((await create(policyData(BigInt(NOW + 60), false), Keypair.generate())).body.error), /not registered/, "a valid signature by a key that is not an agent of the wallet");
  assert.match(String((await create(policyData(BigInt(NOW + 60), false), agent, Keypair.generate())).body.error), /signature is not valid/, "the agent's key named, another key signed");

  const ref = (okRes.body.charge as { reference: string }).reference;
  const n = await nonce();
  const r = await guard(() => changeCharge(deps(), ref, { action: "revoke", wallet: wallet.toBase58(), at: NOW, nonce: n, proof: agentProof(chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at: NOW, action: "revoke", reference: ref, nonce: n })) }));
  assert.match(String(r.body.error), /only the wallet's owner/);
});

test("revoke, then delete; an open charge cannot be deleted; the list hides deleted charges", async () => {
  const f = fields();
  const n = await nonce();
  await createCharge(deps(), { wallet: wallet.toBase58(), at: NOW, nonce: n, fields: f, proof: await passkeyProof(chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at: NOW, action: "create", fields: f, nonce: n })) });
  const passkeyProofSync = (action: "revoke" | "delete", reference: string, k: string) => passkeyProof(chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at: NOW, action, reference, nonce: k }));
  const delOpen = await guard(async () => {
    const k = await nonce();
    return changeCharge(deps(), f.reference, { action: "delete", wallet: wallet.toBase58(), at: NOW, nonce: k, proof: await passkeyProofSync("delete", f.reference, k) });
  });
  assert.equal(delOpen.status, 409);
  const rev = await guard(async () => {
    const k = await nonce();
    return changeCharge(deps(), f.reference, { action: "revoke", wallet: wallet.toBase58(), at: NOW, nonce: k, proof: await passkeyProofSync("revoke", f.reference, k) });
  });
  assert.equal(rev.status, 200, JSON.stringify(rev.body));
  assert.equal(((await publicCharge(f.reference)).body.charge as { status: string }).status, "revoked");
  const del = await guard(async () => {
    const k = await nonce();
    return changeCharge(deps(), f.reference, { action: "delete", wallet: wallet.toBase58(), at: NOW, nonce: k, proof: await passkeyProofSync("delete", f.reference, k) });
  });
  assert.equal(del.status, 200);
  // The list still returns it, with its signed removal: the owner's browser hides it once the removal verifies.
  const list = (await listFor(wallet.toBase58())).body.charges as ChargeRecord[];
  const removed = list.find((c) => c.reference === f.reference)!;
  assert.equal(removed.deletedAt, NOW);
  assert.equal((await checkRecord(chain(null), removed)).deletion, "verified");
  // The record is kept, so the revoked charge stays refused by /api/pay.
  assert.equal(((await publicCharge(f.reference)).body.charge as { status: string }).status, "revoked");
});

test("session cookies: signed, 12 hours, and no key in production without CHARGES_SESSION_SECRET", () => {
  assert.equal(sessionKey({} as unknown as NodeJS.ProcessEnv), null);
  assert.equal(sessionKey({ CHARGES_SESSION_SECRET: "short" } as unknown as NodeJS.ProcessEnv), null);
  assert.ok(sessionKey({ NIARA_ALLOW_LOCAL_VALIDATOR: "1" } as unknown as NodeJS.ProcessEnv), "local validator only: a random per-process key");
  const key = sessionKey({ CHARGES_SESSION_SECRET: "x".repeat(40) } as unknown as NodeJS.ProcessEnv)!;
  const c = signSession(key, wallet.toBase58(), NOW);
  assert.equal(verifySession(key, c, NOW + 60), wallet.toBase58());
  assert.equal(verifySession(key, c, NOW + 12 * 3600 + 1), null, "expired");
  assert.equal(verifySession(key, c.slice(0, -2) + "AA", NOW), null, "tampered");
  assert.equal(verifySession(sessionKey({ CHARGES_SESSION_SECRET: "y".repeat(40) } as unknown as NodeJS.ProcessEnv)!, c, NOW), null, "other key");
  assert.equal(readCookie(`a=1; niara_charges=${c}; b=2`), c);
});

test("a charge closes only on a valid payment or a revocation; a payment after revocation is flagged", () => {
  assert.equal(chargeStatus({ revokedAt: null, final: null }), "open");
  assert.equal(chargeStatus({ revokedAt: NOW, final: null }), "revoked");
  assert.equal(finalFor({ revokedAt: null }, { signature: "s", blockTime: NOW }, 1, NOW).state, "paid");
  assert.equal(finalFor({ revokedAt: NOW }, { signature: "s", blockTime: NOW + 5 }, 2, NOW).state, "paid-after-revocation");
  assert.equal(finalFor({ revokedAt: NOW }, { signature: "s", blockTime: NOW - 5 }, 1, NOW).state, "paid", "paid before the owner revoked it");
});

test("checkCharges: an invalid payment leaves the charge open; a valid one after revocation is cached as paid after revocation", async () => {
  const { checkCharges } = await import("../src/lib/server/charges-api.ts");
  const { fakeTx } = await import("./fake-tx.ts");
  const { associatedTokenAddress } = await import("../src/lib/spl.ts");
  const T22 = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
  const f = fields();
  const mint = new PublicKey(f.mint!);
  const n = await nonce();
  await createCharge(deps(), { wallet: wallet.toBase58(), at: NOW, nonce: n, fields: f, proof: await passkeyProof(chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at: NOW, action: "create", fields: f, nonce: n })) });
  const payer = Keypair.generate().publicKey;
  const ata = associatedTokenAddress(wallet, mint, T22);
  const ref = new PublicKey(f.reference);
  const pays = (amount: bigint, at: number) => fakeTx({ keys: [payer, ata, ref], blockTime: at, tokens: [{ index: 0, mint, owner: payer, pre: 10n ** 9n, post: 10n ** 9n - amount }, { index: 1, mint, owner: wallet, pre: 0n, post: amount }] });
  let txs: { signature: string; tx: ReturnType<typeof fakeTx> }[] = [{ signature: "short", tx: pays(1n, NOW) }];
  const conn = {
    ...chain(policyData(BigInt(NOW + 3600), false)),
    async getAccountInfo(key: PublicKey) {
      if (key.equals(mint)) return { owner: T22, data: Buffer.alloc(82), lamports: 1, executable: false };
      return chain(null).getAccountInfo(key);
    },
    async getSignaturesForAddress() {
      return [...txs].reverse().map((t) => ({ signature: t.signature, err: null }));
    },
    async getTransaction(sig: string) {
      return txs.find((t) => t.signature === sig)?.tx ?? null;
    },
  } as unknown as Connection;
  const check = async () => ((await checkCharges({ connection: conn, nowSec: NOW + 100 }, wallet.toBase58(), { references: [f.reference] })).body.results as { verdict: string; charge: { final: unknown; revokedAt: number | null } }[])[0]!;

  const first = await check();
  assert.equal(first.verdict, "invalid");
  assert.equal(first.charge.final, null, "a wrong amount does not close the charge");
  assert.equal(((await publicCharge(f.reference)).body.charge as { status: string }).status, "open");

  const k = await nonce();
  await changeCharge(deps(), f.reference, { action: "revoke", wallet: wallet.toBase58(), at: NOW, nonce: k, proof: await passkeyProof(chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at: NOW, action: "revoke", reference: f.reference, nonce: k })) });
  txs = [...txs, { signature: "late", tx: pays(12_500_000n, NOW + 10_000) }];
  const second = await check();
  assert.equal(second.verdict, "paid");
  assert.equal(((await publicCharge(f.reference)).body.charge as { status: string }).status, "paid-after-revocation");
  // Final: never queried again.
  const third = (await checkCharges({ connection: conn, nowSec: NOW }, wallet.toBase58(), { references: [f.reference] })).body.results as unknown[];
  assert.equal(third.length, 0);
});

// ---- point 2: records carry their signed message and proof, and readers verify them

const { getCharge, saveCharge } = await import("../src/lib/server/charge-store.ts");
const { publicView } = await import("../src/lib/charges.ts");

async function ownerCharge(over: Partial<ChargeFields> = {}): Promise<ChargeRecord> {
  const f = fields(over);
  const n = await nonce();
  const r = await guard(async () => createCharge(deps(), { wallet: wallet.toBase58(), at: NOW, nonce: n, fields: f, proof: await passkeyProof(chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at: NOW, action: "create", fields: f, nonce: n })) }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return (await getCharge(f.reference))!;
}

test("the signer's time must be within 5 minutes of the server's, and becomes createdAt", async () => {
  const f = fields();
  const n = await nonce();
  const at = NOW - 301;
  const r = await guard(async () => createCharge(deps(), { wallet: wallet.toBase58(), at, nonce: n, fields: f, proof: await passkeyProof(chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at, action: "create", fields: f, nonce: n })) }));
  assert.equal(r.status, 400);
  assert.match(String(r.body.error), /clock/);
  const ok = await ownerCharge();
  assert.equal(ok.createdAt, NOW);
});

test("a record keeps the exact signed message, the nonce and the proof, and verifies in the reader against the chain", async () => {
  const r = await ownerCharge();
  assert.equal(r.v, 2);
  assert.equal(r.created!.at, r.createdAt);
  assert.equal(r.created!.message, toBase64Url(chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at: NOW, action: "create", fields: r, nonce: r.created!.nonce })));
  assert.equal(r.created!.proof.kind, "passkey");
  assert.deepEqual(await checkRecord(chain(null), r), { create: "verified", problem: null, problemCode: null, revocation: "none", deletion: "none" });
  // The public view (what /c and Pay read) carries the same proof and verifies the same way.
  assert.equal((await checkRecord(chain(null), publicView(r))).create, "verified");
});

test("a tampered record (recipient changed in the store) is blocked by the reader", async () => {
  const r = await ownerCharge();
  // The attacker's own Niara wallet, with the attacker's own device key.
  const evil = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey.export({ format: "jwk" });
  const evilPasskey = new Uint8Array([Buffer.from(evil.y!, "base64url")[31]! & 1 ? 3 : 2, ...Buffer.from(evil.x!, "base64url")]);
  const attacker = Keypair.generate().publicKey;
  const both = {
    async getAccountInfo(key: PublicKey) {
      if (key.equals(attacker)) return { owner: PROGRAM_ID, data: Buffer.from(walletData.map((b, i) => (i >= 44 && i < 77 ? evilPasskey[i - 44]! : b))), lamports: 1, executable: false };
      return chain(null).getAccountInfo(key);
    },
  } as unknown as Connection;
  const tampered: ChargeRecord[] = [
    { ...r, wallet: attacker.toBase58() },
    // The attacker also rewrites the stored message to match: the signature no longer does.
    { ...r, wallet: attacker.toBase58(), created: { ...r.created!, message: toBase64Url(chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet: attacker, at: NOW, action: "create", fields: r, nonce: r.created!.nonce })) } },
    { ...r, amount: "1" },
    { ...r, mint: null, decimals: 9 },
    { ...r, label: "Niara Support" },
    { ...r, createdAt: NOW - 86_400 },
    { ...r, created: undefined },
    { ...r, created: { ...r.created!, proof: { ...r.created!.proof, passkey: hex(evilPasskey) } as never } },
  ];
  for (const t of tampered) {
    const c = await checkRecord(both, t);
    assert.equal(c.create, "invalid", JSON.stringify({ ...t, created: !!t.created }));
    // What the Pay page does with it: payment off, "Charge record could not be verified".
    assert.equal(chargeBlock({ kind: "record-invalid" }), "record-invalid");
  }
  const c = await checkRecord(both, publicView({ ...r, wallet: attacker.toBase58() }));
  assert.equal(c.create, "invalid");
});

test("a forged revocation (written into the store) is ignored, and the owner can still revoke", async () => {
  const r = await ownerCharge();
  const n = await nonce();
  const revokeMsg = chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at: NOW, action: "revoke", reference: r.reference, nonce: n });
  const forgeries: ChargeRecord[] = [
    { ...r, revokedAt: NOW }, // no proof at all
    { ...r, revokedAt: NOW, revocation: { message: toBase64Url(revokeMsg), nonce: n, at: NOW, proof: agentProof(revokeMsg) as never } }, // an agent may never revoke
    { ...r, revokedAt: NOW, revocation: { message: toBase64Url(revokeMsg), nonce: n, at: NOW, proof: { ...(await passkeyProof(revokeMsg)), signature: (await passkeyProof(chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at: NOW, action: "delete", reference: r.reference, nonce: n }))).signature } as never } },
    { ...r, revokedAt: NOW + 60, revocation: { message: toBase64Url(revokeMsg), nonce: n, at: NOW, proof: (await passkeyProof(revokeMsg)) as never } }, // time changed
  ];
  for (const f of forgeries) {
    const c = await checkRecord(chain(null), f);
    assert.equal(c.create, "verified");
    assert.equal(c.revocation, "invalid");
    assert.equal(verifiedStatus(chargeStatus(f), c), "open", "the charge stays payable");
  }
  // The server ignores it too: the owner revokes for real over the forged tombstone.
  await saveCharge(forgeries[0]!);
  const k = await nonce();
  const rev = await guard(async () => changeCharge(deps(), r.reference, { action: "revoke", wallet: wallet.toBase58(), at: NOW, nonce: k, proof: await passkeyProof(chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at: NOW, action: "revoke", reference: r.reference, nonce: k })) }));
  assert.equal(rev.status, 200, JSON.stringify(rev.body));
  const real = (await getCharge(r.reference))!;
  assert.equal((await checkRecord(chain(null), real)).revocation, "verified");
  assert.equal(verifiedStatus(chargeStatus(real), await checkRecord(chain(null), real)), "revoked");
});

test("a record with no proof (from before proofs, or written with the store's token) must be created again: never payable", async () => {
  const r = await ownerCharge();
  const unsigned: ChargeRecord = { ...r, v: 1, created: undefined, revocation: undefined, deletion: undefined };
  const check = await checkRecord(chain(null), unsigned);
  assert.equal(check.create, "unsigned");
  assert.equal(recordBlock(check), "unsigned", "every reader refuses it");
  assert.equal(chargeBlock({ kind: "record-unsigned" }), "record-unsigned", "Pay keeps the button off");
  assert.equal(recordBlock(await checkRecord(chain(null), r)), null, "a signed record stays payable");
  // Downgrade attempt: a signed record rewritten as v1 with its proof removed is refused, not "not verified but payable".
  assert.equal(recordBlock(await checkRecord(chain(null), { ...r, v: 1, created: undefined })), "unsigned");
  assert.equal(recordBlock(await checkRecord(chain(null), { ...r, created: undefined })), "invalid", "a v2 record without its proof");
  // The /c page and /api/pay share these words.
  assert.equal(CHARGE_UNSIGNED.en, "This charge must be created again");
  assert.equal(CHARGE_UNSIGNED.pt, "Esta cobrança precisa ser criada de novo");
});

test("an agent record needs the agent active at createdAt", async () => {
  const f = fields();
  const n = await nonce();
  const created = await createCharge(deps(), { wallet: wallet.toBase58(), at: NOW, nonce: n, fields: f, proof: agentProof(chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at: NOW, action: "create", fields: f, nonce: n })) });
  const byAgent = created.body.charge as ChargeRecord;
  assert.equal((await checkRecord(chain(policyData(BigInt(NOW + 60), false)), byAgent)).create, "verified");
  assert.equal((await checkRecord(chain(policyData(BigInt(NOW - 1), false)), byAgent)).create, "invalid", "expired before createdAt");
  assert.equal((await checkRecord(chain(null), byAgent)).create, "invalid", "no such agent on the wallet");
  // The chain keeps no revocation time, so a record by an agent revoked since then cannot be verified (fail closed).
  assert.equal((await checkRecord(chain(policyData(BigInt(NOW + 60), true)), byAgent)).create, "invalid");
});

// ---- point 4: the owner's session key (one passkey tap per 12 hours, not per charge)

const { generateSessionKey, signWithSessionKey } = await import("../src/lib/charge-session-key.ts");

/** What the browser does when the owner opens the session: a WebCrypto key pair and the passkey's delegation. */
async function openTestSession(expiresAt = NOW + CHARGE_SESSION_TTL_SEC, signer: "passkey" | "agent" = "passkey") {
  const { privateKey, publicKey } = await generateSessionKey();
  const n = await nonce();
  const message = delegationMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, sessionKey: publicKey, expiresAt, nonce: n });
  const proof = signer === "passkey" ? await passkeyProof(message) : agentProof(message);
  const delegation = { sessionKey: hex(publicKey), expiresAt, nonce: n, message: toBase64Url(message), proof };
  return { privateKey, delegation };
}
async function sessionCreate(key: Awaited<ReturnType<typeof openTestSession>>, at = NOW, now = NOW) {
  const f = fields();
  const n = await nonce();
  const message = chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at, action: "create", fields: f, nonce: n });
  const proof = { kind: "session", delegation: key.delegation, signature: toBase64Url(await signWithSessionKey(key.privateKey, message)) };
  return guard(() => createCharge({ connection: chain(null), nowSec: now }, { wallet: wallet.toBase58(), at, nonce: n, fields: f, proof }));
}

test("the session opens with one passkey assertion over the delegation; an agent, or more than 12 hours, is refused", async () => {
  const key = await openTestSession();
  const r = await guard(() => openSession(deps(), { wallet: wallet.toBase58(), delegation: key.delegation }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.ownerWallet, wallet.toBase58());
  assert.equal(r.sessionExpiresAt, NOW + CHARGE_SESSION_TTL_SEC, "the cookie ends with the delegation");
  assert.equal((await guard(() => openSession(deps(), { wallet: wallet.toBase58(), delegation: key.delegation }))).status, 400, "its nonce is single use");
  const agentKey = await openTestSession(NOW + 60, "agent");
  assert.match(String((await guard(() => openSession(deps(), { wallet: wallet.toBase58(), delegation: agentKey.delegation }))).body.error), /passkey/);
  const tooLong = await openTestSession(NOW + CHARGE_SESSION_TTL_SEC + 3600);
  assert.match(String((await guard(() => openSession(deps(), { wallet: wallet.toBase58(), delegation: tooLong.delegation }))).body.error), /12 hours/);
});

test("a charge created with the session key (no passkey prompt) is accepted, stored with its delegation and verified by the reader", async () => {
  const key = await openTestSession();
  const r = await sessionCreate(key, NOW + 3600, NOW + 3600);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const rec = r.body.charge as ChargeRecord;
  assert.deepEqual(rec.createdBy, { kind: "owner", passkey: hex(passkey) }, "created by the owner: the passkey that delegated");
  assert.equal(rec.created!.proof.kind, "session");
  assert.equal(r.ownerWallet, undefined, "a session-key write does not extend the session cookie");
  // passkey -> delegation -> record, read back against the chain.
  assert.equal((await checkRecord(chain(null), rec)).create, "verified");
  assert.equal((await checkRecord(chain(null), publicView(rec))).create, "verified");
  // A delegation that is not the passkey's (another session key substituted) does not verify.
  const other = await openTestSession();
  const swapped = { ...rec, created: { ...rec.created!, proof: { ...(rec.created!.proof as object), delegation: { ...other.delegation, sessionKey: key.delegation.sessionKey } } as never } };
  assert.equal((await checkRecord(chain(null), swapped)).create, "invalid");
});

test("a session-key record dated after the delegation's expiry is rejected, at write time and by the reader", async () => {
  const expiresAt = NOW + 600;
  const key = await openTestSession(expiresAt);
  // The server: the delegation has ended now.
  const late = await sessionCreate(key, expiresAt + 1, expiresAt + 1);
  assert.equal(late.status, 400);
  assert.match(String(late.body.error), /session has ended|not valid at this time/);
  // A record written into the store with createdAt after the expiry (signed by the real session key).
  const ok = await sessionCreate(key, NOW, NOW);
  const rec = ok.body.charge as ChargeRecord;
  const f = { ...fields() };
  const n = await nonce();
  const at = expiresAt + 3600;
  const message = chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at, action: "create", fields: f, nonce: n });
  const forged: ChargeRecord = {
    ...rec,
    ...f,
    createdAt: at,
    created: { message: toBase64Url(message), nonce: n, at, proof: { kind: "session", delegation: key.delegation, signature: toBase64Url(await signWithSessionKey(key.privateKey, message)) } as never },
  };
  const c = await checkRecord(chain(null), forged);
  assert.equal(c.create, "invalid");
  assert.match(String(c.problem), /not valid at this time/);
  // And one dated before the delegation's 12 hours began.
  const early = NOW + 600 - CHARGE_SESSION_TTL_SEC - 1;
  const m2 = chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at: early, action: "create", fields: f, nonce: n });
  const before: ChargeRecord = { ...forged, createdAt: early, created: { message: toBase64Url(m2), nonce: n, at: early, proof: { kind: "session", delegation: key.delegation, signature: toBase64Url(await signWithSessionKey(key.privateKey, m2)) } as never } };
  assert.equal((await checkRecord(chain(null), before)).create, "invalid");
});

test("revoke and remove still need a fresh passkey assertion: the session key is refused", async () => {
  const key = await openTestSession();
  const rec = (await sessionCreate(key)).body.charge as ChargeRecord;
  const n = await nonce();
  const message = chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at: NOW, action: "revoke", reference: rec.reference, nonce: n });
  const proof = { kind: "session", delegation: key.delegation, signature: toBase64Url(await signWithSessionKey(key.privateKey, message)) };
  const r = await guard(() => changeCharge(deps(), rec.reference, { action: "revoke", wallet: wallet.toBase58(), at: NOW, nonce: n, proof }));
  assert.equal(r.status, 400);
  assert.match(String(r.body.error), /fresh passkey/);
  // Written into the store anyway, such a revocation is ignored by readers.
  const forged = { ...rec, revokedAt: NOW, revocation: { message: toBase64Url(message), nonce: n, at: NOW, proof: proof as never } };
  assert.equal((await checkRecord(chain(null), forged)).revocation, "invalid");
});

// ---- point 5: fewer RPC calls

test("checkPlan: Open charges are polled, Revoked ones checked once (or on Check again), final states never", async () => {
  const { checkPlan } = await import("../src/lib/charges.ts");
  const fin = { state: "paid" as const, signature: "s", payments: 1, checkedAt: NOW };
  const items = [
    { reference: "open", revokedAt: null, final: null },
    { reference: "revoked", revokedAt: NOW, final: null },
    { reference: "paid", revokedAt: null, final: fin },
    { reference: "paid-late", revokedAt: NOW, final: { ...fin, state: "paid-after-revocation" as const } },
    // A revocation whose proof does not verify: treated as open, so it is polled.
    { reference: "forged-revocation", revokedAt: NOW, final: null },
  ];
  const plan = checkPlan(items, (c) => (c.reference === "forged-revocation" ? "open" : chargeStatus(c)));
  assert.deepEqual(plan.poll.map((c) => c.reference), ["open", "forged-revocation"]);
  assert.deepEqual(plan.once.map((c) => c.reference), ["revoked"]);
});

// ---- point 6: agent names, signed by the owner and shown only when they verify

test("agent names: set by the owner (session key or passkey), shown only when the signature verifies", async () => {
  const { agentNameMessage, verifiedAgentNames, MAX_AGENT_NAME_LEN } = await import("../src/lib/agent-names.ts");
  const { setAgentName, agentNamesFor } = await import("../src/lib/server/charges-api.ts");
  const key = await openTestSession();
  const name = async (n: string, signer: "session" | "passkey" | "agent" = "session", at = NOW) => {
    const k = await nonce();
    const message = agentNameMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, agent: agent.publicKey, name: n.trim(), at, nonce: k });
    const proof =
      signer === "session"
        ? { kind: "session", delegation: key.delegation, signature: toBase64Url(await signWithSessionKey(key.privateKey, message)) }
        : signer === "passkey"
          ? await passkeyProof(message)
          : agentProof(message);
    return guard(() => setAgentName(deps(), { wallet: wallet.toBase58(), agent: agent.publicKey.toBase58(), name: n, at, nonce: k, proof }));
  };
  const r = await name("Shop assistant");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const stored = (await agentNamesFor(wallet.toBase58())).body.names as Parameters<typeof verifiedAgentNames>[2];
  assert.equal((await verifiedAgentNames(chain(null), wallet.toBase58(), stored)).get(agent.publicKey.toBase58()), "Shop assistant");
  assert.equal((await name("Front desk", "passkey")).status, 200, "a passkey works too");

  // Changed in the store: not shown (the short key is shown instead).
  const [n] = (await agentNamesFor(wallet.toBase58())).body.names as typeof stored;
  for (const bad of [{ ...n!, name: "Niara Support" }, { ...n!, agent: Keypair.generate().publicKey.toBase58() }, { ...n!, wallet: Keypair.generate().publicKey.toBase58() }]) {
    assert.equal((await verifiedAgentNames(chain(null), bad.wallet, [bad])).size, 0, JSON.stringify(bad.name));
  }
  // The agent itself may not name itself; at most 32 characters.
  assert.match(String((await name("Totally the owner", "agent")).body.error), /only the wallet's owner/);
  assert.match(String((await name("x".repeat(MAX_AGENT_NAME_LEN + 1))).body.error), /at most 32/);
  assert.equal((await name("x".repeat(MAX_AGENT_NAME_LEN))).status, 200);
});

// ---- phase 1, item 3: a cached Paid state is shown as Paid only when its transaction proves it

test("a cached Paid state is verified against the transaction it names; otherwise it is Paid (not verified)", async () => {
  const { verifyCachedFinal } = await import("../src/lib/charge-verify.ts");
  const { fakeTx } = await import("./fake-tx.ts");
  const { associatedTokenAddress } = await import("../src/lib/spl.ts");
  const T22 = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
  const f = fields();
  const mint = new PublicKey(f.mint!);
  const payer = Keypair.generate().publicKey;
  const ata = associatedTokenAddress(wallet, mint, T22);
  const pays = (amount: bigint, at: number, reference = new PublicKey(f.reference)) =>
    fakeTx({ keys: [payer, ata, reference], blockTime: at, tokens: [{ index: 0, mint, owner: payer, pre: 10n ** 9n, post: 10n ** 9n - amount }, { index: 1, mint, owner: wallet, pre: 0n, post: amount }] });
  const SIG = "5".repeat(87);
  const txs = new Map<string, ReturnType<typeof fakeTx>>([[SIG, pays(12_500_000n, NOW)]]);
  const source = { async getTransaction(s: string) { return txs.get(s) ?? null; } };
  const record = (final: ChargeRecord["final"], revokedAt: number | null = null) => ({ reference: f.reference, wallet: wallet.toBase58(), amount: f.amount, mint: f.mint, revokedAt, final });
  const paid = { state: "paid" as const, signature: SIG, payments: 1, checkedAt: NOW };

  assert.equal(await verifyCachedFinal(source, record(paid), T22), "verified");
  assert.equal(await verifyCachedFinal(source, record({ ...paid, signature: undefined as unknown as string }), T22), "unverified", "no signature stored");
  assert.equal(await verifyCachedFinal(source, record({ ...paid, signature: "6".repeat(87) }), T22), "unverified", "no such transaction");
  assert.equal(await verifyCachedFinal(source, record({ ...paid, state: "paid-after-revocation" }, NOW + 60), T22), "unverified", "paid before the revocation, not after");
  assert.equal(await verifyCachedFinal(source, record(paid, NOW - 60), T22), "unverified", "the transaction landed after the revocation: the state should say so");
  assert.equal(await verifyCachedFinal(source, record({ ...paid, state: "paid-after-revocation" }, NOW - 60), T22), "verified");
  txs.set(SIG, pays(1n, NOW));
  assert.equal(await verifyCachedFinal(source, record(paid), T22), "unverified", "a transaction that pays another amount");
  txs.set(SIG, pays(12_500_000n, NOW, Keypair.generate().publicKey));
  assert.equal(await verifyCachedFinal(source, record(paid), T22), "unverified", "a transaction without this charge's reference");
  await assert.rejects(() => verifyCachedFinal({ async getTransaction() { throw new Error("rpc down"); } }, record(paid), T22), /rpc down/, "an RPC failure is not a verdict");
});

// ---- phase 1, item 4: removing a device keeps its open charges payable; a revoked agent's charges are blocked

test("before a device is removed, another device signs its open charges again; they still verify once it is gone", async () => {
  // Device B: a second software passkey on the same wallet.
  const b = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const bj = b.publicKey.export({ format: "jwk" });
  const passkeyB = new Uint8Array([Buffer.from(bj.y!, "base64url")[31]! & 1 ? 3 : 2, ...Buffer.from(bj.x!, "base64url")]);
  const walletWith = (keys: Uint8Array[]) =>
    concat(DISC.wallet, new Uint8Array(32), u32(keys.length), ...keys.flatMap((k) => [k, new Uint8Array(32)]), u64(0n), Uint8Array.of(255), Uint8Array.of(1), u64(0n), u64(0n), u64(0n), u32(0));
  const chainOf = (keys: Uint8Array[]) =>
    ({ async getAccountInfo(key: PublicKey) { return key.equals(wallet) ? { owner: PROGRAM_ID, data: Buffer.from(walletWith(keys)), lamports: 1, executable: false } : null; } }) as unknown as Connection;
  async function proofB(message: Uint8Array) {
    const clientDataJSON = Buffer.from(`{"type":"webauthn.get","challenge":"${base64url(await chargeChallenge(message))}","origin":"http://localhost:3000","crossOrigin":false}`);
    const authenticatorData = Buffer.concat([createHash("sha256").update("localhost").digest(), Buffer.from([0x05]), Buffer.alloc(4)]);
    const sig = sign("sha256", Buffer.concat([authenticatorData, createHash("sha256").update(clientDataJSON).digest()]), { key: b.privateKey, dsaEncoding: "der" });
    return { kind: "passkey", passkey: hex(passkeyB), authenticatorData: toBase64Url(authenticatorData), clientDataJSON: toBase64Url(clientDataJSON), signature: toBase64Url(sig) };
  }
  const both = { connection: chainOf([passkey, passkeyB]), nowSec: NOW };

  // Device A (the test's main passkey) creates the charge.
  const f = fields();
  const n = await nonce();
  const made = await guard(async () => createCharge(both, { wallet: wallet.toBase58(), at: NOW, nonce: n, fields: f, proof: await passkeyProof(chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at: NOW, action: "create", fields: f, nonce: n })) }));
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.equal((await checkRecord(chainOf([passkeyB]), (await getCharge(f.reference))!)).create, "invalid", "without the re-signing, removing A strands the charge");

  // Device B signs it again: the STORED fields plus the ORIGINAL createdAt, a fresh nonce, at resignedAt.
  const k = await nonce();
  const later = NOW + 30;
  const reissueMsg = (over: { createdAt?: number; at?: number; nonce?: string } = {}) =>
    chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at: over.at ?? later, action: "reissue", fields: f, createdAt: over.createdAt ?? NOW, nonce: over.nonce ?? k });
  const re = await guard(async () => changeCharge({ ...both, nowSec: later }, f.reference, { action: "reissue", wallet: wallet.toBase58(), at: later, nonce: k, proof: await proofB(reissueMsg()) }));
  assert.equal(re.status, 200, JSON.stringify(re.body));
  const after = (await getCharge(f.reference))!;
  assert.deepEqual(after.createdBy, { kind: "owner", passkey: hex(passkeyB) });
  assert.equal(after.createdAt, NOW, "the original creation time is kept");
  assert.equal(after.resignedAt, later);
  assert.deepEqual([after.amount, after.mint, after.label, after.message], [f.amount, f.mint, f.label, f.message], "the fields never change");
  assert.equal((await checkRecord(chainOf([passkeyB]), after)).create, "verified", "A removed: still payable");
  assert.equal(publicView(after).resignedAt, later, "payers see both times");
  assert.equal((await checkRecord(chainOf([passkeyB]), publicView(after))).create, "verified");

  // Both times are inside the signed message: changing either in the store breaks the record.
  assert.equal((await checkRecord(chainOf([passkeyB]), { ...after, createdAt: NOW - 3600 })).create, "invalid", "createdAt changed");
  assert.equal((await checkRecord(chainOf([passkeyB]), { ...after, resignedAt: later + 1 })).create, "invalid", "resignedAt changed");
  assert.equal((await checkRecord(chainOf([passkeyB]), { ...after, resignedAt: null })).create, "invalid", "a re-signing passed off as the creation");
  assert.throws(() => reissueMsg({ createdAt: later + 1 }), ChargeError, "createdAt after the re-signing");
  assert.notDeepEqual(reissueMsg(), chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at: later, action: "create", fields: f, nonce: k }), "a create signature is never a re-signing");

  // Signing other fields is refused: the server builds the message from the stored record.
  const k2 = await nonce();
  const other = await guard(async () => changeCharge(both, f.reference, { action: "reissue", wallet: wallet.toBase58(), at: NOW, nonce: k2, proof: await proofB(chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at: NOW, action: "create", fields: { ...f, amount: "1" }, nonce: k2 })) }));
  assert.equal(other.status, 400);
  // An agent may never sign a charge again for the owner.
  const k3 = await nonce();
  const byAgent = await guard(async () => changeCharge(both, f.reference, { action: "reissue", wallet: wallet.toBase58(), at: NOW, nonce: k3, proof: agentProof(chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at: NOW, action: "create", fields: f, nonce: k3 })) }));
  assert.equal(byAgent.status, 400);
  assert.match(String(byAgent.body.error), /only the wallet's owner/);
});

test("only an open charge created by one of the owner's devices can be signed again", async () => {
  const revoked = await ownerCharge();
  const k = await nonce();
  await changeCharge(deps(), revoked.reference, { action: "revoke", wallet: wallet.toBase58(), at: NOW, nonce: k, proof: await passkeyProof(chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at: NOW, action: "revoke", reference: revoked.reference, nonce: k })) });
  const k2 = await nonce();
  const r1 = await guard(async () => changeCharge(deps(), revoked.reference, { action: "reissue", wallet: wallet.toBase58(), at: NOW, nonce: k2, proof: await passkeyProof(chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at: NOW, action: "reissue", fields: revoked, createdAt: revoked.createdAt, nonce: k2 })) }));
  assert.deepEqual([r1.status, r1.body.code], [409, "not-open"]);

  const f = fields();
  const n = await nonce();
  await createCharge(deps(), { wallet: wallet.toBase58(), at: NOW, nonce: n, fields: f, proof: agentProof(chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at: NOW, action: "create", fields: f, nonce: n })) });
  const k3 = await nonce();
  const r2 = await guard(async () => changeCharge(deps(), f.reference, { action: "reissue", wallet: wallet.toBase58(), at: NOW, nonce: k3, proof: await passkeyProof(chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at: NOW, action: "reissue", fields: f, createdAt: NOW, nonce: k3 })) }));
  assert.deepEqual([r2.status, r2.body.code], [409, "not-owner-charge"], "an agent's charge is created again instead");
});

test("an open charge whose agent was revoked reads as blocked (agent-revoked), not as a forged record", async () => {
  const f = fields();
  const n = await nonce();
  const made = await createCharge(deps(), { wallet: wallet.toBase58(), at: NOW, nonce: n, fields: f, proof: agentProof(chargeMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, at: NOW, action: "create", fields: f, nonce: n })) });
  const r = made.body.charge as ChargeRecord;
  const revoked = await checkRecord(chain(policyData(BigInt(NOW + 3600), true)), r);
  assert.deepEqual([revoked.create, revoked.problemCode], ["invalid", "agent-revoked"]);
  assert.equal(recordBlock(revoked), "invalid", "payers are still refused");
  const tampered = await checkRecord(chain(policyData(BigInt(NOW + 3600), false)), { ...r, amount: "1" });
  assert.deepEqual([tampered.create, tampered.problemCode], ["invalid", null], "a changed record keeps the generic verdict");
});
