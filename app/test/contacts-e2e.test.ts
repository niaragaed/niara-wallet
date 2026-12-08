// W7 task B: end-to-end encrypted contacts (docs/contacts-e2e-design.md). The crypto primitives, and
// the device engine running against the real server API (in-memory store) and a fake chain whose
// devices sign with real P-256 passkey assertions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { Keypair, type Connection, type PublicKey } from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519";
import { DISC } from "../src/lib/accounts.ts";
import { concat, hex, toBase64Url } from "../src/lib/bytes.ts";
import { chargeChallenge } from "../src/lib/charges.ts";
import { DEVNET_CHAIN_TAG, PROGRAM_ID, base64url, deviceHistoryPda } from "../src/lib/niara.ts";
import { contactMessage, newContactId, type Contact, type ContactFields } from "../src/lib/contacts.ts";
import {
  ContactsCryptoError,
  PAD_BYTES,
  deviceKeyFromPrf,
  newDataKey,
  newLocalDeviceKey,
  openBox,
  recipientMessage,
  recipientValid,
  sealBox,
  unwrapKey,
  vaultMessage,
  wrapKey,
  type ContactEntry,
  type DeviceKey,
  type Recipient,
  type Vault,
} from "../src/lib/contacts-crypto.ts";
import { activeDevices } from "../src/lib/charge-verify.ts";
import { ContactsNeedSession, VaultConflict, mutate, sync, unlock, type CachedState, type ContactsApi, type EngineDeps, type LocalStore } from "../src/lib/contacts-engine.ts";
import { guard, nonceFor, contactsFor, type ApiResult } from "../src/lib/server/charges-api.ts";
import { vaultAction, vaultFor } from "../src/lib/server/contacts-vault-api.ts";
import { saveContact as seedPlaintext } from "../src/lib/server/charge-store.ts";
import { getVaultRaw, legacyCount } from "../src/lib/server/contacts-vault-store.ts";

delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.KV_REST_API_URL;

const NOW = 1_800_000_000;
const u32 = (n: number) => Uint8Array.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24]);
const i64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigInt64(0, n, true);
  return b;
};

// ------------------------------------------------------------------ a wallet with passkey devices

interface Device {
  pubkey: Uint8Array;
  hex: string;
  key: KeyObject;
  /** SHA-256 of the passkey's credential id, as on-chain. */
  cred: Uint8Array;
}

function newDevice(): Device {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = publicKey.export({ format: "jwk" });
  const pubkey = new Uint8Array([Buffer.from(jwk.y!, "base64url")[31]! & 1 ? 3 : 2, ...Buffer.from(jwk.x!, "base64url")]);
  return { pubkey, hex: hex(pubkey), key: privateKey, cred: createHash("sha256").update(Keypair.generate().publicKey.toBytes()).digest() };
}

async function passkeyProof(d: Device, message: Uint8Array) {
  const clientDataJSON = Buffer.from(`{"type":"webauthn.get","challenge":"${base64url(await chargeChallenge(message))}","origin":"http://localhost:3000","crossOrigin":false}`);
  const authenticatorData = Buffer.concat([createHash("sha256").update("localhost").digest(), Buffer.from([0x05]), Buffer.alloc(4)]);
  const sig = sign("sha256", Buffer.concat([authenticatorData, createHash("sha256").update(clientDataJSON).digest()]), { key: d.key, dsaEncoding: "der" });
  return { kind: "passkey" as const, passkey: d.hex, authenticatorData: toBase64Url(authenticatorData), clientDataJSON: toBase64Url(clientDataJSON), signature: toBase64Url(sig) };
}

/** A wallet on a fake chain: current devices, and the on-chain device history (spec §7) once a device was removed. */
class World {
  readonly wallet: PublicKey = Keypair.generate().publicKey;
  devices: Device[];
  history: { pubkey: Uint8Array; addedAt: number; removedAt: number }[] = [];
  clock = NOW;
  constructor(...devices: Device[]) {
    this.devices = devices;
  }
  remove(d: Device) {
    this.devices = this.devices.filter((x) => x !== d);
    if (this.history.length === 0) for (const x of [...this.devices, d]) this.history.push({ pubkey: x.pubkey, addedAt: NOW - 1000, removedAt: 0 });
    // The removal lands after everything written so far.
    this.clock += 10;
    this.history.find((h) => hex(h.pubkey) === d.hex)!.removedAt = this.clock;
    this.clock += 10;
  }
  get chain(): Connection {
    return {
      getAccountInfo: async (key: PublicKey) => {
        if (key.equals(this.wallet)) {
          const keys = this.devices.flatMap((d) => [d.pubkey, d.cred]);
          const data = concat(DISC.wallet, new Uint8Array(32), u32(this.devices.length), ...keys, i64(0n), Uint8Array.of(255), Uint8Array.of(1), i64(0n), i64(0n), i64(0n), u32(0));
          return { owner: PROGRAM_ID, data: Buffer.from(data), lamports: 1, executable: false };
        }
        if (key.equals(deviceHistoryPda(this.wallet)) && this.history.length > 0) {
          const entries = this.history.flatMap((h) => [h.pubkey, i64(BigInt(h.addedAt)), i64(BigInt(h.removedAt))]);
          const data = concat(DISC.deviceHistory, Uint8Array.of(1), this.wallet.toBytes(), Uint8Array.of(255), u32(this.history.length), ...entries);
          return { owner: PROGRAM_ID, data: Buffer.from(data), lamports: 1, executable: false };
        }
        return null;
      },
    } as unknown as Connection;
  }
  serverDeps() {
    return { connection: this.chain, nowSec: this.clock };
  }
}

