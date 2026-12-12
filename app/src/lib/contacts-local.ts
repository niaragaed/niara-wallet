// This browser's part of the encrypted contacts (docs/contacts-e2e-design.md §3.7), in IndexedDB
// (database "niara-wallet-contacts", apart from charge-session-key.ts's "niara-wallet" so neither
// ever needs the other's schema upgrade):
//   device[wallet] = { v: 3, kind, alg, pub (X-Wing, 1216 bytes), secret, ec?, lk, legacy?, previous? }
//       secret  native: the MLKEM768-X25519 private CryptoKey (non-extractable);
//               js: the 32-byte X-Wing seed, AES-GCM-sealed under lk (never stored in the clear)
//       ec      local (non-PRF) devices, W7d: the P-256 ECDH key pair, private key non-extractable.
//               A local wrap needs it AND the X-Wing secret: the seed, which the JS path decrypts
//               into page memory, opens nothing without it.
//       lk      AES-GCM 256, non-extractable: seals the seed and the cache
//       legacy  the W7 P-256 ECDH key (non-extractable), kept only until the v1 vault is upgraded
//       previous  the W7c X-Wing-only key replaced at a rekey (W7d), kept until the vault is
//               rewritten without it
//   cache[wallet]  = { iv, ct }: AES-GCM under lk of { epoch, seq, dk, contacts }
// A W7 record ({ kind, pub, privateKey, lk }, no `v`) is read as a legacy key only; saving the v3
// key keeps it (and its lk, so the cache stays readable) until dropLegacy.
// CryptoKey objects are stored as opaque handles: their bytes are never readable. Nothing goes to
// localStorage, and no plaintext is ever at rest. When IndexedDB refuses (a private window, or an
// engine that cannot store a key), the key lives in memory for this page only.
// A native ML-KEM key is used only when this engine can store one (nativeKeysPersist): Chromium 159
// has MLKEM768-X25519 in WebCrypto but its IndexedDB gives such a key back as null (ECDH and AES
// keys come back fine), so there the seed is kept JS-side, sealed under lk.
import { fromBase64Url, toBase64Url } from "./bytes.ts";
import { kemBackend, kemGenerate } from "./contacts-kem.ts";
import { KEM_ALG, LOCAL_KEM_ALG, validateEntries, type DeviceAlg, type DeviceKey, type DeviceKind, type LegacyDeviceKey } from "./contacts-crypto.ts";
import type { CachedState, LocalStore } from "./contacts-engine.ts";

const DB = "niara-wallet-contacts";
const DEVICE = "device";
const CACHE = "cache";
const SEED_AAD = "niara-wallet:contacts-device-seed:v3";

interface LegacyPart {
  kind: DeviceKind;
  pub: Uint8Array;
  privateKey: CryptoKey;
}

type SealedSecret = { kind: "native"; key: CryptoKey } | { kind: "js"; iv: Uint8Array; ct: Uint8Array };

/** One stored device key: the X-Wing part (sealed when JS) and, for local devices, the P-256 part. */
interface KeyPart {
  kind: DeviceKind;
  alg: DeviceAlg;
  pub: Uint8Array;
  secret: SealedSecret;
  ec?: { pub: Uint8Array; key: CryptoKey };
}

interface DeviceRecord extends KeyPart {
  v: 3;
  lk: CryptoKey;
  legacy?: LegacyPart;
  previous?: KeyPart;
}

/** The W7 record. */
interface W7Record extends LegacyPart {
  lk: CryptoKey;
}

type Stored = DeviceRecord | W7Record;

const memRecord = new Map<string, Stored>();
const memKey = new Map<string, DeviceKey>();
const memCache = new Map<string, { iv: Uint8Array; ct: Uint8Array }>();
const enc = new TextEncoder();
const dec = new TextDecoder();
const bs = (b: Uint8Array) => b as BufferSource;

function open(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve(null);
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(DEVICE);
        req.result.createObjectStore(CACHE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/** One request in its own transaction; resolves when the transaction COMMITS (null: it failed). */
async function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<{ value: T } | null> {
  const db = await open();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(store, mode);
      const req = fn(tx.objectStore(store));
      tx.oncomplete = () => resolve({ value: req.result });
      tx.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
    } catch {
      // DataCloneError: this engine cannot store the key.
      resolve(null);
    } finally {
      db.close();
    }
  });
}

