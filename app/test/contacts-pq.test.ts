// W7c: post-quantum contacts (docs/crypto-policy.md, docs/contacts-e2e-design.md). X-Wing wraps on
// the JS path and on the native WebCrypto path (a shim of the WICG draft API, since Node 22 has no
// MLKEM768-X25519; the real browser is checked by e2e/browser-compat.spec.ts), tampering with each
// component, algorithm-id refusal, the binding over both key halves, the W7 vault upgrade with a
// data-key rotation (what the server holds before and after), delete-all and restore.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { ml_kem768_x25519 as xwing } from "@noble/post-quantum/hybrid.js";
import { concat, fromBase64Url, hex, toBase64Url } from "../src/lib/bytes.ts";
import { DEVNET_CHAIN_TAG } from "../src/lib/niara.ts";
import { contactMessage, newContactId, type Contact } from "../src/lib/contacts.ts";
import {
  BOX_ALG,
  ContactsCryptoError,
  KEM_ALG,
  LOCAL_KEM_ALG,
  LOCAL_WRAP_ALG,
  WRAP_ALG,
  recipientKeyOf,
  wrapFor,
  deviceKeyFromPrf,
  encodeList,
  legacyDeviceKeyFromPrf,
  legacyVaultMessage,
  newDataKey,
  newLocalDeviceKey,
  openBox,
  parseRecipient,
  parseVault,
  recipientValid,
  unwrapKey,
  vaultMessage,
  wrapKey,
  type ContactEntry,
  type LegacyDeviceKey,
  type LegacyVault,
  type Tombstone,
} from "../src/lib/contacts-crypto.ts";
import { kemBackend, KEM_PUB_BYTES, MLKEM_CT_BYTES, MLKEM_PUB_BYTES } from "../src/lib/contacts-kem.ts";
import { activeDevices } from "../src/lib/charge-verify.ts";
import { deleteAll, mutate, sync, unlock } from "../src/lib/contacts-engine.ts";
import { guard, nonceFor } from "../src/lib/server/charges-api.ts";
import { saveContact as seedPlaintext } from "../src/lib/server/charge-store.ts";
import { vaultAction, vaultFor } from "../src/lib/server/contacts-vault-api.ts";
import { getVaultRaw, legacyCount, listRecipientEntries, putVaultIf, saveRecipient } from "../src/lib/server/contacts-vault-store.ts";
import { processMap } from "../src/lib/server/memory.ts";
import { World, engine, enrollment, entry, installNativeKem, memLocal, newDevice, passkeyProof, prfBytes, rid, serverApi, stored, u32, type Device } from "./helpers/contacts-world.ts";

const enc = new TextEncoder();
const subtle = globalThis.crypto.subtle;
const code = (c: ContactsCryptoError["code"]) => (e: unknown) => e instanceof ContactsCryptoError && e.code === c;
const flip = (b64: string, i: number) => {
  const b = fromBase64Url(b64);
  b[i]! ^= 1;
  return toBase64Url(b);
};

// ------------------------------------------------------------------ X-Wing wraps: JS and native

test("JS path: X-Wing device keys (1216-byte public key: ML-KEM-768 then X25519) wrap and unwrap the data key; PRF keys are the same on every device", async () => {
  assert.equal(await kemBackend(), "js", "Node 22 has no native MLKEM768-X25519");
  const wallet = Keypair.generate().publicKey;
  const local = await newLocalDeviceKey();
  assert.equal(local.alg, LOCAL_KEM_ALG, "W7d: a local key is X-Wing + P-256");
  assert.equal(local.secret.kind, "js");
  assert.equal(local.pub.length, KEM_PUB_BYTES);
  assert.equal(local.ec?.key.extractable, false);
  const phone = await deviceKeyFromPrf(prfBytes(3), wallet);
  const laptop = await deviceKeyFromPrf(prfBytes(3), wallet);
  assert.deepEqual(phone.pub, laptop.pub);
  const dk = newDataKey();
  const ctx = { chainTag: DEVNET_CHAIN_TAG, wallet, epoch: 1 };
  for (const k of [local, phone]) {
    const w = await wrapFor(dk, recipientKeyOf(k), ctx);
    assert.equal(w.alg, k === local ? LOCAL_WRAP_ALG : WRAP_ALG);
    assert.equal(fromBase64Url(w.kem).length, 1120);
    assert.equal(w.to, await rid(k));
    assert.deepEqual(await unwrapKey([w], k === phone ? laptop : k, ctx), dk);
  }
});

