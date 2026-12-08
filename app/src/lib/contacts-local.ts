// This browser's part of the encrypted contacts (docs/contacts-e2e-design.md §3.7), in IndexedDB
// (database "niara-wallet-contacts", apart from charge-session-key.ts's "niara-wallet" so neither
// ever needs the other's schema upgrade):
//   device[wallet] = { kind, pub, privateKey (ECDH, non-extractable), lk (AES-GCM, non-extractable) }
//   cache[wallet]  = { iv, ct }: AES-GCM under lk of { epoch, seq, dk, contacts }
// CryptoKey objects are stored as opaque handles: their bytes are never readable. Nothing goes to
// localStorage, and no plaintext is ever at rest. When IndexedDB refuses (a private window, or an
// engine that cannot store a non-extractable key), the key lives in memory for this page only.
import { fromBase64Url, toBase64Url } from "./bytes.ts";
import { validateEntries, type DeviceKey } from "./contacts-crypto.ts";
import type { CachedState, LocalStore } from "./contacts-engine.ts";

const DB = "niara-wallet-contacts";
const DEVICE = "device";
const CACHE = "cache";

interface DeviceRecord {
  kind: DeviceKey["kind"];
  pub: Uint8Array;
  privateKey: CryptoKey;
  lk: CryptoKey;
}

const memDevice = new Map<string, DeviceRecord>();
const memCache = new Map<string, { iv: Uint8Array; ct: Uint8Array }>();
const enc = new TextEncoder();
const dec = new TextDecoder();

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

/** The browser store of one wallet's contacts, for the engine. */
export function browserLocalStore(wallet: string): LocalStore & { forget(): Promise<void> } {
  async function record(): Promise<DeviceRecord | null> {
    const mem = memDevice.get(wallet);
    if (mem) return mem;
    const got = await run<DeviceRecord | undefined>(DEVICE, "readonly", (s) => s.get(wallet));
    const r = got?.value;
    if (!r || !(r.privateKey instanceof CryptoKey) || !(r.lk instanceof CryptoKey) || !(r.pub instanceof Uint8Array)) return null;
    memDevice.set(wallet, r);
    return r;
  }

  return {
    async device() {
      const r = await record();
      return r ? { kind: r.kind, pub: r.pub, privateKey: r.privateKey } : null;
    },
    async saveDevice(k) {
      const lk = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
      const r: DeviceRecord = { kind: k.kind, pub: k.pub, privateKey: k.privateKey, lk };
      memDevice.set(wallet, r);
      memCache.delete(wallet);
      const done = await run(DEVICE, "readwrite", (s) => s.put(r, wallet));
      if (done) await run(CACHE, "readwrite", (s) => s.delete(wallet));
      return done !== null;
    },
    async cache() {
      const r = await record();
      if (!r) return null;
      const box = memCache.get(wallet) ?? (await run<{ iv: Uint8Array; ct: Uint8Array } | undefined>(CACHE, "readonly", (s) => s.get(wallet)))?.value;
      if (!box) return null;
      try {
        const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: box.iv as BufferSource }, r.lk, box.ct as BufferSource);
        const o = JSON.parse(dec.decode(plain)) as { epoch: number; seq: number; dk: string; contacts: unknown };
        return { epoch: o.epoch, seq: o.seq, dk: fromBase64Url(o.dk), contacts: validateEntries(o.contacts) };
      } catch {
        return null;
      }
    },
    async saveCache(st: CachedState) {
      const r = await record();
      if (!r) return;
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const plain = enc.encode(JSON.stringify({ epoch: st.epoch, seq: st.seq, dk: toBase64Url(st.dk), contacts: st.contacts }));
      const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource }, r.lk, plain as BufferSource));
      plain.fill(0);
      memCache.set(wallet, { iv, ct });
      await run(CACHE, "readwrite", (s) => s.put({ iv, ct }, wallet));
    },
    async forget() {
      memDevice.delete(wallet);
      memCache.delete(wallet);
      await run(DEVICE, "readwrite", (s) => s.delete(wallet));
      await run(CACHE, "readwrite", (s) => s.delete(wallet));
    },
  };
}
