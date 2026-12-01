// The owner's charges session key, in the browser only (lib/charges.ts, SessionDelegation).
// A WebCrypto ECDSA P-256 key pair generated as NON-EXTRACTABLE: the private key can sign on this
// device but cannot be read or exported, not even by this app's own code. It is kept in IndexedDB
// (a CryptoKey survives there as an opaque handle), keyed by wallet, with the passkey's delegation.
// Without IndexedDB (a private window, blocked storage) the key lives in memory for this page only.
//
// The key is registered on-chain as a charge-only key (execute OpenChargeSession, one passkey tap):
// the program then accepts its signature, through the secp256r1 precompile, for create_charge and
// revoke_charge of this wallet until the session ends. It can never move funds.
import { hex } from "./bytes.ts";
import type { SessionDelegation } from "./charges.ts";
import { normalizeLowS } from "./niara.ts";

export interface ChargeSessionKey {
  wallet: string;
  privateKey: CryptoKey;
  /** Uncompressed public key (65 bytes), hex. */
  publicKey: string;
  /** Compressed public key (33 bytes), hex: what the program stores and the precompile verifies. */
  compressed: string;
  /** v2: the on-chain registration (an older key, delegated off-chain, is not used any more). */
  delegation: Extract<SessionDelegation, { v: 2 }>;
}

/** A session key with less than this left is replaced rather than used. */
export const SESSION_KEY_MARGIN_SEC = 60;

const DB = "niara-wallet";
const STORE = "charge-session-keys";
const memory = new Map<string, ChargeSessionKey>();

function open(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve(null);
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  const db = await open();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const req = fn(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/** A fresh non-extractable key pair; the public key as uncompressed bytes. */
export async function generateSessionKey(): Promise<{ privateKey: CryptoKey; publicKey: Uint8Array }> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  // A public key is always exportable, whatever the pair's `extractable` flag.
  return { privateKey: pair.privateKey, publicKey: new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)) };
}

/** r || s (64 bytes) over SHA-256(message). */
export async function signWithSessionKey(privateKey: CryptoKey, message: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, message as BufferSource));
}

/** The same, with S normalized to the low half: the form the secp256r1 precompile accepts. */
export async function signForPrecompile(privateKey: CryptoKey, message: Uint8Array): Promise<Uint8Array> {
  return normalizeLowS(await signWithSessionKey(privateKey, message));
}

export async function saveSessionKey(k: ChargeSessionKey): Promise<void> {
  memory.set(k.wallet, k);
  await tx("readwrite", (s) => s.put(k, k.wallet));
}

/** This wallet's session key, if one is stored and still valid for at least a minute. */
export async function loadSessionKey(wallet: string, nowSec: number): Promise<ChargeSessionKey | null> {
  const k = memory.get(wallet) ?? (await tx<ChargeSessionKey | undefined>("readonly", (s) => s.get(wallet))) ?? null;
  if (!k || !(k.privateKey instanceof CryptoKey) || k.delegation?.v !== 2 || k.delegation.expiresAt - SESSION_KEY_MARGIN_SEC <= nowSec) return null;
  return k;
}

export async function forgetSessionKey(wallet: string): Promise<void> {
  memory.delete(wallet);
  await tx("readwrite", (s) => s.delete(wallet));
}

export const sessionKeyHex = (publicKey: Uint8Array) => hex(publicKey);