/** Whether this browser can keep data in IndexedDB at all (false in some private modes). */
export async function indexedDbUsable(): Promise<boolean> {
  const db = await open();
  db?.close();
  return db !== null;
}

const isKey = (k: unknown): k is CryptoKey => typeof CryptoKey !== "undefined" && k instanceof CryptoKey;
const isV3 = (r: Stored): r is DeviceRecord => (r as DeviceRecord).v === 3;

function validPart(o: Partial<KeyPart> | undefined): boolean {
  if (!o || !(o.pub instanceof Uint8Array)) return false;
  const s = o.secret;
  const secretOk = s?.kind === "native" ? isKey(s.key) : s?.kind === "js" && s.iv instanceof Uint8Array && s.ct instanceof Uint8Array;
  if (!secretOk) return false;
  if (o.alg === LOCAL_KEM_ALG) return o.ec?.pub instanceof Uint8Array && isKey(o.ec.key);
  return o.alg === KEM_ALG && o.ec === undefined;
}

function valid(r: unknown): r is Stored {
  const o = r as Partial<DeviceRecord & W7Record> | undefined;
  if (!o || !isKey(o.lk) || !(o.pub instanceof Uint8Array)) return false;
  if (o.v === 3) return validPart(o) && (o.previous === undefined || validPart(o.previous));
  return isKey(o.privateKey);
}

const seedAad = (wallet: string) => enc.encode(`${SEED_AAD}|${wallet}`);

const PROBE = "niara-wallet:native-kem-probe";
let nativeProbe: Promise<boolean> | null = null;

/**
 * Whether a native MLKEM768-X25519 private key written to IndexedDB comes back as a usable
 * CryptoKey (a fresh throwaway key, deleted after). False without the native backend or without
 * IndexedDB. Checked once per page.
 */
export function nativeKemKeysPersist(): Promise<boolean> {
  nativeProbe ??= (async () => {
    try {
      if ((await kemBackend()) !== "native") return false;
      const pair = await kemGenerate();
      if (pair.secret.kind !== "native") return false;
      const key = pair.secret.key;
      if (!(await run(DEVICE, "readwrite", (s) => s.put({ key }, PROBE)))) return false;
      const got = await run<unknown>(DEVICE, "readonly", (s) => s.get(PROBE));
      await run(DEVICE, "readwrite", (s) => s.delete(PROBE));
      return isKey((got?.value as { key?: unknown } | null | undefined)?.key);
    } catch {
      return false;
    }
  })();
  return nativeProbe;
}

/** The stored form of a device key: the X-Wing seed sealed under lk (JS) or the CryptoKey (native); the P-256 CryptoKey as is. */
async function sealPart(k: DeviceKey, lk: CryptoKey, wallet: string): Promise<KeyPart> {
  let secret: SealedSecret;
  if (k.secret.kind === "native") {
    secret = { kind: "native", key: k.secret.key };
  } else {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: bs(iv), additionalData: bs(seedAad(wallet)) }, lk, bs(k.secret.seed)));
    secret = { kind: "js", iv, ct };
  }
  return { kind: k.kind, alg: k.alg, pub: k.pub, secret, ...(k.alg === LOCAL_KEM_ALG && k.ec ? { ec: { pub: k.ec.pub, key: k.ec.key } } : {}) };
}

async function openPart(p: KeyPart, lk: CryptoKey, wallet: string): Promise<DeviceKey | null> {
  const ec = p.alg === LOCAL_KEM_ALG && p.ec ? { ec: { pub: p.ec.pub, key: p.ec.key } } : {};
  if (p.secret.kind === "native") return { kind: p.kind, alg: p.alg, pub: p.pub, secret: { kind: "native", key: p.secret.key }, ...ec };
  try {
    const seed = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bs(p.secret.iv), additionalData: bs(seedAad(wallet)) }, lk, bs(p.secret.ct)));
    return { kind: p.kind, alg: p.alg, pub: p.pub, secret: { kind: "js", seed }, ...ec };
  } catch {
    return null;
  }
}

