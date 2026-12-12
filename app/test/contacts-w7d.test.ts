// W7d: fixes from the external review of W7c (docs/contacts-e2e-design.md, docs/crypto-policy.md).
//   A  "Delete all contacts" needs a device's passkey: the charges session key is refused.
//   B  A local (non-PRF) device's wrap needs X-Wing AND its non-extractable P-256 key; W7c local
//      keys move to that form at their next unlock, with a data-key rotation.
//   D  The W7 vault upgrade when two devices race: the loser's sync starts again (no data loss).
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { concat, fromBase64Url, fromHex, hex, toBase64Url } from "../src/lib/bytes.ts";
import { DEVNET_CHAIN_TAG } from "../src/lib/niara.ts";
import {
  ContactsCryptoError,
  KEM_ALG,
  LOCAL_KEM_ALG,
  LOCAL_WRAP_ALG,
  RECIPIENT_DOMAIN,
  WRAP_ALG,
  deleteAllMessage,
  deviceKeyFromPrf,
  newDataKey,
  newLocalDeviceKey,
  openBox,
  parseRecipient,
  parseVault,
  recipientId,
  recipientKeyId,
  recipientKeyOf,
  recipientValid,
  sealVaultBody,
  unwrapKey,
  vaultMessage,
  wrapFor,
  type ContactEntry,
  type DeviceKey,
  type LocalWrap,
  type Recipient,
  type Tombstone,
  type Vault,
} from "../src/lib/contacts-crypto.ts";
import { kemBackend, kemGenerate } from "../src/lib/contacts-kem.ts";
import { activeDevices } from "../src/lib/charge-verify.ts";
import { VaultConflict, deleteAll, mutate, sync, unlock } from "../src/lib/contacts-engine.ts";
import { guard, nonceFor } from "../src/lib/server/charges-api.ts";
import { vaultAction } from "../src/lib/server/contacts-vault-api.ts";
import { getVaultRaw, listRecipientEntries, putVaultIf, saveRecipient } from "../src/lib/server/contacts-vault-store.ts";
import { World, enrollment, engine, entry, installNativeKem, memLocal, newDevice, passkeyProof, seedW7, serverApi, sessionProver, stored, u32, w7Key, type Device } from "./helpers/contacts-world.ts";

// ------------------------------------------------------------------ A: delete-all needs the passkey

test("delete all: the server refuses a tombstone signed by the charges session key and accepts the device's passkey", async () => {
  const a = newDevice();
  const w = new World(a);
  const la = memLocal();
  await unlock(engine(w, a, la), null);
  await mutate(engine(w, a, la), (l) => [...l, entry("Fica")]);
  const cur = await stored(w);
  const wallet = w.wallet.toBase58();
  const session = await sessionProver(w, a);

  const tombstone = async (prevSeq: number, sign: (m: Uint8Array) => Promise<Tombstone["proof"]>): Promise<Tombstone> => {
    const nonce = (await nonceFor({ wallet })).body.nonce as string;
    const m = deleteAllMessage({ chainTag: DEVNET_CHAIN_TAG, wallet: w.wallet, seq: prevSeq + 1, epoch: cur.epoch, at: w.clock, nonce });
    return { v: "deleted", wallet, seq: prevSeq + 1, epoch: cur.epoch, at: w.clock, nonce, message: toBase64Url(m), proof: await sign(m) };
  };

  // The same session key is a valid owner proof for an ordinary vault write (so the refusal below
  // is about delete-all, not a broken delegation).
  const viaSession = engine(w, a, la);
  await mutate({ ...viaSession, signer: { ...viaSession.signer, prove: session } }, (l) => [...l, entry("Sessao")]);
  const afterSessionWrite = await stored(w);
  assert.equal(afterSessionWrite.proof.kind, "session", "the session key may still sign an ordinary change");

  const prevSeq = afterSessionWrite.seq;
  const bySession = await tombstone(prevSeq, session);
  const refused = await guard(() => vaultAction(w.serverDeps(), { wallet, action: "delete-all", tombstone: bySession, prevSeq }));
  assert.equal(refused.status, 400);
  assert.match(String(refused.body.error), /passkey/);
  assert.equal((await stored(w)).v, 2, "the vault is still there after the refused deletion");

  // The engine signs the deletion with the passkey (signer.assert), never with prove (the session key).
  let asserted = 0;
  const d = engine(w, a, la);
  await deleteAll({ ...d, signer: { ...d.signer, prove: session, assert: async (m) => (asserted++, passkeyProof(a, m)) } });
  assert.equal(asserted, 1, "one passkey assertion");
  const t = (await stored(w)) as unknown as Tombstone;
  assert.equal(t.v, "deleted");
  assert.equal(t.proof.kind, "passkey");
  assert.equal(la.cached!.contacts.length, 0);
  // Other devices still believe a passkey-signed tombstone.
  assert.equal((await sync(engine(w, a, memLocal()))).status, "locked");
});