test("native path: with MLKEM768-X25519 in WebCrypto the keys are non-extractable CryptoKeys, and native and JS wraps open each other", async () => {
  const wallet = Keypair.generate().publicKey;
  const prf = prfBytes(11);
  const jsKey = await deviceKeyFromPrf(prf.slice(), wallet); // JS, before the shim
  const shim = installNativeKem();
  try {
    assert.equal(await kemBackend(), "native");
    const nativeKey = await deviceKeyFromPrf(prf.slice(), wallet);
    assert.equal(nativeKey.secret.kind, "native");
    assert.ok(nativeKey.secret.kind === "native" && nativeKey.secret.key.extractable === false, "the private key never leaves WebCrypto");
    await assert.rejects(() => subtle.exportKey("jwk", (nativeKey.secret as { key: CryptoKey }).key), "a private KEM key cannot be exported");
    assert.deepEqual(nativeKey.pub, jsKey.pub, "the same PRF gives the same X-Wing key on both paths");
    const generated = await newLocalDeviceKey();
    assert.ok(generated.secret.kind === "native" && generated.secret.key.extractable === false);

    const dk = newDataKey();
    const ctx = { chainTag: DEVNET_CHAIN_TAG, wallet, epoch: 2 };
    const byNative = await wrapKey(dk, jsKey.pub, ctx); // encapsulated natively
    const shimDk = await unwrapKey([await wrapKey(dk, nativeKey.pub, ctx)], nativeKey, ctx);
    assert.deepEqual(shimDk, dk, "native wrap, native unwrap");
    shim.uninstall();
    assert.equal(await kemBackend(), "js");
    assert.deepEqual(await unwrapKey([byNative], jsKey, ctx), dk, "a natively encapsulated wrap opens on the JS path");
    const byJs = await wrapKey(dk, nativeKey.pub, ctx);
    const again = installNativeKem();
    try {
      assert.deepEqual(await unwrapKey([byJs], nativeKey, ctx), dk, "a JS wrap opens with the native key");
      assert.ok((again.calls.decapsulateBits ?? 0) >= 1);
    } finally {
      again.uninstall();
    }
    assert.ok((shim.calls.encapsulateBits ?? 0) >= 2 && (shim.calls.decapsulateBits ?? 0) >= 2, "the native operations ran");
  } finally {
    shim.uninstall();
  }
});

test("native path is used only when the browser's answer matches the JS X-Wing (known-answer check); otherwise JS", async () => {
  const shim = installNativeKem();
  try {
    assert.equal(await kemBackend(), "native");
    // A browser whose MLKEM768-X25519 disagrees (another draft, a bug): its public key differs.
    const exp = globalThis.crypto.subtle.exportKey.bind(globalThis.crypto.subtle);
    (globalThis.crypto.subtle as unknown as { exportKey: unknown }).exportKey = async (f: string, k: CryptoKey) => {
      const j = (await exp(f as "jwk", k)) as { pub?: string };
      return j.pub ? { ...j, pub: flip(j.pub, 0) } : j;
    };
    const { resetKemBackend } = await import("../src/lib/contacts-kem.ts");
    resetKemBackend();
    assert.equal(await kemBackend(), "js");
  } finally {
    shim.uninstall();
  }
});

test("the engine runs end to end on the native path (first device, a change, a second device granted)", async () => {
  const shim = installNativeKem();
  try {
    const a = newDevice();
    const b = newDevice();
    const w = new World(a, b);
    const [la, lb] = [memLocal(), memLocal()];
    assert.equal((await unlock(engine(w, a, la), null)).status, "ready");
    assert.equal(la.key!.secret.kind, "native");
    await mutate(engine(w, a, la), (l) => [...l, entry("Nativo")]);
    assert.equal((await unlock(engine(w, b, lb), prfBytes(2))).status, "pending");
    assert.deepEqual((await sync(engine(w, a, la))).notes, [{ kind: "granted", count: 1 }]);
    const rb = await sync(engine(w, b, lb));
    assert.deepEqual(rb.status === "ready" && rb.contacts.map((c) => c.name), ["Nativo"]);
    // a is local (X-Wing + P-256, W7d), b is a PRF device (X-Wing only).
    assert.deepEqual((await stored(w)).wraps.map((x) => x.alg).sort(), [LOCAL_WRAP_ALG, WRAP_ALG].sort());
  } finally {
    shim.uninstall();
  }
});