function memLocal(): LocalStore & { cached: CachedState | null; key: DeviceKey | null } {
  const s = {
    key: null as DeviceKey | null,
    cached: null as CachedState | null,
    async device() {
      return s.key;
    },
    async saveDevice(k: DeviceKey) {
      s.key = k;
      s.cached = null;
      return true;
    },
    async cache() {
      return s.cached ? { ...s.cached, contacts: s.cached.contacts.map((c) => ({ ...c })) } : null;
    },
    async saveCache(c: CachedState) {
      s.cached = c;
    },
  };
  return s;
}

const fail = (r: ApiResult) => new Error(`HTTP ${r.status}: ${JSON.stringify(r.body)}`);

/** The engine's server, straight on the server API (what the route does, without HTTP and the cookie). */
function serverApi(w: World, over: Partial<ContactsApi> = {}): ContactsApi {
  const wallet = w.wallet.toBase58();
  const post = async (body: Record<string, unknown>) => {
    const r = await guard(() => vaultAction(w.serverDeps(), { wallet, ...body }));
    if (r.status === 409 && (r.body.code === "conflict" || r.body.code === "busy")) throw new VaultConflict();
    if (r.status !== 200) throw fail(r);
    return r.body;
  };
  return {
    read: async () => (await vaultFor(wallet)).body as never,
    writeVault: async (vault, prevSeq) => void (await post({ action: "vault", vault, prevSeq })),
    writeRecipient: async (recipient) => void (await post({ action: "recipient", recipient })),
    legacy: async () => (await contactsFor(wallet)).body.contacts as Contact[],
    deleteLegacy: async (p) => void (await post({ action: "delete-legacy", ...p })),
    nonce: async () => (await nonceFor({ wallet })).body.nonce as string,
    ...over,
  };
}

function engine(w: World, d: Device, local: LocalStore, api: ContactsApi = serverApi(w)): EngineDeps {
  return { wallet: w.wallet, chainTag: DEVNET_CHAIN_TAG, chain: w.chain, api, signer: { device: d.hex, cred: hex(d.cred), prove: (m) => passkeyProof(d, m), assert: (m) => passkeyProof(d, m) }, local, now: () => w.clock };
}

const entry = (name: string, over: Partial<ContactEntry> = {}): ContactEntry => {
  const address = Keypair.generate().publicKey.toBase58();
  return { id: newContactId(), name, kind: "address", target: address, address, fav: false, at: NOW, ...over };
};
const prfBytes = (seed: number) => new Uint8Array(32).fill(seed);

// ------------------------------------------------------------------ envelope

test("envelope: the list round-trips; every write has a fresh IV; plaintext is padded to 1 KiB steps", async () => {
  const wallet = Keypair.generate().publicKey;
  const dk = newDataKey();
  const ctx = { chainTag: DEVNET_CHAIN_TAG, wallet, epoch: 1, seq: 1 };
  const list = [entry("Maria", { fav: true }), entry("João")];
  const a = await sealBox(dk, list, ctx);
  const b = await sealBox(dk, list, ctx);
  assert.notEqual(a.iv, b.iv, "a fresh 96-bit IV per write");
  assert.notEqual(a.ct, b.ct);
  assert.deepEqual(await openBox(dk, a, ctx), list);
  assert.equal((Buffer.from(a.ct, "base64url").length - 16) % PAD_BYTES, 0, "ciphertext = padded plaintext + 16-byte tag");
  // One contact or three: the same size step (a contact is about 200 bytes of JSON).
  const small = await sealBox(dk, [entry("A")], ctx);
  const three = await sealBox(dk, [1, 2, 3].map((i) => entry(`N${i}`)), ctx);
  assert.equal(small.ct.length, three.ct.length);
});

test("tamper: a flipped ciphertext byte, another IV, another header (seq, epoch, wallet) or another key fails the GCM tag", async () => {
  const wallet = Keypair.generate().publicKey;
  const dk = newDataKey();
  const ctx = { chainTag: DEVNET_CHAIN_TAG, wallet, epoch: 3, seq: 7 };
  const box = await sealBox(dk, [entry("Maria")], ctx);
  const ct = Buffer.from(box.ct, "base64url");
  ct[10]! ^= 1;
  const isTag = (e: unknown) => e instanceof ContactsCryptoError && e.code === "bad-tag";
  await assert.rejects(() => openBox(dk, { ...box, ct: toBase64Url(ct) }, ctx), isTag);
  await assert.rejects(() => openBox(dk, { ...box, iv: toBase64Url(new Uint8Array(12)) }, ctx), isTag);
  await assert.rejects(() => openBox(dk, box, { ...ctx, seq: 6 }), isTag, "an old box under a new header");
  await assert.rejects(() => openBox(dk, box, { ...ctx, epoch: 2 }), isTag);
  await assert.rejects(() => openBox(dk, box, { ...ctx, wallet: Keypair.generate().publicKey }), isTag);
  await assert.rejects(() => openBox(newDataKey(), box, ctx), isTag);
});