test("delete all: an engine whose passkey assertion is replaced by the session key is refused (no silent fallback)", async () => {
  const a = newDevice();
  const w = new World(a);
  const la = memLocal();
  await unlock(engine(w, a, la), null);
  await mutate(engine(w, a, la), (l) => [...l, entry("Fica")]);
  const session = await sessionProver(w, a);
  const d = engine(w, a, la);
  await assert.rejects(() => deleteAll({ ...d, signer: { ...d.signer, prove: session, assert: session } }), /HTTP 400.*passkey/);
  assert.equal((await stored(w)).v, 2);
  assert.deepEqual(la.cached!.contacts.map((c) => c.name), ["Fica"], "this device keeps its copy");
});

// ------------------------------------------------------------------ B: local devices, X-Wing + P-256

const code = (c: ContactsCryptoError["code"]) => (e: unknown) => e instanceof ContactsCryptoError && e.code === c;
const flip = (b64: string, i: number) => {
  const b = fromBase64Url(b64);
  b[i]! ^= 1;
  return toBase64Url(b);
};
const ctxFor = (wallet: PublicKey, epoch = 3) => ({ chainTag: DEVNET_CHAIN_TAG, wallet, epoch });

test("local key: X-Wing plus a non-extractable P-256 ECDH key; the wrap is XWING768+ECDHP256-HKDF256-A256GCM and needs both", async () => {
  const wallet = Keypair.generate().publicKey;
  const k = await newLocalDeviceKey();
  assert.equal(k.kind, "local");
  assert.equal(k.alg, LOCAL_KEM_ALG);
  assert.equal(k.ec!.key.extractable, false, "the P-256 private key never leaves WebCrypto");
  await assert.rejects(() => crypto.subtle.exportKey("jwk", k.ec!.key));
  assert.deepEqual(k.ec!.key.usages, ["deriveBits"]);
  assert.equal(k.ec!.pub.length, 65);
  const dk = newDataKey();
  const w = (await wrapFor(dk, recipientKeyOf(k), ctxFor(wallet))) as LocalWrap;
  assert.equal(w.alg, LOCAL_WRAP_ALG);
  assert.equal(fromBase64Url(w.kem).length, 1120);
  assert.equal(fromBase64Url(w.eph).length, 65);
  assert.equal(w.to, await recipientKeyId(k), "addressed to SHA-256(X-Wing key || P-256 key)");
  assert.notEqual(w.to, await recipientId(k.pub));
  assert.deepEqual(await unwrapKey([w], k, ctxFor(wallet)), dk);
});