test("a store that cannot keep native keys (Chromium 159) gets JS device keys, PRF and random, even with the native backend; the wraps stay X-Wing", async () => {
  const shim = installNativeKem();
  try {
    assert.equal(await kemBackend(), "native");
    const a = newDevice();
    const b = newDevice();
    const w = new World(a, b);
    const la = Object.assign(memLocal(), { nativeKeysPersist: async () => false });
    const lb = Object.assign(memLocal(), { nativeKeysPersist: async () => false });
    assert.equal((await unlock(engine(w, a, la), null)).status, "ready");
    assert.equal(la.key!.secret.kind, "js", "a random key kept in JS (sealed at rest by the store)");
    await mutate(engine(w, a, la), (l) => [...l, entry("Semente")]);
    assert.equal((await unlock(engine(w, b, lb), prfBytes(3))).status, "pending");
    assert.equal(lb.key!.secret.kind, "js", "a PRF key kept in JS");
    assert.deepEqual((await sync(engine(w, a, la))).notes, [{ kind: "granted", count: 1 }]);
    const rb = await sync(engine(w, b, lb));
    assert.deepEqual(rb.status === "ready" && rb.contacts.map((c) => c.name), ["Semente"]);
    assert.deepEqual((await stored(w)).wraps.map((x) => x.alg).sort(), [LOCAL_WRAP_ALG, WRAP_ALG].sort(), "X-Wing for both; the local device's wrap also needs its P-256 key");
    assert.ok((shim.calls.encapsulateBits ?? 0) >= 1, "encapsulation (no stored key) still runs natively");
  } finally {
    shim.uninstall();
  }
});

test("tamper: each component of a wrap (the ML-KEM ciphertext, the X25519 ciphertext, IV, AES-GCM ciphertext, recipient, algorithm id, epoch, wallet) is refused", async () => {
  const wallet = Keypair.generate().publicKey;
  // X-Wing-only wraps are PRF devices' (W7d); the local wrap's components: contacts-w7d.test.ts.
  const mine = await deviceKeyFromPrf(prfBytes(41), wallet);
  const other = await deviceKeyFromPrf(prfBytes(42), wallet);
  const dk = newDataKey();
  const ctx = { chainTag: DEVNET_CHAIN_TAG, wallet, epoch: 7 };
  const w = await wrapKey(dk, mine.pub, ctx);
  assert.deepEqual(await unwrapKey([w], mine, ctx), dk);
  const tag = code("bad-tag");
  // X-Wing ciphertext = ML-KEM-768 (1088 bytes) || X25519 ephemeral (32 bytes): either half altered
  // gives another shared secret (implicit rejection), so the GCM tag fails.
  await assert.rejects(() => unwrapKey([{ ...w, kem: flip(w.kem, 10) }], mine, ctx), tag, "ML-KEM ciphertext");
  await assert.rejects(() => unwrapKey([{ ...w, kem: flip(w.kem, MLKEM_CT_BYTES + 5) }], mine, ctx), tag, "X25519 ciphertext");
  await assert.rejects(() => unwrapKey([{ ...w, iv: flip(w.iv, 0) }], mine, ctx), tag, "IV");
  await assert.rejects(() => unwrapKey([{ ...w, ct: flip(w.ct, 3) }], mine, ctx), tag, "wrapped key");
  await assert.rejects(() => unwrapKey([{ ...w, ct: flip(w.ct, 40) }], mine, ctx), tag, "GCM tag");
  const otherId = await rid(other);
  await assert.rejects(() => unwrapKey([{ ...w, to: otherId }], other, ctx), tag, "readdressed to another device");
  await assert.rejects(() => unwrapKey([{ ...w, to: otherId }], mine, ctx), code("no-wrap"), "not addressed to me any more");
  await assert.rejects(() => unwrapKey([{ ...w, alg: "P256-HKDF256-A256GCM" as typeof WRAP_ALG }], mine, ctx), code("unknown-alg"));
  await assert.rejects(() => unwrapKey([w], mine, { ...ctx, epoch: 8 }), tag, "epoch");
  await assert.rejects(() => unwrapKey([w], mine, { ...ctx, wallet: Keypair.generate().publicKey }), tag, "wallet");
  await assert.rejects(() => unwrapKey([w], { ...mine, secret: other.secret }, ctx), tag, "another device's secret");
});

