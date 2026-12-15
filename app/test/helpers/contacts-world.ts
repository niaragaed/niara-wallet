// The encrypted-contacts test world (contacts-e2e.test.ts, contacts-pq.test.ts): a wallet on a fake
// chain whose devices sign with real P-256 passkey assertions, the engine's server straight on the
// real server API (in-memory store), an in-memory browser store, and a WebCrypto shim that plays a
// browser with native MLKEM768-X25519 (Node 22 has none) so the native KEM path runs in unit tests.
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { Keypair, type Connection, type PublicKey } from "@solana/web3.js";
import { ml_kem768_x25519 as xwing } from "@noble/post-quantum/hybrid.js";
import { DISC } from "../../src/lib/accounts.ts";
import { concat, fromBase64Url, hex, toBase64Url } from "../../src/lib/bytes.ts";
import { chargeChallenge, delegationMessage, type WriteProof } from "../../src/lib/charges.ts";
import { parseDelegation } from "../../src/lib/charge-verify.ts";
import { generateSessionKey, signWithSessionKey } from "../../src/lib/charge-session-key.ts";
import { DEVNET_CHAIN_TAG, PROGRAM_ID, base64url, deviceHistoryPda } from "../../src/lib/niara.ts";
import { newContactId, type Contact } from "../../src/lib/contacts.ts";
import { KEM_ALG, LOCAL_KEM_ALG, encodeList, legacyVaultMessage, newDataKey, recipientId, recipientKeyId, recipientMessage, type ContactEntry, type DeviceAlg, type DeviceKey, type LegacyDeviceKey, type LegacyVault, type Recipient, type Vault } from "../../src/lib/contacts-crypto.ts";
import { VaultConflict, type CachedState, type ContactsApi, type EngineDeps, type LocalStore } from "../../src/lib/contacts-engine.ts";
import { resetKemBackend } from "../../src/lib/contacts-kem.ts";
import { guard, nonceFor, contactsFor, type ApiResult } from "../../src/lib/server/charges-api.ts";
import { vaultAction, vaultFor } from "../../src/lib/server/contacts-vault-api.ts";
import { getVaultRaw, putVaultIf, saveRecipient } from "../../src/lib/server/contacts-vault-store.ts";

delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.KV_REST_API_URL;

export const NOW = 1_800_000_000;
export const u32 = (n: number) => Uint8Array.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24]);
const i64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigInt64(0, n, true);
  return b;
};

// ------------------------------------------------------------------ a wallet with passkey devices

export interface Device {
  pubkey: Uint8Array;
  hex: string;
  key: KeyObject;
  /** SHA-256 of the passkey's credential id, as on-chain. */
  cred: Uint8Array;
}

export function newDevice(): Device {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = publicKey.export({ format: "jwk" });
  const pubkey = new Uint8Array([Buffer.from(jwk.y!, "base64url")[31]! & 1 ? 3 : 2, ...Buffer.from(jwk.x!, "base64url")]);
  return { pubkey, hex: hex(pubkey), key: privateKey, cred: createHash("sha256").update(Keypair.generate().publicKey.toBytes()).digest() };
}

export async function passkeyProof(d: Device, message: Uint8Array) {
  const clientDataJSON = Buffer.from(`{"type":"webauthn.get","challenge":"${base64url(await chargeChallenge(message))}","origin":"http://localhost:3000","crossOrigin":false}`);
  const authenticatorData = Buffer.concat([createHash("sha256").update("localhost").digest(), Buffer.from([0x05]), Buffer.alloc(4)]);
  const sig = sign("sha256", Buffer.concat([authenticatorData, createHash("sha256").update(clientDataJSON).digest()]), { key: d.key, dsaEncoding: "der" });
  return { kind: "passkey" as const, passkey: d.hex, authenticatorData: toBase64Url(authenticatorData), clientDataJSON: toBase64Url(clientDataJSON), signature: toBase64Url(sig) };
}

/**
 * A charges session key of device `d` (a v1 delegation its passkey signed, valid for 12 hours from
 * the world's clock): returns a signer of WriteProofs of kind "session", as the browser makes them.
 */