test("local wrap: a wrong P-256 key or a wrong X-Wing seed opens nothing (a copied seed alone is useless)", async () => {
  const wallet = Keypair.generate().publicKey;
  const k = await newLocalDeviceKey();
  const other = await newLocalDeviceKey();
  const dk = newDataKey();
  const ctx = ctxFor(wallet);
  const w = await wrapFor(dk, recipientKeyOf(k), ctx);
  // The attacker of the review: an XSS copied this device's X-Wing seed (it is in page memory on the
  // JS path), but the P-256 private key is a non-extractable CryptoKey it could not take along.
  const seedOnly = { ...k, ec: { pub: k.ec!.pub, key: other.ec!.key } };
  await assert.rejects(() => unwrapKey([w], seedOnly, ctx), code("bad-tag"), "the right seed with another P-256 private key");
  const ecOnly = { ...k, secret: other.secret };
  await assert.rejects(() => unwrapKey([w], ecOnly, ctx), code("bad-tag"), "the right P-256 key with another X-Wing seed");
  // W7e: a local key without its P-256 private key, or a wrap whose ephemeral key is not a P-256
  // point, is "malformed" (a shape problem), never reported as a failed tag.
  const noEcKey = { ...k, ec: { pub: k.ec!.pub, key: undefined as unknown as CryptoKey } };
  await assert.rejects(() => unwrapKey([w], noEcKey, ctx), (e: unknown) => e instanceof ContactsCryptoError && e.code === "malformed" && /no P-256 key/.test(e.message));
  await assert.rejects(() => unwrapKey([{ ...(w as LocalWrap), eph: toBase64Url(new Uint8Array(64)) }], k, ctx), code("malformed"), "an ephemeral key of the wrong size");
  const notOnCurve = new Uint8Array(65);
  notOnCurve[0] = 4;
  await assert.rejects(() => unwrapKey([{ ...(w as LocalWrap), eph: toBase64Url(notOnCurve) }], k, ctx), (e: unknown) => e instanceof ContactsCryptoError && e.code === "malformed" && /not a P-256 point/.test(e.message));
  const xwingOnlyView: DeviceKey = { kind: "local", alg: KEM_ALG, pub: k.pub, secret: k.secret };
  await assert.rejects(() => unwrapKey([w], xwingOnlyView, ctx), code("no-wrap"), "the X-Wing key alone is not even the recipient");
  await assert.rejects(() => unwrapKey([{ ...w, to: hex(new Uint8Array(32)) }], k, ctx), code("no-wrap"));
});

test("local wrap: every component is bound (X-Wing ciphertext, ephemeral key, IV, ciphertext, recipient, epoch, wallet, chain)", async () => {
  const wallet = Keypair.generate().publicKey;
  const k = await newLocalDeviceKey();
  const other = await newLocalDeviceKey();
  const ctx = ctxFor(wallet, 9);
  const w = (await wrapFor(newDataKey(), recipientKeyOf(k), ctx)) as LocalWrap;
  const tag = code("bad-tag");
  await assert.rejects(() => unwrapKey([{ ...w, kem: flip(w.kem, 10) }], k, ctx), tag, "ML-KEM ciphertext");
  await assert.rejects(() => unwrapKey([{ ...w, kem: flip(w.kem, 1100) }], k, ctx), tag, "X25519 ciphertext");
  // Another valid point as the ephemeral key (a flipped byte is usually off the curve: refused too).
  const eph2 = new Uint8Array(await crypto.subtle.exportKey("raw", (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])).publicKey));
  await assert.rejects(() => unwrapKey([{ ...w, eph: toBase64Url(eph2) }], k, ctx), tag, "ephemeral P-256 key");
  // A flipped byte moves the point off the curve: a shape problem, "malformed", not a failed tag (W7e).
  await assert.rejects(() => unwrapKey([{ ...w, eph: flip(w.eph, 20) }], k, ctx), code("malformed"), "an ephemeral key off the curve");
  await assert.rejects(() => unwrapKey([{ ...w, iv: flip(w.iv, 0) }], k, ctx), tag, "IV");
  await assert.rejects(() => unwrapKey([{ ...w, ct: flip(w.ct, 40) }], k, ctx), tag, "GCM tag");
  const otherId = await recipientKeyId(other);
  await assert.rejects(() => unwrapKey([{ ...w, to: otherId }], other, ctx), tag, "readdressed to another device");
  await assert.rejects(() => unwrapKey([w], k, { ...ctx, epoch: 10 }), tag, "epoch");
  await assert.rejects(() => unwrapKey([w], k, { ...ctx, wallet: Keypair.generate().publicKey }), tag, "wallet");
  await assert.rejects(() => unwrapKey([w], k, { ...ctx, chainTag: "solana:mainnet" }), tag, "chain");
  // A local wrap opened as an X-Wing wrap, or the reverse: the id says which construction, and a
  // device only accepts its own.
  await assert.rejects(() => unwrapKey([{ ...w, alg: WRAP_ALG } as unknown as LocalWrap], k, ctx), code("unknown-alg"));
});