// ------------------------------------------------------------------ algorithm ids

test("algorithm ids: readers refuse an unknown or legacy id in a vault, a box or an enrollment, and the server refuses to store one", async () => {
  const a = newDevice();
  const w = new World(a);
  const la = memLocal();
  await unlock(engine(w, a, la), null);
  await mutate(engine(w, a, la), (l) => [...l, entry("Ids")]);
  const v = await stored(w);
  const unknown = code("unknown-alg");
  assert.throws(() => parseVault({ ...v, wraps: v.wraps.map((x) => ({ ...x, alg: "XWING768-HKDF256-A128GCM" })) }), unknown);
  assert.throws(() => parseVault({ ...v, wraps: v.wraps.map((x) => ({ ...x, alg: undefined })) }), unknown, "a missing id is not a default");
  assert.throws(() => parseVault({ ...v, box: { ...v.box, alg: "A128GCM" } }), unknown);
  const ctx = { chainTag: DEVNET_CHAIN_TAG, wallet: w.wallet, epoch: v.epoch, seq: v.seq };
  await assert.rejects(() => openBox(la.cached!.dk, { ...v.box, alg: "CHACHA20" as typeof BOX_ALG }, ctx), unknown);
  const r = (await vaultFor(w.wallet.toBase58())).body.recipients as Record<string, unknown>[];
  assert.throws(() => parseRecipient({ ...r[0], alg: "ML-KEM-768" }), unknown);
  assert.throws(() => parseRecipient({ ...r[0], alg: undefined }), unknown);

  // The server: a vault whose wraps name another algorithm is not stored (signature valid or not).
  const nonce = (await nonceFor({ wallet: w.wallet.toBase58() })).body.nonce as string;
  const bad = { ...v, seq: v.seq + 1, nonce, at: w.clock, wraps: v.wraps.map((x) => ({ ...x, alg: "P256-HKDF256-A256GCM" })) };
  const res = await guard(async () => vaultAction(w.serverDeps(), { action: "vault", wallet: w.wallet.toBase58(), prevSeq: v.seq, vault: { ...bad, proof: await passkeyProof(a, enc.encode("x")) } }));
  assert.equal(res.status, 400);
  assert.match(JSON.stringify(res.body), /unknown algorithm/);

  // A device served such a vault refuses it rather than guessing.
  const served = serverApi(w, { read: async () => ({ ...((await vaultFor(w.wallet.toBase58())).body as never as object), vault: { ...v, box: { ...v.box, alg: "A128GCM" } } }) as never });
  await assert.rejects(() => sync(engine(w, a, la, served)), unknown);
});

test("binding v3: the passkey signs the whole X-Wing key; changing its ML-KEM half, its X25519 half or the algorithm id breaks it", async () => {
  const a = newDevice();
  const w = new World(a);
  const active = await activeDevices(w.chain, w.wallet);
  const key = (await newLocalDeviceKey()).pub;
  const ok = await enrollment(w, a, key);
  assert.equal(await recipientValid(w.chain, w.wallet, ok, active), true);
  const pubWith = (i: number) => {
    const p = key.slice();
    p[i]! ^= 1;
    return toBase64Url(p);
  };
  assert.equal(await recipientValid(w.chain, w.wallet, { ...ok, pub: pubWith(100) }, active), false, "ML-KEM-768 public key changed");
  assert.equal(await recipientValid(w.chain, w.wallet, { ...ok, pub: pubWith(MLKEM_PUB_BYTES + 3) }, active), false, "X25519 public key changed");
  assert.equal(await recipientValid(w.chain, w.wallet, { ...ok, alg: "MLKEM1024-P384" as typeof KEM_ALG }, active), false);
  // A W7b record (a P-256 key) is not a v3 enrollment at all.
  assert.throws(() => parseRecipient({ ...ok, alg: undefined, pub: "04" + "ab".repeat(64) }), code("unknown-alg"));
});

// ------------------------------------------------------------------ W7 vault (v1) upgrade + rotation

const str = (s: string) => {
  const b = enc.encode(s);
  return concat(u32(b.length), b);
};

/** A W7 device key (ECDH P-256, non-extractable), as W7 browsers kept it. */
async function w7Key(): Promise<LegacyDeviceKey> {
  const pair = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  return { kind: "local", pub: new Uint8Array(await subtle.exportKey("raw", pair.publicKey)), privateKey: pair.privateKey };
}

