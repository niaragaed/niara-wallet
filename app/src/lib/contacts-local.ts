// This browser's part of the encrypted contacts (docs/contacts-e2e-design.md §3.7), in IndexedDB
// (database "niara-wallet-contacts", apart from charge-session-key.ts's "niara-wallet" so neither
// ever needs the other's schema upgrade):
//   device[wallet] = { v: 3, kind, alg, pub (X-Wing, 1216 bytes), secret, lk, legacy? }
//       secret  native: the MLKEM768-X25519 private CryptoKey (non-extractable);
//               js: the 32-byte X-Wing seed, AES-GCM-sealed under lk (never stored in the clear)
//       lk      AES-GCM 256, non-extractable: seals the seed and the cache
//       legacy  the W7 P-256 ECDH key (non-extractable), kept only until the v1 vault is upgraded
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
import { KEM_ALG, validateEntries, type DeviceKey, type DeviceKind, type LegacyDeviceKey } from "./contacts-crypto.ts";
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

interface DeviceRecord {
  v: 3;
  kind: DeviceKind;
  alg: typeof KEM_ALG;
  pub: Uint8Array;
  secret: { kind: "native"; key: CryptoKey } | { kind: "js"; iv: Uint8Array; ct: Uint8Array };
  lk: CryptoKey;
  legacy?: LegacyPart;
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

function valid(r: unknown): r is Stored {
  const o = r as Partial<DeviceRecord & W7Record> | undefined;
  if (!o || !isKey(o.lk) || !(o.pub instanceof Uint8Array)) return false;
  if (o.v === 3) {
    const s = o.secret as DeviceRecord["secret"] | undefined;
    if (o.alg !== KEM_ALG) return false;
    return s?.kind === "native" ? isKey(s.key) : s?.kind === "js" && s.iv instanceof Uint8Array && s.ct instanceof Uint8Array;
  }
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
      let key: DeviceKey;
      if (r.secret.kind === "native") {
        key = { kind: r.kind, alg: KEM_ALG, pub: r.pub, secret: { kind: "native", key: r.secret.key } };
      } else {
        try {
          const seed = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bs(r.secret.iv), additionalData: bs(seedAad(wallet)) }, r.lk, bs(r.secret.ct)));
          key = { kind: r.kind, alg: KEM_ALG, pub: r.pub, secret: { kind: "js", seed } };
        } catch {
          return null;
        }
      }
      memKey.set(wallet, key);
      return key;
    },
    async saveDevice(k) {
      const prev = await record();
      // Reuse the local key when there is one (the cache it sealed stays readable), else a new one.
      const lk = prev?.lk ?? (await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]));
      const legacy: LegacyPart | undefined = prev ? (isV3(prev) ? prev.legacy : { kind: prev.kind, pub: prev.pub, privateKey: prev.privateKey }) : undefined;
      let secret: DeviceRecord["secret"];
      if (k.secret.kind === "native") {
        secret = { kind: "native", key: k.secret.key };
      } else {
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: bs(iv), additionalData: bs(seedAad(wallet)) }, lk, bs(k.secret.seed)));
        secret = { kind: "js", iv, ct };
      }
      const r: DeviceRecord = { v: 3, kind: k.kind, alg: KEM_ALG, pub: k.pub, secret, lk, ...(legacy ? { legacy } : {}) };
      const done = await write(r);
      memKey.set(wallet, k);
      return done;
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