test("local wrap: native and JS X-Wing interoperate (wrap natively, open on the JS path, and the reverse), the P-256 part is WebCrypto on both", async () => {
  const wallet = Keypair.generate().publicKey;
  const ctx = ctxFor(wallet);
  const dk = newDataKey();
  const jsKey = await newLocalDeviceKey(); // JS seed, before the shim
  assert.equal(jsKey.secret.kind, "js");
  const shim = installNativeKem();
  let nativeKey: Awaited<ReturnType<typeof newLocalDeviceKey>>;
  let byNative: Awaited<ReturnType<typeof wrapFor>>;
  let byNativeForNative: Awaited<ReturnType<typeof wrapFor>>;
  try {
    nativeKey = await newLocalDeviceKey();
    assert.equal(nativeKey.secret.kind, "native");
    assert.ok(nativeKey.secret.kind === "native" && nativeKey.secret.key.extractable === false);
    byNative = await wrapFor(dk, recipientKeyOf(jsKey), ctx); // encapsulated natively
    byNativeForNative = await wrapFor(dk, recipientKeyOf(nativeKey), ctx);
    assert.deepEqual(await unwrapKey([byNativeForNative], nativeKey, ctx), dk, "native wrap, native key");
    assert.ok((shim.calls.encapsulateBits ?? 0) >= 2 && (shim.calls.decapsulateBits ?? 0) >= 1);
  } finally {
    shim.uninstall();
  }
  assert.equal(await kemBackend(), "js");
  assert.deepEqual(await unwrapKey([byNative], jsKey, ctx), dk, "natively encapsulated, opened on the JS path");
  const byJs = await wrapFor(dk, recipientKeyOf(nativeKey), ctx);
  const again = installNativeKem();
  try {
    assert.deepEqual(await unwrapKey([byJs], nativeKey, ctx), dk, "JS encapsulation, opened with the native key");
  } finally {
    again.uninstall();
  }
});