test("a name that looks like a document number is refused inside the list too", async () => {
  const dk = newDataKey();
  const ctx = { chainTag: DEVNET_CHAIN_TAG, wallet: Keypair.generate().publicKey, epoch: 1, seq: 1 };
  await assert.rejects(() => sealBox(dk, [entry("123.456.789-09")], ctx));
});

// ------------------------------------------------------------------ wraps and device keys

test("wrap/unwrap with a PRF-derived device key: same passkey output, same key on any device; another wallet, another key", async () => {
  const wallet = Keypair.generate().publicKey;
  const phone = await deviceKeyFromPrf(prfBytes(9), wallet);
  const laptop = await deviceKeyFromPrf(prfBytes(9), wallet); // the same synced passkey elsewhere
  assert.equal(phone.kind, "prf");
  assert.deepEqual(phone.pub, laptop.pub);
  assert.equal(phone.privateKey.extractable, false, "the private key never leaves WebCrypto");
  assert.notDeepEqual((await deviceKeyFromPrf(prfBytes(9), Keypair.generate().publicKey)).pub, phone.pub, "per wallet");
  assert.notDeepEqual((await deviceKeyFromPrf(prfBytes(8), wallet)).pub, phone.pub);
  const input = prfBytes(5);
  await deviceKeyFromPrf(input, wallet);
  assert.ok(input.every((b) => b === 0), "the PRF output is wiped after use");

  const dk = newDataKey();
  const ctx = { chainTag: DEVNET_CHAIN_TAG, wallet, epoch: 1 };
  const w = await wrapKey(dk, phone.pub, ctx);
  assert.deepEqual(await unwrapKey([w], laptop, ctx), dk, "opened directly on the other device");
});

test("wrap/unwrap with a local (IndexedDB) device key; another device, a tampered wrap or another epoch is refused", async () => {
  const wallet = Keypair.generate().publicKey;
  const mine = await newLocalDeviceKey();
  const other = await newLocalDeviceKey();
  assert.equal(mine.privateKey.extractable, false);
  const dk = newDataKey();
  const ctx = { chainTag: DEVNET_CHAIN_TAG, wallet, epoch: 4 };
  const w = await wrapKey(dk, mine.pub, ctx);
  assert.deepEqual(await unwrapKey([w], mine, ctx), dk);
  await assert.rejects(() => unwrapKey([w], other, ctx), (e: unknown) => e instanceof ContactsCryptoError && e.code === "no-wrap");
  await assert.rejects(() => unwrapKey([{ ...w, to: hex(other.pub) }], other, ctx), (e: unknown) => e instanceof ContactsCryptoError && e.code === "bad-tag", "a wrap readdressed to another key");
  const ct = Buffer.from(w.ct, "base64url");
  ct[0]! ^= 1;
  await assert.rejects(() => unwrapKey([{ ...w, ct: toBase64Url(ct) }], mine, ctx), (e: unknown) => e instanceof ContactsCryptoError && e.code === "bad-tag");
  await assert.rejects(() => unwrapKey([w], mine, { ...ctx, epoch: 5 }), (e: unknown) => e instanceof ContactsCryptoError && e.code === "bad-tag");
});

// ------------------------------------------------------------------ devices, grants, rotation