export async function sessionProver(w: World, d: Device): Promise<(message: Uint8Array) => Promise<WriteProof>> {
  const k = await generateSessionKey();
  const expiresAt = w.clock + 12 * 3600 - 60;
  const nonce = (await nonceFor({ wallet: w.wallet.toBase58() })).body.nonce as string;
  const m = delegationMessage({ chainTag: DEVNET_CHAIN_TAG, wallet: w.wallet, sessionKey: k.publicKey, expiresAt, nonce });
  const delegation = parseDelegation({ sessionKey: hex(k.publicKey), expiresAt, nonce, message: toBase64Url(m), proof: await passkeyProof(d, m) });
  return async (message) => ({ kind: "session", delegation, signature: toBase64Url(await signWithSessionKey(k.privateKey, message)) });
}

/** A wallet on a fake chain: current devices, and the on-chain device history (spec §7) once a device was removed. */
export class World {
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
          const data = concat(DISC.wallet, new Uint8Array(32), u32(this.devices.length), ...keys, i64(0n), Uint8Array.of(255), Uint8Array.of(1), i64(0n), new Uint8Array(64), u32(0)); // threshold, SOL allowance, its 24-hour window (W7j), no mint allowances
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

export type MemLocal = LocalStore & { cached: CachedState | null; key: DeviceKey | null; legacy: LegacyDeviceKey | null; previous: DeviceKey | null };

/** The browser store in memory (like contacts-local.ts: saving the device key keeps the W7 key, the cache and, at a rekey, the replaced key). */
export function memLocal(): MemLocal {
  const s = {
    key: null as DeviceKey | null,
    legacy: null as LegacyDeviceKey | null,
    previous: null as DeviceKey | null,
    cached: null as CachedState | null,
    async device() {
      return s.key;
    },
    async saveDevice(k: DeviceKey, opts: { previous?: DeviceKey } = {}) {
      s.key = k;
      if (opts.previous) s.previous = opts.previous;
      return true;
    },
    async previousDevice() {
      return s.previous;
    },
    async dropPrevious() {
      s.previous = null;
    },
    async legacyDevice() {
      return s.legacy;
    },
    async dropLegacy() {
      s.legacy = null;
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
export function serverApi(w: World, over: Partial<ContactsApi> = {}): ContactsApi {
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
    deleteAll: async (tombstone, prevSeq) => void (await post({ action: "delete-all", tombstone, prevSeq })),
    nonce: async () => (await nonceFor({ wallet })).body.nonce as string,
    ...over,
  };
}

export function engine(w: World, d: Device, local: LocalStore, api: ContactsApi = serverApi(w)): EngineDeps {
  return { wallet: w.wallet, chainTag: DEVNET_CHAIN_TAG, chain: w.chain, api, signer: { device: d.hex, cred: hex(d.cred), prove: (m) => passkeyProof(d, m), assert: (m) => passkeyProof(d, m) }, local, now: () => w.clock };
}

export const entry = (name: string, over: Partial<ContactEntry> = {}): ContactEntry => {
  const address = Keypair.generate().publicKey.toBase58();
  return { id: newContactId(), name, kind: "address", target: address, address, fav: false, at: NOW, ...over };
};
export const prfBytes = (seed: number) => new Uint8Array(32).fill(seed);

/** The recipient id (wrap.to) of a device key (a bare Uint8Array: an X-Wing-only key). */
export const rid = (k: DeviceKey | Uint8Array) => (k instanceof Uint8Array ? recipientId(k) : recipientKeyId(k));

/** The vault as stored on the server now. */
export const stored = async (w: World) => JSON.parse((await getVaultRaw(w.wallet.toBase58()))!) as Vault;

/** A server that answers reads with `edit(snapshot)` (a compromised operator) and is honest otherwise. */
export function lyingServer(w: World, edit: (recipients: Recipient[]) => Recipient[]): ContactsApi {
  const honest = serverApi(w);
  return {
    ...honest,
    read: async () => {
      const snap = await honest.read();
      return { ...snap, recipients: edit(snap.recipients) };
    },
  };
}

/**
 * A v3 device enrollment signed by `signer`'s passkey, naming `device` and `cred` (both may be
 * lies). `key`: a device key (its algorithm, kind and, for a local key, its P-256 key), or a bare
 * X-Wing public key (a PRF device's).
 */
export async function enrollment(w: World, signer: Device, key: DeviceKey | Uint8Array, over: { device?: string; cred?: string; kind?: "prf" | "local" } = {}): Promise<Recipient> {
  const k: { alg: DeviceAlg; kind: "prf" | "local"; pub: Uint8Array; ec?: Uint8Array } = key instanceof Uint8Array ? { alg: KEM_ALG, kind: "prf", pub: key, ec: undefined } : { alg: key.alg, kind: key.kind, pub: key.pub, ec: key.alg === LOCAL_KEM_ALG ? key.ec?.pub : undefined };
  const base = {
    alg: k.alg,
    device: over.device ?? signer.hex,
    cred: over.cred ?? hex(signer.cred),
    pub: toBase64Url(k.pub),
    ...(k.ec ? { ec: toBase64Url(k.ec) } : {}),
    kind: over.kind ?? k.kind,
    at: w.clock,
    nonce: (await nonceFor({ wallet: w.wallet.toBase58() })).body.nonce as string,
  };
  const message = recipientMessage({ chainTag: DEVNET_CHAIN_TAG, wallet: w.wallet, ...base });
  return { ...base, message: toBase64Url(message), proof: await passkeyProof(signer, message) };
}

// ------------------------------------------------------------------ a browser with native MLKEM768-X25519

// Shared by every install, so a key made under one install still works under the next.
const secrets = new WeakMap<object, { seed?: Uint8Array; pub: Uint8Array }>();

// ------------------------------------------------------------------ the KEM backend of the test world

// The test world starts on the JS path whatever Node.js runs it (W7g): Node 22 has no native
// MLKEM768-X25519, Node 26 has one (SubtleCrypto.supports and the algorithm, and it passes
// contacts-kem.ts's known-answer check). So SubtleCrypto.supports answers "no" for MLKEM768-X25519
// unless a test installs the shim below or asks for the runtime's own implementation (realNativeKem).
type Supports = (op: string, alg: unknown) => boolean;
const SubtleCtor = globalThis.SubtleCrypto as unknown as { supports?: Supports };
const runtimeSupports = Object.getOwnPropertyDescriptor(SubtleCtor, "supports");
const algName = (a: unknown) => (typeof a === "string" ? a : (a as { name?: string })?.name);
function setSupports(fn: Supports | undefined): void {
  if (fn) Object.defineProperty(SubtleCtor, "supports", { value: fn, writable: true, configurable: true, enumerable: false });
  else delete SubtleCtor.supports;
  resetKemBackend();
}
const jsOnlySupports: Supports | undefined = runtimeSupports
  ? (op, alg) => algName(alg) !== KEM_ALG && (runtimeSupports.value as Supports).call(SubtleCtor, op, alg)
  : undefined;
setSupports(jsOnlySupports);

/** Whether the Node.js running the tests has its own MLKEM768-X25519 (Node 26: yes; Node 22: no). */
export function runtimeHasNativeKem(): boolean {
  const fn = runtimeSupports?.value as Supports | undefined;
  return typeof fn === "function" && ["generateKey", "importKey", "encapsulateBits", "decapsulateBits"].every((op) => fn.call(SubtleCtor, op, KEM_ALG));
}

/** Lets contacts-kem.ts see the runtime's own MLKEM768-X25519 until `restore` (the JS path again). */
export function realNativeKem(): { restore: () => void } {
  setSupports(runtimeSupports?.value as Supports | undefined);
  return { restore: () => setSupports(jsOnlySupports) };
}

/**
 * Installs on Node's WebCrypto the parts of the WICG Modern Algorithms draft contacts-kem.ts uses
 * (SubtleCrypto.supports, importKey "raw-seed"/"jwk", generateKey, getPublicKey, exportKey "jwk" of
 * a public key, encapsulateBits, decapsulateBits) for MLKEM768-X25519, backed by the JS X-Wing.
 * Private keys are opaque objects with extractable false whose seed no API returns. Returns the
 * uninstall function. `calls` counts the native operations (to prove the native path ran).
 */
export function installNativeKem(): { uninstall: () => void; calls: Record<string, number> } {
  const s = globalThis.crypto.subtle as unknown as Record<string, unknown>;
  const orig = { importKey: s.importKey as (...a: unknown[]) => Promise<unknown>, generateKey: s.generateKey as (...a: unknown[]) => Promise<unknown>, exportKey: s.exportKey as (...a: unknown[]) => Promise<unknown> };
  const calls: Record<string, number> = {};
  const count = (k: string) => (calls[k] = (calls[k] ?? 0) + 1);
  const isX = (a: unknown) => (typeof a === "string" ? a : (a as { name?: string })?.name) === KEM_ALG;
  const key = (type: "public" | "private", extractable: boolean, usages: string[], data: { seed?: Uint8Array; pub: Uint8Array }) => {
    const k = Object.freeze({ type, extractable, algorithm: { name: KEM_ALG }, usages });
    secrets.set(k, data);
    return k;
  };
  const ab = (u: Uint8Array) => u.slice().buffer;
  setSupports((op: string, a: unknown) => isX(a) && ["generateKey", "importKey", "exportKey", "getPublicKey", "encapsulateBits", "decapsulateBits"].includes(op));
  s.importKey = function (this: unknown, ...a: unknown[]) {
    const [format, data, alg, ext, usages] = a as [string, unknown, unknown, boolean, string[]];
    if (!isX(alg)) return orig.importKey.apply(this, a);
    count("importKey");
    if (format === "raw-seed") {
      const seed = new Uint8Array(data as Uint8Array).slice();
      return Promise.resolve(key("private", ext, usages, { seed, pub: xwing.keygen(seed).publicKey }));
    }
    if (format === "jwk") return Promise.resolve(key("public", true, usages, { pub: fromBase64Url((data as { pub: string }).pub) }));
    return Promise.reject(new DOMException("unsupported format", "NotSupportedError"));
  };
  s.generateKey = function (this: unknown, ...a: unknown[]) {
    const [alg, ext, usages] = a as [unknown, boolean, string[]];
    if (!isX(alg)) return orig.generateKey.apply(this, a);
    count("generateKey");
    const seed = globalThis.crypto.getRandomValues(new Uint8Array(32));
    const pub = xwing.keygen(seed).publicKey;
    return Promise.resolve({ privateKey: key("private", ext, usages.filter((u) => u === "decapsulateBits"), { seed, pub }), publicKey: key("public", true, ["encapsulateBits"], { pub }) });
  };
  s.getPublicKey = async (k: object, usages: string[]) => {
    count("getPublicKey");
    return key("public", true, usages, { pub: secrets.get(k)!.pub });
  };
  s.exportKey = function (this: unknown, ...a: unknown[]) {
    const [format, k] = a as [string, { type: string }];
    if (!secrets.has(k as object)) return orig.exportKey.apply(this, a);
    if (format !== "jwk" || k.type !== "public") return Promise.reject(new DOMException("key is not extractable", "InvalidAccessError"));
    return Promise.resolve({ kty: "AKP", alg: KEM_ALG, pub: toBase64Url(secrets.get(k as object)!.pub), key_ops: ["encapsulateBits"], ext: true });
  };
  s.encapsulateBits = async (_alg: unknown, k: object) => {
    count("encapsulateBits");
    const e = xwing.encapsulate(secrets.get(k)!.pub);
    return { sharedKey: ab(e.sharedSecret), ciphertext: ab(e.cipherText) };
  };
  s.decapsulateBits = async (_alg: unknown, k: object, ct: ArrayBuffer | Uint8Array) => {
    count("decapsulateBits");
    return ab(xwing.decapsulate(new Uint8Array(ct as ArrayBuffer), secrets.get(k)!.seed!));
  };
  resetKemBackend();
  return {
    calls,
    uninstall() {
      // Node's own methods live on the prototype: removing the instance overrides restores them.
      delete s.importKey;
      delete s.generateKey;
      delete s.exportKey;
      delete s.getPublicKey;
      delete s.encapsulateBits;
      delete s.decapsulateBits;
      // Back to the test world's JS path: never delete the runtime's own SubtleCrypto.supports (Node 26 has one).
      setSupports(jsOnlySupports);
    },
  };
}

// ------------------------------------------------------------------ W7 (v1) state, as the W7 code wrote it

const str = (s: string) => {
  const b = new TextEncoder().encode(s);
  return concat(u32(b.length), b);
};

/** A W7 device key (ECDH P-256, non-extractable), as W7 browsers kept it. */
export async function w7Key(): Promise<LegacyDeviceKey> {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  return { kind: "local", pub: new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)), privateKey: pair.privateKey };
}

/** Writes, through the store, a W7 vault (v1 wraps, v1 box) and W7b enrollments (P-256), as the W7 code did. */
export async function seedW7(w: World, signer: Device, keys: { key: LegacyDeviceKey; device: Device }[], list: ContactEntry[], epoch: number, seq: number): Promise<{ vault: LegacyVault; dk: Uint8Array }> {
  const dk = newDataKey();
  const info = concat(new TextEncoder().encode("niara-wallet:contacts-wrap:v1"), str(DEVNET_CHAIN_TAG), w.wallet.toBytes(), u32(epoch));
  const wraps = [];
  for (const { key } of keys) {
    const eph = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    const ephPub = new Uint8Array(await crypto.subtle.exportKey("raw", eph.publicKey));
    const to = await crypto.subtle.importKey("raw", key.pub as BufferSource, { name: "ECDH", namedCurve: "P-256" }, true, []);
    const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: to }, eph.privateKey, 256);
    const ikm = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
    const kek = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: concat(ephPub, key.pub) as BufferSource, info: info as BufferSource }, ikm, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: info as BufferSource }, kek, dk as BufferSource));
    wraps.push({ to: hex(key.pub), eph: hex(ephPub), iv: toBase64Url(iv), ct: toBase64Url(ct) });
  }
  wraps.sort((x, y) => (x.to < y.to ? -1 : 1));
  const aad = concat(new TextEncoder().encode("niara-wallet:contacts-box:v1"), str(DEVNET_CHAIN_TAG), w.wallet.toBytes(), u32(epoch), u32(seq));
  const biv = crypto.getRandomValues(new Uint8Array(12));
  const bct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: biv, additionalData: aad as BufferSource }, await crypto.subtle.importKey("raw", dk as BufferSource, "AES-GCM", false, ["encrypt"]), encodeList(list) as BufferSource));
  const box = { iv: toBase64Url(biv), ct: toBase64Url(bct) };
  const nonce = (await nonceFor({ wallet: w.wallet.toBase58() })).body.nonce as string;
  const message = await legacyVaultMessage({ chainTag: DEVNET_CHAIN_TAG, wallet: w.wallet, epoch, seq, wraps, box, at: w.clock, nonce });
  const vault: LegacyVault = { v: 1, wallet: w.wallet.toBase58(), epoch, seq, wraps, box, at: w.clock, nonce, message: toBase64Url(message), proof: await passkeyProof(signer, message) };
  if ((await putVaultIf(w.wallet.toBase58(), 0, JSON.stringify(vault), (raw) => (JSON.parse(raw) as { seq: number }).seq)) !== "ok") throw new Error("the W7 vault was not stored");
  for (const { key, device } of keys) {
    const rec = { device: device.hex, cred: hex(device.cred), pub: hex(key.pub), kind: key.kind, at: w.clock, nonce, message: toBase64Url(new Uint8Array(8)), proof: await passkeyProof(device, new Uint8Array(8)) };
    await saveRecipient(w.wallet.toBase58(), hex(key.pub), JSON.stringify(rec), 32);
  }
  return { vault, dk };
}