test("algorithm ids: readers refuse an unknown wrap or device-key id, a PRF key under the local id, and a local key in the W7c X-Wing-only form; so does the server", async () => {
  const a = newDevice();
  const w = new World(a);
  const la = memLocal();
  await unlock(engine(w, a, la), null);
  await mutate(engine(w, a, la), (l) => [...l, entry("Ida")]);
  const v = await stored(w);
  assert.equal(v.wraps[0]!.alg, LOCAL_WRAP_ALG);
  assert.throws(() => parseVault({ ...v, wraps: [{ ...v.wraps[0], alg: "XWING768+ECDHP384-HKDF256-A256GCM" }] }), code("unknown-alg"));
  assert.throws(() => parseVault({ ...v, wraps: [{ ...v.wraps[0], alg: undefined }] }), code("unknown-alg"));
  assert.throws(() => parseVault({ ...v, wraps: [{ ...v.wraps[0], eph: undefined }] }), code("malformed"), "a local wrap without its ephemeral key");

  const enrolled = (await listRecipientEntries(w.wallet.toBase58())).map(([, raw]) => JSON.parse(raw) as Recipient);
  assert.equal(enrolled.length, 1);
  const ok = enrolled[0]!;
  assert.equal(ok.alg, LOCAL_KEM_ALG);
  assert.equal(ok.kind, "local");
  assert.equal(fromBase64Url(ok.ec!).length, 65);
  assert.throws(() => parseRecipient({ ...ok, alg: "MLKEM1024-X448+ECDH-P384" }), code("unknown-alg"));
  assert.throws(() => parseRecipient({ ...ok, alg: KEM_ALG }), code("unknown-alg"), "a local device in the W7c X-Wing-only form");
  assert.throws(() => parseRecipient({ ...ok, ec: undefined }), code("malformed"));
  assert.throws(() => parseRecipient({ ...ok, kind: "prf" }), code("malformed"), "a PRF device keeps X-Wing only");

  // The server stores neither a W7c-form local enrollment nor an unknown id.
  const write = (recipient: unknown) => guard(() => vaultAction(w.serverDeps(), { wallet: w.wallet.toBase58(), action: "recipient", recipient }));
  const w7c = await w7cLocalEnrollment(w, a, (await kemGenerate()).pub);
  assert.equal((await write(w7c)).status, 400);
  assert.equal((await write({ ...ok, alg: "MLKEM1024-X448+ECDH-P384" })).status, 400);
  // And the vault write refuses an unknown wrap id.
  const nonce = (await nonceFor({ wallet: w.wallet.toBase58() })).body.nonce as string;
  const bad = { ...v, seq: v.seq + 1, nonce, wraps: [{ ...v.wraps[0]!, alg: "XWING768+ECDHP384-HKDF256-A256GCM" }] };
  assert.equal((await guard(() => vaultAction(w.serverDeps(), { wallet: w.wallet.toBase58(), action: "vault", vault: bad, prevSeq: v.seq }))).status, 400);
});

test("binding v3 of a local key: the passkey signs the X-Wing key AND the P-256 key; swapping either breaks it", async () => {
  const a = newDevice();
  const w = new World(a);
  const active = await activeDevices(w.chain, w.wallet);
  const k = await newLocalDeviceKey();
  const ok = await enrollment(w, a, k);
  assert.equal(ok.alg, LOCAL_KEM_ALG);
  assert.equal(await recipientValid(w.chain, w.wallet, ok, active), true);
  const otherEc = (await newLocalDeviceKey()).ec!.pub;
  assert.equal(await recipientValid(w.chain, w.wallet, { ...ok, ec: toBase64Url(otherEc) }, active), false, "the server swaps the P-256 key");
  assert.equal(await recipientValid(w.chain, w.wallet, { ...ok, pub: toBase64Url((await kemGenerate()).pub) }, active), false, "the server swaps the X-Wing key");
  assert.equal(await recipientValid(w.chain, w.wallet, { ...ok, alg: KEM_ALG, ec: undefined } as Recipient, active), false, "downgraded to X-Wing only");
});

// ------------------------------------------------------------------ B: moving W7c local devices

/** The binding W7c wrote for a local device: RECIPIENT_DOMAIN v3 over its X-Wing key only (kind byte 0). Now refused. */
async function w7cLocalEnrollment(w: World, d: Device, pub: Uint8Array): Promise<Recipient> {
  const enc = new TextEncoder();
  const str = (s: string) => {
    const b = enc.encode(s);
    return concat(u32(b.length), b);
  };
  const i64 = (n: number) => {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigInt64(0, BigInt(n), true);
    return b;
  };
  const nonce = (await nonceFor({ wallet: w.wallet.toBase58() })).body.nonce as string;
  const message = concat(enc.encode(RECIPIENT_DOMAIN), str(DEVNET_CHAIN_TAG), w.wallet.toBytes(), fromHex(d.hex), d.cred, str(KEM_ALG), u32(pub.length), pub, Uint8Array.of(0), i64(w.clock), fromBase64Url(nonce));
  return { alg: KEM_ALG, device: d.hex, cred: hex(d.cred), pub: toBase64Url(pub), kind: "local", at: w.clock, nonce, message: toBase64Url(message), proof: await passkeyProof(d, message) } as Recipient;
}