test("first device creates the vault; the server stores ciphertext only; the same passkey (PRF) opens it directly elsewhere", async () => {
  const a = newDevice();
  const w = new World(a);
  const phone = memLocal();
  const r = await unlock(engine(w, a, phone), prfBytes(1));
  assert.equal(r.status, "ready");
  await mutate(engine(w, a, phone), (l) => [...l, entry("Maria Secreta")]);
  const raw = (await getVaultRaw(w.wallet.toBase58()))!;
  assert.doesNotMatch(raw, /Maria|Secreta/, "no name in what the server holds");
  assert.match(raw, /"proof":\{"kind":"passkey"/, "the ciphertext is owner-signed");

  const laptop = memLocal();
  const r2 = await unlock(engine(w, a, laptop), prfBytes(1));
  assert.equal(r2.status, "ready");
  assert.deepEqual(r2.status === "ready" && r2.contacts.map((c) => c.name), ["Maria Secreta"]);
  assert.equal(r2.notes.length, 0, "no grant needed: the PRF key was already wrapped");
});

test("a new device without a wrap is pending until a device holding the key opens contacts, which grants it", async () => {
  const a = newDevice();
  const b = newDevice();
  const w = new World(a, b);
  const la = memLocal();
  await unlock(engine(w, a, la), null);
  await mutate(engine(w, a, la), (l) => [...l, entry("Padaria")]);
  const lb = memLocal();
  assert.equal((await unlock(engine(w, b, lb), null)).status, "pending");
  const granted = await sync(engine(w, a, la));
  assert.deepEqual(granted.notes, [{ kind: "granted", count: 1 }]);
  const rb = await sync(engine(w, b, lb));
  assert.equal(rb.status, "ready");
  assert.deepEqual(rb.status === "ready" && rb.contacts.map((c) => c.name), ["Padaria"]);
});

test("rotation on device removal: new data key and epoch, wrapped only for the remaining devices; the removed one cannot read new writes", async () => {
  const a = newDevice();
  const b = newDevice();
  const c = newDevice();
  const w = new World(a, b, c);
  const [la, lb, lc] = [memLocal(), memLocal(), memLocal()];
  await unlock(engine(w, a, la), prfBytes(3));
  await unlock(engine(w, b, lb), null);
  await unlock(engine(w, c, lc), null);
  await sync(engine(w, a, la)); // grants b and c
  assert.equal((await sync(engine(w, b, lb))).status, "ready");
  await mutate(engine(w, b, lb), (l) => [...l, entry("Antes")]);
  const oldDk = lb.cached!.dk;
  const before = JSON.parse((await getVaultRaw(w.wallet.toBase58()))!) as Vault;

  w.remove(b); // D3: removal confirmed on-chain
  const r = await sync(engine(w, a, la));
  assert.deepEqual(r.notes, [{ kind: "rotated" }]);
  await mutate(engine(w, a, la), (l) => [...l, entry("Depois")]);
  const after = JSON.parse((await getVaultRaw(w.wallet.toBase58()))!) as Vault;
  assert.equal(after.epoch, before.epoch + 1);
  assert.deepEqual(after.wraps.map((x) => x.to).sort(), [hex(la.key!.pub), hex(lc.key!.pub)].sort(), "wrapped for a and c only");
  await assert.rejects(() => unwrapKey(after.wraps, lb.key!, { chainTag: DEVNET_CHAIN_TAG, wallet: w.wallet, epoch: after.epoch }), (e: unknown) => e instanceof ContactsCryptoError && e.code === "no-wrap");
  await assert.rejects(() => openBox(oldDk, after.box, { chainTag: DEVNET_CHAIN_TAG, wallet: w.wallet, epoch: after.epoch, seq: after.seq }), (e: unknown) => e instanceof ContactsCryptoError && e.code === "bad-tag", "the old key does not open the new list");
  // The server dropped the removed device's enrollment; c still opens everything.
  assert.ok(!((await vaultFor(w.wallet.toBase58())).body.recipients as { device: string }[]).some((x) => x.device === b.hex));
  const rc = await sync(engine(w, c, lc));
  assert.deepEqual(rc.status === "ready" && rc.contacts.map((x) => x.name), ["Antes", "Depois"]);
  // The removed device can no longer enroll.
  await assert.rejects(() => unlock(engine(w, b, memLocal()), null), /not on the wallet|not a device|removed/);
});

test("tamper detection at the engine: an altered vault (box, wraps, epoch) or signature is refused; a replayed older vault is a rollback", async () => {
  const a = newDevice();
  const w = new World(a);
  const la = memLocal();
  await unlock(engine(w, a, la), null);
  await mutate(engine(w, a, la), (l) => [...l, entry("Um")]);
  const v1 = JSON.parse((await getVaultRaw(w.wallet.toBase58()))!) as Vault;
  await mutate(engine(w, a, la), (l) => [...l, entry("Dois")]);
  const v2 = JSON.parse((await getVaultRaw(w.wallet.toBase58()))!) as Vault;

  const serve = (vault: Vault) => serverApi(w, { read: async () => ({ ...((await vaultFor(w.wallet.toBase58())).body as never as object), vault }) as never });
  const badSig = (e: unknown) => e instanceof ContactsCryptoError && e.code === "bad-signature";
  const ct = Buffer.from(v2.box.ct, "base64url");
  ct[5]! ^= 1;
  await assert.rejects(() => sync(engine(w, a, la, serve({ ...v2, box: { ...v2.box, ct: toBase64Url(ct) } }))), badSig, "box changed");
  await assert.rejects(() => sync(engine(w, a, la, serve({ ...v2, epoch: v2.epoch + 1 }))), badSig, "header changed");
  await assert.rejects(() => sync(engine(w, a, la, serve({ ...v2, wraps: v1.wraps }))), badSig, "wraps swapped");
  const sig = Buffer.from((v2.proof as { signature: string }).signature, "base64url");
  sig[sig.length - 3]! ^= 1;
  await assert.rejects(() => sync(engine(w, a, la, serve({ ...v2, proof: { ...v2.proof, signature: toBase64Url(sig) } as Vault["proof"] }))), badSig, "signature changed");
  // A re-signed vault by someone who is not a device of the wallet.
  const stranger = newDevice();
  const forged = { ...v2, proof: await passkeyProof(stranger, await vaultMessage({ chainTag: DEVNET_CHAIN_TAG, wallet: w.wallet, epoch: v2.epoch, seq: v2.seq, wraps: v2.wraps, box: v2.box, at: v2.at, nonce: v2.nonce })) };
  await assert.rejects(() => sync(engine(w, a, la, serve(forged))), badSig);
  // The server serves the older (validly signed) version: this browser already saw a newer one.
  await assert.rejects(() => sync(engine(w, a, la, serve(v1))), (e: unknown) => e instanceof ContactsCryptoError && e.code === "rollback");
});

test("server: a vault write must be owner-signed (never an agent), at exactly seq + 1, never at an older epoch", async () => {
  const a = newDevice();
  const w = new World(a);
  const la = memLocal();
  await unlock(engine(w, a, la), null);
  const cur = JSON.parse((await getVaultRaw(w.wallet.toBase58()))!) as Vault;
  const wallet = w.wallet.toBase58();
  const nonce = async () => (await nonceFor({ wallet })).body.nonce as string;
  const remake = async (over: Partial<Vault>) => {
    const v = { ...cur, ...over, nonce: await nonce(), at: w.clock };
    const m = await vaultMessage({ chainTag: DEVNET_CHAIN_TAG, wallet: w.wallet, epoch: v.epoch, seq: v.seq, wraps: v.wraps, box: v.box, at: v.at, nonce: v.nonce });
    return { v: { ...v, message: toBase64Url(m) }, m };
  };
  const agent = Keypair.generate();
  const x = await remake({ seq: cur.seq + 1 });
  const byAgent = await guard(() => vaultAction(w.serverDeps(), { action: "vault", wallet, prevSeq: cur.seq, vault: { ...x.v, proof: { kind: "agent", agent: agent.publicKey.toBase58(), signature: toBase64Url(ed25519.sign(x.m, agent.secretKey.subarray(0, 32))) } } }));
  assert.equal(byAgent.status, 400);
  const y = await remake({ seq: cur.seq + 2 });
  const skip = await guard(async () => vaultAction(w.serverDeps(), { action: "vault", wallet, prevSeq: cur.seq + 1, vault: { ...y.v, proof: await passkeyProof(a, y.m) } }));
  assert.equal(skip.status, 409, "the stored version is not prevSeq");
  const z = await remake({ seq: cur.seq + 1 });
  const stale = await guard(async () => vaultAction(w.serverDeps(), { action: "vault", wallet, prevSeq: cur.seq - 1, vault: { ...z.v, proof: await passkeyProof(a, z.m) } }));
  assert.equal(stale.status, 400);
  const older = await remake({ seq: cur.seq + 1, epoch: 0 });
  const back = await guard(async () => vaultAction(w.serverDeps(), { action: "vault", wallet, prevSeq: cur.seq, vault: { ...older.v, proof: await passkeyProof(a, older.m) } }));
  assert.equal(back.status, 400);
});

test("two devices writing at once: the later write sees a conflict and applies its change to the newer list", async () => {
  const a = newDevice();
  const w = new World(a);
  const [l1, l2] = [memLocal(), memLocal()];
  await unlock(engine(w, a, l1), prfBytes(7));
  await unlock(engine(w, a, l2), prfBytes(7));
  let raced = false;
  // Browser 2 reads, then browser 1 writes before browser 2's write lands.
  const api2 = serverApi(w, {
    writeVault: async (v, prev) => {
      if (!raced) {
        raced = true;
        await mutate(engine(w, a, l1), (l) => [...l, entry("Primeiro")]);
      }
      await serverApi(w).writeVault(v, prev);
    },
  });
  const out = await mutate(engine(w, a, l2, api2), (l) => [...l, entry("Segundo")]);
  assert.deepEqual(out.map((c) => c.name).sort(), ["Primeiro", "Segundo"]);
});

test("without the charges session the engine says so (the screen keeps the cached list)", async () => {
  const a = newDevice();
  const w = new World(a);
  const la = memLocal();
  await unlock(engine(w, a, la), null);
  await mutate(engine(w, a, la), (l) => [...l, entry("Cache")]);
  const closed = serverApi(w, {
    read: async () => {
      throw new ContactsNeedSession();
    },
  });
  await assert.rejects(() => sync(engine(w, a, la, closed)), ContactsNeedSession);
  assert.deepEqual((await la.cache())!.contacts.map((c) => c.name), ["Cache"]);
});

// ------------------------------------------------------------------ migration from the plaintext store

async function seedLegacy(w: World, d: Device, fields: ContactFields) {
  const nonce = (await nonceFor({ wallet: w.wallet.toBase58() })).body.nonce as string;
  const message = contactMessage({ chainTag: DEVNET_CHAIN_TAG, wallet: w.wallet, op: "save", id: fields.id, fields, at: w.clock, nonce });
  const c: Contact = { ...fields, wallet: w.wallet.toBase58(), at: w.clock, nonce, message: toBase64Url(message), proof: await passkeyProof(d, message) };
  await seedPlaintext(c, 200);
}
const legacyFields = (name: string): ContactFields => {
  const address = Keypair.generate().publicKey.toBase58();
  return { id: newContactId(), name, kind: "address", target: address, address };
};

test("migration: plaintext records move into the vault, are read back and checked, then the plaintext hash is deleted on the server", async () => {
  const a = newDevice();
  const w = new World(a);
  const [m1, m2] = [legacyFields("Maria"), legacyFields("José")];
  await seedLegacy(w, a, m1);
  await seedLegacy(w, a, m2);
  assert.equal(await legacyCount(w.wallet.toBase58()), 2);
  const la = memLocal();
  const r = await unlock(engine(w, a, la), null);
  assert.equal(r.status, "ready");
  assert.deepEqual(r.notes, [{ kind: "migrated", count: 2 }]);
  assert.deepEqual(r.status === "ready" && r.contacts.map((c) => c.id).sort(), [m1.id, m2.id].sort());
  assert.equal(await legacyCount(w.wallet.toBase58()), 0, "DEL niara-wallet:contacts:<wallet>");
  assert.deepEqual((await contactsFor(w.wallet.toBase58())).body.contacts, []);
  assert.doesNotMatch((await getVaultRaw(w.wallet.toBase58()))!, /Maria|José/);
});

test("migration failure paths keep the plaintext and retry next time; nothing is lost", async () => {
  const a = newDevice();
  const w = new World(a);
  const m1 = legacyFields("Fica");
  await seedLegacy(w, a, m1);
  const la = memLocal();
  const wallet = w.wallet.toBase58();

  // 1. The vault write fails (network): plaintext kept.
  let writes = 0;
  const flaky = serverApi(w, {
    writeVault: async (v, prev) => {
      if (++writes === 2) throw new Error("network down");
      await serverApi(w).writeVault(v, prev);
    },
  });
  const r1 = await unlock(engine(w, a, la, flaky), null);
  assert.equal(r1.notes[0]?.kind, "legacy-kept");
  assert.equal(await legacyCount(wallet), 1);

  // 2. The read-back does not hold the contact (a server that drops the write): plaintext kept.
  let reads = 0;
  const lying = serverApi(w, {
    writeVault: async () => {},
    read: async () => {
      reads++;
      return (await vaultFor(wallet)).body as never;
    },
  });
  const r2 = await sync(engine(w, a, la, lying));
  assert.equal(r2.notes[0]?.kind, "legacy-kept");
  assert.ok(reads >= 2, "it read the vault back");
  assert.equal(await legacyCount(wallet), 1);

  // 3. The deletion fails: the contact is in the vault, the plaintext is still there.
  const noDelete = serverApi(w, {
    deleteLegacy: async () => {
      throw new Error("server error");
    },
  });
  const r3 = await sync(engine(w, a, la, noDelete));
  assert.equal(r3.notes[0]?.kind, "legacy-kept");
  assert.equal(await legacyCount(wallet), 1);
  assert.ok(r3.status === "ready" && r3.contacts.some((c) => c.id === m1.id));

  // 4. Next time everything works: deleted, and the contact appears once.
  const r4 = await sync(engine(w, a, la));
  assert.deepEqual(r4.notes, [{ kind: "migrated", count: 0 }]);
  assert.equal(await legacyCount(wallet), 0);
  assert.equal(r4.status === "ready" && r4.contacts.filter((c) => c.id === m1.id).length, 1);
});

test("server: the plaintext hash is deleted only with an owner signature and once a vault holds the contacts", async () => {
  const a = newDevice();
  const w = new World(a);
  await seedLegacy(w, a, legacyFields("Guardado"));
  const wallet = w.wallet.toBase58();
  const nonce = (await nonceFor({ wallet })).body.nonce as string;
  const { legacyDeleteMessage } = await import("../src/lib/contacts-crypto.ts");
  const m = legacyDeleteMessage({ chainTag: DEVNET_CHAIN_TAG, wallet: w.wallet, seq: 1, at: w.clock, nonce });
  const noVault = await guard(async () => vaultAction(w.serverDeps(), { action: "delete-legacy", wallet, seq: 1, at: w.clock, nonce, proof: await passkeyProof(a, m) }));
  assert.equal(noVault.status, 409);
  assert.equal(await legacyCount(wallet), 1);
  const stranger = newDevice();
  await unlock(engine(w, a, memLocal(), serverApi(w, { legacy: async () => [] , deleteLegacy: async () => {} })), null);
  const n2 = (await nonceFor({ wallet })).body.nonce as string;
  const m2 = legacyDeleteMessage({ chainTag: DEVNET_CHAIN_TAG, wallet: w.wallet, seq: 1, at: w.clock, nonce: n2 });
  const notOwner = await guard(async () => vaultAction(w.serverDeps(), { action: "delete-legacy", wallet, seq: 1, at: w.clock, nonce: n2, proof: await passkeyProof(stranger, m2) }));
  assert.equal(notOwner.status, 400);
  assert.equal(await legacyCount(wallet), 1);
});

// ------------------------------------------------------------------ W7b: device-key binding

/** The vault as stored on the server now. */
const stored = async (w: World) => JSON.parse((await getVaultRaw(w.wallet.toBase58()))!) as Vault;

/** A server that answers reads with `edit(snapshot)` (a compromised operator) and is honest otherwise. */
function lyingServer(w: World, edit: (recipients: Recipient[]) => Recipient[]): ContactsApi {
  const honest = serverApi(w);
  return { ...honest, read: async () => {
    const snap = await honest.read();
    return { ...snap, recipients: edit(snap.recipients) };
  } };
}

/** A device enrollment of `pub` signed by `signer`'s passkey, naming `device` and `cred` (both may be lies). */
async function enrollment(w: World, signer: Device, pub: Uint8Array, over: { device?: string; cred?: string; kind?: "prf" | "local" } = {}): Promise<Recipient> {
  const base = { device: over.device ?? signer.hex, cred: over.cred ?? hex(signer.cred), pub: hex(pub), kind: over.kind ?? ("local" as const), at: w.clock, nonce: (await nonceFor({ wallet: w.wallet.toBase58() })).body.nonce as string };
  const message = recipientMessage({ chainTag: DEVNET_CHAIN_TAG, wallet: w.wallet, ...base });
  return { ...base, message: toBase64Url(message), proof: await passkeyProof(signer, message) };
}

test("binding: recipientValid accepts only the device's own passkey assertion over its key and on-chain credential, for an active device", async () => {
  const a = newDevice();
  const b = newDevice();
  const outsider = newDevice();
  const w = new World(a, b);
  const active = await activeDevices(w.chain, w.wallet);
  const key = (await newLocalDeviceKey()).pub;
  const ok = await enrollment(w, b, key);
  assert.equal(await recipientValid(w.chain, w.wallet, ok, active), true, "b's own passkey over b's key and credential");

  const attacker = (await newLocalDeviceKey()).pub;
  const cases: [string, Recipient][] = [
    ["the public key swapped after signing", { ...ok, pub: hex(attacker) }],
    ["another credential id hash than on-chain", await enrollment(w, b, key, { cred: hex(a.cred) })],
    ["signed by another device of the wallet in b's name", await enrollment(w, a, attacker, { device: b.hex, cred: hex(b.cred) })],
    ["signed by a passkey that is not on the wallet", await enrollment(w, outsider, attacker, { device: b.hex, cred: hex(b.cred) })],
    ["an outsider enrolling itself", await enrollment(w, outsider, attacker)],
    ["a v1 record (no credential hash in what was signed)", { ...ok, message: toBase64Url(new Uint8Array(32)) }],
    ["a session-key proof instead of the passkey", { ...ok, proof: { kind: "session", delegation: {} as never, signature: ok.proof.kind === "passkey" ? ok.proof.signature : "" } }],
  ];
  for (const [why, r] of cases) assert.equal(await recipientValid(w.chain, w.wallet, r, active), false, why);

  w.remove(b);
  assert.equal(await recipientValid(w.chain, w.wallet, ok, await activeDevices(w.chain, w.wallet)), false, "a removed device's binding no longer counts");
});

test("binding: a public key the server substitutes is refused and nothing is wrapped for it (grant and rotation)", async () => {
  const a = newDevice();
  const b = newDevice();
  const w = new World(a, b);
  const la = memLocal();
  await unlock(engine(w, a, la), null);
  await mutate(engine(w, a, la), (l) => [...l, entry("Padaria")]);
  const lb = memLocal();
  assert.equal((await unlock(engine(w, b, lb), null)).status, "pending");

  // The operator swaps b's enrolled key for its own (keeping b's signature), and adds a key it signed nowhere.
  const attacker = (await newLocalDeviceKey()).pub;
  const forged = await enrollment(w, newDevice(), attacker, { device: b.hex, cred: hex(b.cred) });
  const lying = lyingServer(w, (rs) => [...rs.map((r) => (r.device === b.hex ? { ...r, pub: hex(attacker) } : r)), forged]);
  const before = await stored(w);
  const r = await sync(engine(w, a, la, lying));
  assert.equal(r.status, "ready");
  assert.deepEqual(r.notes, [], "no grant to a substituted key");
  const after = await stored(w);
  assert.equal(after.seq, before.seq, "nothing was written");
  assert.ok(!after.wraps.some((x) => x.to === hex(attacker)), "no wrap for the substituted key");

  // With the honest list, b's real key is granted, and only it.
  assert.deepEqual((await sync(engine(w, a, la))).notes, [{ kind: "granted", count: 1 }]);
  assert.deepEqual((await stored(w)).wraps.map((x) => x.to).sort(), [hex(la.key!.pub), hex(lb.key!.pub)].sort());

  // A rotation (a third device removed) never wraps for a substituted key either.
  const c = newDevice();
  w.devices.push(c);
  const lc = memLocal();
  await unlock(engine(w, c, lc), null);
  await sync(engine(w, a, la));
  w.remove(c);
  const rot = await sync(engine(w, a, la, lyingServer(w, (rs) => rs.map((x) => (x.device === b.hex ? { ...x, pub: hex(attacker) } : x)))));
  assert.deepEqual(rot.notes, [{ kind: "rotated" }]);
  const rotated = await stored(w);
  assert.deepEqual(rotated.wraps.map((x) => x.to), [hex(la.key!.pub)], "rotation wraps only verified keys: b's record was tampered with, the attacker's key got nothing");
  // b's honest record is back on the next read: b is granted the new key automatically.
  assert.deepEqual((await sync(engine(w, a, la))).notes, [{ kind: "granted", count: 1 }]);
  assert.equal((await sync(engine(w, b, lb))).status, "ready");
});

test("binding: the server refuses an enrollment that is not the device's own passkey assertion over its on-chain credential", async () => {
  const a = newDevice();
  const b = newDevice();
  const w = new World(a, b);
  const key = (await newLocalDeviceKey()).pub;
  const write = (recipient: Recipient) => guard(() => vaultAction(w.serverDeps(), { wallet: w.wallet.toBase58(), action: "recipient", recipient }));
  assert.equal((await write(await enrollment(w, b, key))).status, 200);
  for (const r of [await enrollment(w, b, key, { cred: hex(a.cred) }), await enrollment(w, a, key, { device: b.hex, cred: hex(b.cred) }), await enrollment(w, newDevice(), key)]) {
    assert.notEqual((await write(r)).status, 200);
  }
  const removed = await enrollment(w, b, (await newLocalDeviceKey()).pub);
  w.remove(b);
  assert.notEqual((await write(removed)).status, 200, "a removed device cannot enroll");
});

test("automatic grants: a device removed before it was granted never receives the key, even if the server still lists it", async () => {
  const a = newDevice();
  const b = newDevice();
  const w = new World(a, b);
  const la = memLocal();
  await unlock(engine(w, a, la), null);
  const lb = memLocal();
  assert.equal((await unlock(engine(w, b, lb), null)).status, "pending");
  const kept = (await vaultFor(w.wallet.toBase58())).body.recipients as Recipient[];
  w.remove(b);
  // The server keeps serving b's (once valid) enrollment.
  const r = await sync(engine(w, a, la, lyingServer(w, () => kept)));
  assert.deepEqual(r.notes, [], "no grant");
  assert.deepEqual((await stored(w)).wraps.map((x) => x.to), [hex(la.key!.pub)]);
  assert.deepEqual((await sync(engine(w, a, la))).notes, []);
  assert.deepEqual((await stored(w)).wraps.map((x) => x.to), [hex(la.key!.pub)]);
});

test("binding prompts only when the user acts: a background sync with an unsigned binding is locked and writes nothing", async () => {
  const a = newDevice();
  const w = new World(a);
  const la = memLocal();
  await unlock(engine(w, a, la), null);
  const seq = (await stored(w)).seq;
  let prompts = 0;
  const counting = (): EngineDeps => {
    const d = engine(w, a, la, lyingServer(w, () => []));
    return { ...d, signer: { ...d.signer, assert: (m) => (prompts++, passkeyProof(a, m)) } };
  };
  // The server lost (or never had a valid) enrollment for this device: e.g. a pre-W7b record.
  assert.equal((await sync(counting())).status, "locked");
  assert.equal(prompts, 0, "no passkey prompt without a user action");
  assert.equal((await stored(w)).seq, seq);
  // The unlock button (interactive): one prompt signs the binding of the SAME key; the list opens.
  const r = await sync(counting(), { interactive: true });
  assert.equal(r.status, "ready");
  assert.equal(prompts, 1);
});

test("the single-device notice: only when the wallet's one device keeps its key in this browser (no PRF)", async () => {
  const sole = async (prf: Uint8Array | null, devices: number) => {
    const ds = Array.from({ length: devices }, () => newDevice());
    const w = new World(...ds);
    const r = await unlock(engine(w, ds[0]!, memLocal()), prf);
    assert.equal(r.status, "ready");
    return r.status === "ready" && r.soleLocalDevice;
  };
  assert.equal(await sole(null, 1), true, "one device, IndexedDB key");
  assert.equal(await sole(prfBytes(9), 1), false, "one device, PRF key (the passkey re-derives it)");
  assert.equal(await sole(null, 2), false, "two devices");
  assert.equal(await sole(prfBytes(9), 2), false);

  // Down to one device after a removal: the notice appears.
  const a = newDevice();
  const b = newDevice();
  const w = new World(a, b);
  const la = memLocal();
  const first = await unlock(engine(w, a, la), null);
  assert.equal(first.status === "ready" && first.soleLocalDevice, false);
  w.remove(b);
  const after = await sync(engine(w, a, la));
  assert.equal(after.status === "ready" && after.soleLocalDevice, true);
});