/** Writes, through the store, a W7 vault (v1 wraps, v1 box) and W7b enrollments (P-256), as the W7 code did. */
async function seedW7(w: World, signer: Device, keys: { key: LegacyDeviceKey; device: Device }[], list: ContactEntry[], epoch: number, seq: number): Promise<{ vault: LegacyVault; dk: Uint8Array }> {
  const dk = newDataKey();
  const info = concat(enc.encode("niara-wallet:contacts-wrap:v1"), str(DEVNET_CHAIN_TAG), w.wallet.toBytes(), u32(epoch));
  const wraps = [];
  for (const { key } of keys) {
    const eph = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    const ephPub = new Uint8Array(await subtle.exportKey("raw", eph.publicKey));
    const to = await subtle.importKey("raw", key.pub as BufferSource, { name: "ECDH", namedCurve: "P-256" }, true, []);
    const shared = await subtle.deriveBits({ name: "ECDH", public: to }, eph.privateKey, 256);
    const ikm = await subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
    const kek = await subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: concat(ephPub, key.pub) as BufferSource, info: info as BufferSource }, ikm, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv, additionalData: info as BufferSource }, kek, dk as BufferSource));
    wraps.push({ to: hex(key.pub), eph: hex(ephPub), iv: toBase64Url(iv), ct: toBase64Url(ct) });
  }
  wraps.sort((x, y) => (x.to < y.to ? -1 : 1));
  const aad = concat(enc.encode("niara-wallet:contacts-box:v1"), str(DEVNET_CHAIN_TAG), w.wallet.toBytes(), u32(epoch), u32(seq));
  const biv = crypto.getRandomValues(new Uint8Array(12));
  const bct = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv: biv, additionalData: aad as BufferSource }, await subtle.importKey("raw", dk as BufferSource, "AES-GCM", false, ["encrypt"]), encodeList(list) as BufferSource));
  const box = { iv: toBase64Url(biv), ct: toBase64Url(bct) };
  const nonce = (await nonceFor({ wallet: w.wallet.toBase58() })).body.nonce as string;
  const message = await legacyVaultMessage({ chainTag: DEVNET_CHAIN_TAG, wallet: w.wallet, epoch, seq, wraps, box, at: w.clock, nonce });
  const vault: LegacyVault = { v: 1, wallet: w.wallet.toBase58(), epoch, seq, wraps, box, at: w.clock, nonce, message: toBase64Url(message), proof: await passkeyProof(signer, message) };
  assert.equal(await putVaultIf(w.wallet.toBase58(), 0, JSON.stringify(vault), (raw) => (JSON.parse(raw) as { seq: number }).seq), "ok");
  for (const { key, device } of keys) {
    const rec = { device: device.hex, cred: hex(device.cred), pub: hex(key.pub), kind: key.kind, at: w.clock, nonce, message: toBase64Url(new Uint8Array(8)), proof: await passkeyProof(device, new Uint8Array(8)) };
    await saveRecipient(w.wallet.toBase58(), hex(key.pub), JSON.stringify(rec), 32);
  }
  return { vault, dk };
}

/** What the server holds for the wallet, described without any secret (for the report). */
async function serverHolds(w: World) {
  const raw = JSON.parse((await getVaultRaw(w.wallet.toBase58()))!) as Record<string, unknown> & { wraps?: Record<string, string>[]; box?: Record<string, string> };
  const entries = await listRecipientEntries(w.wallet.toBase58());
  return {
    version: raw.v,
    epoch: raw.epoch,
    seq: raw.seq,
    wraps: (raw.wraps ?? []).map((x) => ({ alg: x.alg ?? "P256-HKDF256-A256GCM (implicit, v1)", to: `${x.to!.length / 2}-byte ${x.to!.length === 130 ? "P-256 public key" : "SHA-256 recipient id"}`, kem: x.kem ? `${fromBase64Url(x.kem).length}-byte X-Wing ciphertext` : undefined, eph: x.eph ? "65-byte P-256 ephemeral key" : undefined })),
    box: raw.box ? { alg: raw.box.alg ?? "AES-256-GCM (implicit, v1)", bytes: fromBase64Url(raw.box.ct!).length } : null,
    recipients: entries.map(([field, json]) => {
      const o = JSON.parse(json) as { alg?: string; pub: string };
      return { field: field.length === 64 ? "recipient id" : "P-256 key (hex)", alg: o.alg ?? "none (W7b, P-256)", pubBytes: o.alg ? fromBase64Url(o.pub).length : o.pub.length / 2 };
    }),
  };
}