/**
 * The state W7c left for a wallet: each listed device a W7c local key (X-Wing only) or a PRF key,
 * enrolled as W7c stored it, and a v2 vault wrapped (X-Wing) for all of them, owner-signed.
 */
async function seedW7c(w: World, devices: { d: Device; key: DeviceKey }[], list: ContactEntry[]): Promise<{ dk: Uint8Array; epoch: number; seq: number }> {
  const wallet = w.wallet.toBase58();
  for (const { d, key } of devices) {
    const r = key.kind === "local" ? await w7cLocalEnrollment(w, d, key.pub) : await enrollment(w, d, key);
    await saveRecipient(wallet, await recipientId(key.pub), JSON.stringify(r), 32);
  }
  const dk = newDataKey();
  const epoch = 4;
  const seq = 6;
  const { wraps, box } = await sealVaultBody(dk, list, devices.map((x) => x.key.pub), { chainTag: DEVNET_CHAIN_TAG, wallet: w.wallet, epoch, seq });
  const nonce = (await nonceFor({ wallet })).body.nonce as string;
  const message = await vaultMessage({ chainTag: DEVNET_CHAIN_TAG, wallet: w.wallet, epoch, seq, wraps, box, at: w.clock, nonce });
  const vault = { v: 2, wallet, epoch, seq, wraps, box, at: w.clock, nonce, message: toBase64Url(message), proof: await passkeyProof(devices[0]!.d, message) };
  assert.equal(await putVaultIf(wallet, 0, JSON.stringify(vault), (raw) => (JSON.parse(raw) as { seq: number }).seq), "ok");
  return { dk, epoch, seq };
}

const w7cLocalKey = async (): Promise<DeviceKey> => {
  const p = await kemGenerate({ native: false });
  return { kind: "local", alg: KEM_ALG, pub: p.pub, secret: p.secret };
};

test("rekey, single device: a W7c local key is locked in the background, and at the unlock gets X-Wing + P-256, opens the vault once with the old key and rotates the data key in the same write", async () => {
  const a = newDevice();
  const w = new World(a);
  const old = await w7cLocalKey();
  const list = [entry("Ana", { fav: true }), entry("Bento")];
  const seeded = await seedW7c(w, [{ d: a, key: old }], list);
  const la = memLocal();
  la.key = old;
  la.cached = { epoch: seeded.epoch, seq: seeded.seq, dk: seeded.dk, contacts: list };
  const before = await getVaultRaw(w.wallet.toBase58());

  // A background sync (no prompt allowed): locked, nothing written, the cached list stays.
  assert.equal((await sync(engine(w, a, la))).status, "locked");
  assert.equal(await getVaultRaw(w.wallet.toBase58()), before);

  // The unlock (contacts-client.ts: a key exists, so an interactive sync).
  const r = await sync(engine(w, a, la), { interactive: true });
  assert.equal(r.status, "ready");
  assert.deepEqual(r.notes, [{ kind: "rekeyed" }]);
  assert.deepEqual(r.status === "ready" && r.contacts, list, "the list is identical");
  assert.equal(la.key!.alg, LOCAL_KEM_ALG);
  assert.equal(la.key!.ec!.key.extractable, false);
  assert.notDeepEqual(la.key!.pub, old.pub, "a new X-Wing key too: a seed copied before is useless");
  assert.equal(la.previous, null, "the replaced key is forgotten once the vault no longer names it");

  const v = await stored(w);
  assert.equal(v.epoch, seeded.epoch + 1, "rotated: a new data key");
  assert.equal(v.seq, seeded.seq + 1);
  assert.deepEqual(v.wraps.map((x) => [x.alg, x.to]), [[LOCAL_WRAP_ALG, await recipientKeyId(la.key!)]]);
  await assert.rejects(() => unwrapKey(v.wraps, old, ctxFor(w.wallet, v.epoch)), code("no-wrap"), "the old key opens nothing current");
  await assert.rejects(() => openBox(seeded.dk, v.box, { chainTag: DEVNET_CHAIN_TAG, wallet: w.wallet, epoch: v.epoch, seq: v.seq }), code("bad-tag"), "nor does the data key it could open");
  const enrolled = (await listRecipientEntries(w.wallet.toBase58())).map(([, raw]) => JSON.parse(raw) as Recipient);
  assert.deepEqual(enrolled.map((x) => x.alg), [LOCAL_KEM_ALG], "the W7c enrollment was pruned");
});