/** The browser store of one wallet's contacts, for the engine. */
export function browserLocalStore(wallet: string): LocalStore & { forget(): Promise<void> } {
  async function record(): Promise<Stored | null> {
    const mem = memRecord.get(wallet);
    if (mem) return mem;
    const got = await run<unknown>(DEVICE, "readonly", (s) => s.get(wallet));
    const r = got?.value;
    if (!valid(r)) return null;
    memRecord.set(wallet, r);
    return r;
  }

  async function write(r: Stored): Promise<boolean> {
    memRecord.set(wallet, r);
    memKey.delete(wallet);
    return (await run(DEVICE, "readwrite", (s) => s.put(r, wallet))) !== null;
  }

  return {
    nativeKeysPersist: nativeKemKeysPersist,
    async device() {
      const known = memKey.get(wallet);
      if (known) return known;
      const r = await record();
      if (!r || !isV3(r)) return null;
      const key = await openPart(r, r.lk, wallet);
      if (key) memKey.set(wallet, key);
      return key;
    },
    async saveDevice(k, opts = {}) {
      const prev = await record();
      // Reuse the local key when there is one (the cache it sealed stays readable), else a new one.
      const lk = prev?.lk ?? (await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]));
      const legacy: LegacyPart | undefined = prev ? (isV3(prev) ? prev.legacy : { kind: prev.kind, pub: prev.pub, privateKey: prev.privateKey }) : undefined;
      const previous = opts.previous ? await sealPart(opts.previous, lk, wallet) : undefined;
      const r: DeviceRecord = { v: 3, ...(await sealPart(k, lk, wallet)), lk, ...(legacy ? { legacy } : {}), ...(previous ? { previous } : {}) };
      const done = await write(r);
      memKey.set(wallet, k);
      return done;
    },
    async previousDevice() {
      const r = await record();
      if (!r || !isV3(r) || !r.previous) return null;
      return openPart(r.previous, r.lk, wallet);
    },
    async dropPrevious() {
      const r = await record();
      if (!r || !isV3(r) || !r.previous) return;
      const key = memKey.get(wallet);
      const rest: DeviceRecord = { ...r };
      delete rest.previous;
      await write(rest);
      if (key) memKey.set(wallet, key);
    },
    async legacyDevice(): Promise<LegacyDeviceKey | null> {
      const r = await record();
      if (!r) return null;
      const l = isV3(r) ? r.legacy : r;
      return l ? { kind: l.kind, pub: l.pub, privateKey: l.privateKey } : null;
    },
    async dropLegacy() {
      const r = await record();
      if (!r || !isV3(r) || !r.legacy) return;
      const key = memKey.get(wallet);
      const rest: DeviceRecord = { ...r };
      delete rest.legacy;
      await write(rest);
      if (key) memKey.set(wallet, key);
    },
    async cache() {
      const r = await record();
      if (!r) return null;
      const box = memCache.get(wallet) ?? (await run<{ iv: Uint8Array; ct: Uint8Array } | undefined>(CACHE, "readonly", (s) => s.get(wallet)))?.value;
      if (!box) return null;
      try {
        const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bs(box.iv) }, r.lk, bs(box.ct));
        const o = JSON.parse(dec.decode(plain)) as { epoch: number; seq: number; dk: string; contacts: unknown };
        return { epoch: o.epoch, seq: o.seq, dk: fromBase64Url(o.dk), contacts: validateEntries(o.contacts) };
      } catch {
        return null;
      }
    },
    async saveCache(st: CachedState) {
      const r = await record();
      // No key in this browser: nothing to seal the cache with (nothing is kept in the clear).
      if (!r) return;
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const plain = enc.encode(JSON.stringify({ epoch: st.epoch, seq: st.seq, dk: toBase64Url(st.dk), contacts: st.contacts }));
      const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: bs(iv) }, r.lk, bs(plain)));
      plain.fill(0);
      memCache.set(wallet, { iv, ct });
      await run(CACHE, "readwrite", (s) => s.put({ iv, ct }, wallet));
    },
    async forget() {
      memRecord.delete(wallet);
      memKey.delete(wallet);
      memCache.delete(wallet);
      await run(DEVICE, "readwrite", (s) => s.delete(wallet));
      await run(CACHE, "readwrite", (s) => s.delete(wallet));
    },
  };
}