test("upgrade: a W7 vault is opened once by a device holding its W7 key, written as v2 with X-Wing wraps under a NEW data key (epoch + 1); the old key opens nothing new and the W7 records are gone", async (t) => {
  const a = newDevice();
  const b = newDevice();
  const w = new World(a, b);
  const aOld = await w7Key();
  const bOld = await legacyDeviceKeyFromPrf(prfBytes(4), w.wallet); // B used a PRF passkey in W7
  const list = [entry("Maria", { fav: true }), entry("João")];
  const { vault: v1, dk: oldDk } = await seedW7(w, a, [{ key: aOld, device: a }, { key: bOld, device: b }], list, 2, 5);
  const before = await serverHolds(w);
  t.diagnostic(`server before: ${JSON.stringify(before)}`);
  assert.equal(before.version, 1);
  assert.ok(before.wraps.every((x) => x.eph));

  // A: its browser kept the W7 key (IndexedDB) but has no X-Wing key: "Unlock" creates one, signs
  // the v3 binding, opens the v1 vault with the W7 key, and writes v2 under a new data key.
  const la = memLocal();
  la.legacy = aOld;
  la.cached = { epoch: 2, seq: 5, dk: oldDk, contacts: list };
  assert.equal((await sync(engine(w, a, la))).status, "locked", "no X-Wing key yet: the upgrade waits for the unlock (a prompt)");
  const r = await unlock(engine(w, a, la), null);
  assert.equal(r.status, "ready");
  assert.deepEqual(r.notes, [{ kind: "upgraded" }]);
  assert.deepEqual(r.status === "ready" && r.contacts.map((c) => c.name), ["Maria", "João"]);
  assert.equal(la.legacy, null, "the W7 key is forgotten in this browser");

  const after = await serverHolds(w);
  t.diagnostic(`server after: ${JSON.stringify(after)}`);
  const v2 = await stored(w);
  assert.equal(v2.v, 2);
  assert.equal(v2.epoch, v1.epoch + 1, "rotated: a new data key");
  assert.equal(v2.seq, v1.seq + 1);
  // A unlocked without PRF: a local device (W7d), wrapped for with X-Wing + its P-256 key.
  assert.ok(v2.wraps.every((x) => x.alg === LOCAL_WRAP_ALG && fromBase64Url(x.kem).length === 1120));
  assert.equal(v2.box.alg, BOX_ALG);
  assert.deepEqual(v2.wraps.map((x) => x.to), [await rid(la.key!)], "only keys with a valid v3 binding are wrapped for (B has not upgraded yet)");
  assert.ok(v2.wraps.every((x) => x.to.length === 64), "no W7 wrap (addressed to a P-256 key) remains");
  assert.deepEqual(after.recipients.map((x) => x.alg), [LOCAL_KEM_ALG], "the W7b P-256 enrollments were pruned");
  // The v1 data key (all a v1 wrap could ever yield) opens nothing written from here on.
  await assert.rejects(() => openBox(oldDk, v2.box, { chainTag: DEVNET_CHAIN_TAG, wallet: w.wallet, epoch: v2.epoch, seq: v2.seq }), code("bad-tag"));
  assert.notDeepEqual(la.cached!.dk, oldDk);

  // B, a new browser on its PRF passkey: an X-Wing key from the same PRF, pending, then granted by A.
  const lb = memLocal();
  assert.equal((await unlock(engine(w, b, lb), prfBytes(4))).status, "pending");
  assert.deepEqual((await sync(engine(w, a, la))).notes, [{ kind: "granted", count: 1 }]);
  const rb = await sync(engine(w, b, lb));
  assert.deepEqual(rb.status === "ready" && rb.contacts.map((c) => c.name), ["Maria", "João"]);
  // Writes keep the v2 format.
  await mutate(engine(w, b, lb), (l) => [...l, entry("Depois")]);
  assert.equal((await stored(w)).v, 2);
});