test("rekey, two devices: a PRF device rotates the W7c local device out; that device rekeys at its unlock and is granted back automatically", async () => {
  const a = newDevice();
  const b = newDevice();
  const w = new World(a, b);
  const la = memLocal();
  const prf = await deviceKeyFromPrf(new Uint8Array(32).fill(5), w.wallet);
  const bOld = await w7cLocalKey();
  const list = [entry("Carla"), entry("Davi")];
  const seeded = await seedW7c(w, [{ d: a, key: prf }, { d: b, key: bOld }], list);
  la.key = prf;
  const lb = memLocal();
  lb.key = bOld;

  const ra = await sync(engine(w, a, la));
  assert.deepEqual(ra.notes, [{ kind: "rotated" }], "A no longer wraps for a W7c local key");
  const afterA = await stored(w);
  assert.equal(afterA.epoch, seeded.epoch + 1);
  assert.deepEqual(afterA.wraps.map((x) => x.to), [await recipientKeyId(prf)]);

  assert.equal((await sync(engine(w, b, lb))).status, "locked", "B in the background: locked until its user unlocks");
  const rb = await sync(engine(w, b, lb), { interactive: true });
  assert.equal(rb.status, "pending", "B rekeyed and enrolled, but nothing is wrapped for it yet");
  assert.equal(lb.key!.alg, LOCAL_KEM_ALG);
  assert.deepEqual((await sync(engine(w, a, la))).notes, [{ kind: "granted", count: 1 }]);
  const rb2 = await sync(engine(w, b, lb));
  assert.equal(rb2.status, "ready");
  assert.deepEqual(rb2.status === "ready" && rb2.contacts, list);
  assert.equal(lb.previous, null);
  const v = await stored(w);
  assert.deepEqual(v.wraps.map((x) => x.alg).sort(), [LOCAL_WRAP_ALG, WRAP_ALG].sort());
  await assert.rejects(() => unwrapKey(v.wraps, bOld, ctxFor(w.wallet, v.epoch)), code("no-wrap"));
});

test("rekey survives a failed write: the replaced key is kept until the rotated vault is stored, and the next unlock finishes", async () => {
  const a = newDevice();
  const w = new World(a);
  const old = await w7cLocalKey();
  const list = [entry("Elis")];
  const seeded = await seedW7c(w, [{ d: a, key: old }], list);
  const la = memLocal();
  la.key = old;
  const honest = serverApi(w);
  let fail = true;
  const flaky = { ...honest, writeVault: async (v: Vault, prev: number) => (fail ? ((fail = false), Promise.reject(new Error("network down"))) : honest.writeVault(v, prev)) };
  await assert.rejects(() => sync(engine(w, a, la, flaky), { interactive: true }), /network down/);
  assert.equal(la.key!.alg, LOCAL_KEM_ALG, "the new key is saved");
  assert.ok(la.previous, "the old key is kept: the vault on the server is still wrapped for it");
  assert.equal((await stored(w)).epoch, seeded.epoch, "nothing was written");
  const r = await sync(engine(w, a, la), { interactive: true });
  assert.equal(r.status, "ready");
  assert.deepEqual(r.status === "ready" && r.contacts, list);
  assert.equal((await stored(w)).epoch, seeded.epoch + 1);
  assert.equal(la.previous, null);
});