test("upgrade from a PRF passkey on a new browser: the W7 key is re-derived from the PRF output (in memory) and the upgrade happens there", async () => {
  const a = newDevice();
  const w = new World(a);
  const aOld = await legacyDeviceKeyFromPrf(prfBytes(6), w.wallet);
  const { vault: v1 } = await seedW7(w, a, [{ key: aOld, device: a }], [entry("Via PRF")], 1, 3);
  const la = memLocal();
  const r = await unlock(engine(w, a, la), prfBytes(6));
  assert.deepEqual(r.notes, [{ kind: "upgraded" }]);
  assert.deepEqual(r.status === "ready" && r.contacts.map((c) => c.name), ["Via PRF"]);
  assert.equal(la.legacy, null, "the W7 key was never stored");
  const v2 = await stored(w);
  assert.equal(v2.epoch, v1.epoch + 1);
});

test("upgrade: a device without a W7 key waits (pending, nothing written); the server refuses a v2 vault that replaces a W7 vault without a new epoch", async () => {
  const a = newDevice();
  const c = newDevice();
  const w = new World(a, c);
  const aOld = await w7Key();
  const { vault: v1 } = await seedW7(w, a, [{ key: aOld, device: a }], [entry("Espera")], 3, 9);
  const lc = memLocal();
  assert.equal((await unlock(engine(w, c, lc), null)).status, "pending");
  assert.equal(JSON.parse((await getVaultRaw(w.wallet.toBase58()))!).v, 1, "still the W7 vault");

  // A v2 vault at the same epoch (the old data key kept) is refused by the server.
  const la = memLocal();
  la.legacy = aOld;
  const sameEpoch = serverApi(w, {
    writeVault: async (vault, prev) => {
      const nonce = (await nonceFor({ wallet: w.wallet.toBase58() })).body.nonce as string;
      const v = { ...vault, epoch: v1.epoch, nonce };
      const m = await vaultMessage({ chainTag: DEVNET_CHAIN_TAG, wallet: w.wallet, epoch: v.epoch, seq: v.seq, wraps: v.wraps, box: v.box, at: v.at, nonce });
      const res = await guard(async () => vaultAction(w.serverDeps(), { action: "vault", wallet: w.wallet.toBase58(), prevSeq: prev, vault: { ...v, message: toBase64Url(m), proof: await passkeyProof(a, m) } }));
      assert.equal(res.status, 400);
      assert.match(JSON.stringify(res.body), /new data key/);
      throw new Error("refused");
    },
  });
  await assert.rejects(() => unlock(engine(w, a, la, sameEpoch), null), /refused/);
  // The honest upgrade goes through.
  assert.deepEqual((await sync(engine(w, a, la), { interactive: true })).notes, [{ kind: "upgraded" }]);
});

// ------------------------------------------------------------------ delete all, restore

async function seedPlain(w: World, d: Device, name: string) {
  const address = Keypair.generate().publicKey.toBase58();
  const fields = { id: newContactId(), name, kind: "address" as const, target: address, address };
  const nonce = (await nonceFor({ wallet: w.wallet.toBase58() })).body.nonce as string;
  const message = contactMessage({ chainTag: DEVNET_CHAIN_TAG, wallet: w.wallet, op: "save", id: fields.id, fields, at: w.clock, nonce });
  const c: Contact = { ...fields, wallet: w.wallet.toBase58(), at: w.clock, nonce, message: toBase64Url(message), proof: await passkeyProof(d, message) };
  await seedPlaintext(c, 200);
}

test("delete all: an owner-signed tombstone replaces the vault, every enrollment and plaintext record is deleted; another device clears its copy; the next vault uses a new key", async () => {
  const a = newDevice();
  const b = newDevice();
  const w = new World(a, b);
  const [la, lb] = [memLocal(), memLocal()];
  await unlock(engine(w, a, la), prfBytes(8));
  await unlock(engine(w, b, lb), null);
  await sync(engine(w, a, la));
  await mutate(engine(w, a, la), (l) => [...l, entry("Apagar"), entry("Tudo")]);
  assert.deepEqual(((await sync(engine(w, b, lb))) as { contacts: ContactEntry[] }).contacts.length, 2);
  await seedPlain(w, a, "Antigo");
  const prev = await stored(w);
  const wallet = w.wallet.toBase58();

  await deleteAll(engine(w, a, la));
  const t = JSON.parse((await getVaultRaw(wallet))!) as Tombstone & Record<string, unknown>;
  assert.equal(t.v, "deleted");
  assert.equal(t.seq, prev.seq + 1);
  assert.equal(t.epoch, prev.epoch);
  assert.deepEqual(Object.keys(t).sort(), ["at", "epoch", "message", "nonce", "proof", "seq", "v", "wallet"], "no ciphertext, no wrap, no key");
  assert.deepEqual(await listRecipientEntries(wallet), [], "every enrollment deleted");
  assert.equal(await legacyCount(wallet), 0, "the plaintext record too");
  assert.deepEqual(la.cached!.contacts, []);

  // B, in the background (no prompt): verifies the deletion and clears its copy; it must unlock to use contacts again.
  const rb = await sync(engine(w, b, lb));
  assert.equal(rb.status, "locked");
  assert.deepEqual(rb.notes, [{ kind: "cleared" }]);
  assert.deepEqual(lb.cached!.contacts, []);
  // The next vault (B unlocks): empty, after the deletion, under a new data key.
  const again = await sync(engine(w, b, lb), { interactive: true });
  assert.deepEqual(again.status === "ready" && again.contacts, []);
  const next = await stored(w);
  assert.equal(next.seq, t.seq + 1);
  assert.equal(next.epoch, t.epoch + 1);

  // The server replays the deleted vault: refused as a rollback.
  const replay = serverApi(w, { read: async () => ({ vault: prev, recipients: [], legacy: 0 }) });
  await assert.rejects(() => sync(engine(w, b, lb, replay)), code("rollback"));
});