// ------------------------------------------------------------------ D: the W7 upgrade race

test("upgrade race: two devices holding W7 keys upgrade at once; the second write gets a conflict, the sync starts again, opens the winner's vault (new epoch) and both drop their W7 key", async () => {
  const a = newDevice();
  const b = newDevice();
  const w = new World(a, b);
  const aOld = await w7Key();
  const bOld = await w7Key();
  const list = [entry("Maria", { fav: true }), entry("João")];
  const { vault: v1 } = await seedW7(w, a, [{ key: aOld, device: a }, { key: bOld, device: b }], list, 4, 7);
  const la = memLocal();
  la.legacy = aOld;
  const lb = memLocal();
  lb.legacy = bOld;

  // A's upgrade write is held until B has upgraded (the two unlocks overlap): A then gets the 409.
  let releaseA!: () => void;
  const held = new Promise<void>((resolve) => (releaseA = resolve));
  let aWrites = 0;
  let aConflicts = 0;
  const base = serverApi(w);
  const slowA = serverApi(w, {
    writeVault: async (vault, prev) => {
      aWrites++;
      if (aWrites === 1) await held;
      try {
        await base.writeVault(vault, prev);
      } catch (e) {
        if (e instanceof VaultConflict) aConflicts++;
        throw e;
      }
    },
  });
  const ra = unlock(engine(w, a, la, slowA), null);
  // Let A enroll and reach its held write before B starts.
  while (aWrites === 0) await new Promise((r) => setTimeout(r, 5));
  const rb = await unlock(engine(w, b, lb), null);
  assert.equal(rb.status, "ready");
  assert.deepEqual(rb.notes, [{ kind: "upgraded" }], "B wins the race and upgrades");
  const won = await stored(w);
  assert.equal(won.v, 2);
  assert.equal(won.epoch, v1.epoch + 1, "a new data key");
  releaseA();
  const r = await ra;
  assert.equal(aConflicts, 1, "A's first write lost the race (409)");
  assert.equal(r.status, "ready", "A retried and opened B's vault");
  assert.deepEqual(r.status === "ready" && r.contacts.map((c) => [c.name, c.fav]), [["Maria", true], ["João", false]], "no contact lost");
  assert.deepEqual(rb.status === "ready" && rb.contacts.map((c) => [c.name, c.fav]), [["Maria", true], ["João", false]]);
  const now = await stored(w);
  assert.equal(now.epoch, won.epoch, "A joined the winner's epoch (no second rotation needed)");
  assert.equal(now.seq, won.seq, "A wrote nothing more: B had wrapped for it already");
  assert.equal(la.legacy, null, "the loser drops its W7 key too");
  assert.equal(lb.legacy, null);
  assert.equal(la.cached!.epoch, won.epoch);
});

test("sync gives up after its attempts when every write conflicts (no endless loop), and leaves the W7 key in place", async () => {
  const a = newDevice();
  const w = new World(a);
  const aOld = await w7Key();
  await seedW7(w, a, [{ key: aOld, device: a }], [entry("Fica")], 1, 1);
  const la = memLocal();
  la.legacy = aOld;
  let writes = 0;
  const busy = serverApi(w, {
    writeVault: async () => {
      writes++;
      throw new VaultConflict();
    },
  });
  await assert.rejects(() => unlock(engine(w, a, la, busy), null), VaultConflict);
  assert.equal(writes, 3);
  assert.equal(la.legacy, aOld, "nothing was upgraded: the W7 key stays for the next try");
  assert.equal(JSON.parse((await getVaultRaw(w.wallet.toBase58()))!).v, 1);
});