test("delete all: only an owner can delete (a stranger's tombstone is refused by the server and by devices)", async () => {
  const a = newDevice();
  const w = new World(a);
  const la = memLocal();
  await unlock(engine(w, a, la), null);
  await mutate(engine(w, a, la), (l) => [...l, entry("Fica")]);
  const cur = await stored(w);
  const stranger = newDevice();
  const ls = memLocal();
  await assert.rejects(() => deleteAll(engine(w, stranger, ls)), /HTTP 400/);
  assert.equal((await stored(w)).v, 2, "the vault is still there");
  // A tombstone signed by a stranger, served to the device, is not believed.
  const { deleteAllMessage } = await import("../src/lib/contacts-crypto.ts");
  const nonce = (await nonceFor({ wallet: w.wallet.toBase58() })).body.nonce as string;
  const m = deleteAllMessage({ chainTag: DEVNET_CHAIN_TAG, wallet: w.wallet, seq: cur.seq + 1, epoch: cur.epoch, at: w.clock, nonce });
  const fake: Tombstone = { v: "deleted", wallet: w.wallet.toBase58(), seq: cur.seq + 1, epoch: cur.epoch, at: w.clock, nonce, message: toBase64Url(m), proof: await passkeyProof(stranger, m) };
  const lying = serverApi(w, { read: async () => ({ vault: null, deleted: fake, recipients: [], legacy: 0 }) });
  await assert.rejects(() => sync(engine(w, a, la, lying)), code("bad-signature"));
  assert.deepEqual(la.cached!.contacts.map((c) => c.name), ["Fica"], "the copy is kept");
});

test("restore: when the server has no vault and no deletion marker, a device writes its last list back (after the version it saw) instead of an empty one", async () => {
  const a = newDevice();
  const b = newDevice();
  const w = new World(a, b);
  const [la, lb] = [memLocal(), memLocal()];
  await unlock(engine(w, a, la), null);
  await unlock(engine(w, b, lb), null);
  await sync(engine(w, a, la));
  await mutate(engine(w, a, la), (l) => [...l, entry("Salvo"), entry("Também")]);
  await sync(engine(w, b, lb));
  const lost = await stored(w);
  processMap<string, string>("contacts:memVaults").delete(w.wallet.toBase58()); // the store lost it

  const r = await sync(engine(w, a, la));
  assert.deepEqual(r.notes, [{ kind: "restored", count: 2 }]);
  const back = await stored(w);
  assert.equal(back.seq, lost.seq + 1);
  assert.equal(back.epoch, lost.epoch + 1, "a new data key");
  const rb = await sync(engine(w, b, lb));
  assert.deepEqual(rb.status === "ready" && rb.contacts.map((c) => c.name), ["Salvo", "Também"], "no rollback alarm on the other device; it was wrapped for too");
});

test("X-Wing sizes are the draft's: public key 1216 (ML-KEM-768 1184 + X25519 32), ciphertext 1120, seed 32", () => {
  const k = xwing.keygen(new Uint8Array(32).fill(1));
  assert.equal(k.publicKey.length, 1216);
  assert.equal(xwing.encapsulate(k.publicKey).cipherText.length, 1120);
  assert.equal(MLKEM_PUB_BYTES + 32, KEM_PUB_BYTES);
});
