// End-to-end encrypted contacts (docs/contacts-e2e-design.md): formats and primitives. Pure WebCrypto
// (browser and Node), no storage and no network here.
//
//   DK      256-bit data key per wallet and epoch; encrypts the whole list (the "box", AES-256-GCM).
//   device  a P-256 ECDH key pair per enrolled device: its private key comes from the passkey's
//           WebAuthn PRF output (HKDF), or is generated non-extractable and kept in IndexedDB.
//   wrap    DK encrypted to one device's public key (ephemeral ECDH + HKDF + AES-GCM).
//   vault   { epoch, seq, wraps, box }: the only server record, signed by an owner device over the
//           ciphertext (the existing WriteProof: a passkey, or the charges session key).
//   binding a device's ECDH public key is enrolled with a WebAuthn assertion of that device's own
//           passkey (never a session key) over RECIPIENT_DOMAIN | chain | wallet | device key |
//           credential id hash | ECDH key | kind | time | nonce. A reader wraps DK only for keys
//           whose assertion verifies against a device ACTIVE on-chain with that same credential
//           id hash (recipientValid), so a key the server substitutes is never wrapped for.
//
// Never log a key, a PRF output or a decrypted list.
import { p256 } from "@noble/curves/nist";
import { mapHashToField } from "@noble/curves/abstract/modular";
import type { PublicKey } from "@solana/web3.js";
import { concat, equalBytes, fromBase64Url, fromHex, hex, toBase64Url } from "./bytes.ts";
import { ChargeError, parseKey, parseNonce, type WriteProof } from "./charges.ts";
import { parseProof, verifyWriteProof, type AccountReader, type ActiveDevice } from "./charge-verify.ts";
import { MAX_CONTACTS, validateContactFields, type ContactFields } from "./contacts.ts";
import { DEVNET_CHAIN_TAG } from "./niara.ts";

export const VAULT_DOMAIN = "niara-wallet:contacts-vault:v1";
export const BOX_DOMAIN = "niara-wallet:contacts-box:v1";
export const WRAP_DOMAIN = "niara-wallet:contacts-wrap:v1";
// v2 (W7b): adds the credential id hash and requires the passkey itself (v1 records are refused).
export const RECIPIENT_DOMAIN = "niara-wallet:contacts-recipient:v2";
export const LEGACY_DELETE_DOMAIN = "niara-wallet:contacts-legacy-delete:v1";
export const PRF_DOMAIN = "niara-wallet:contacts-prf:v1";
export const DEVICE_KEY_INFO = "niara-wallet:contacts-device-ecdh:v1";
/** Plaintext is padded to a multiple of this many bytes: the server learns the size only in these steps. */
export const PAD_BYTES = 1024;
/** At most this many device keys per wallet (passkeys on a wallet are fewer; browsers per passkey add a few). */
export const MAX_RECIPIENTS = 32;
/** Ciphertext limit of the box (200 contacts of the longest fields fit with room to spare). */
export const MAX_BOX_BYTES = 96 * 1024;

/** One contact inside the encrypted list: the W6b fields, a favourite flag and when it was last changed. */
export interface ContactEntry extends ContactFields {
  fav: boolean;
  /** Unix seconds of the last change. */
  at: number;
}

export interface Box {
  iv: string;
  ct: string;
}

export interface Wrap {
  /** Recipient device public key, uncompressed (65 bytes), hex. */
  to: string;
  /** Ephemeral public key, uncompressed, hex. */
  eph: string;
  iv: string;
  ct: string;
}

export interface Vault {
  v: 1;
  wallet: string;
  epoch: number;
  seq: number;
  wraps: Wrap[];
  box: Box;
  at: number;
  nonce: string;
  /** The exact signed message (base64url). */
  message: string;
  proof: WriteProof;
}

export type DeviceKind = "prf" | "local";

export interface Recipient {
  /** The passkey (on-chain device key) that enrolled this device key: compressed P-256, hex. */
  device: string;
  /** SHA-256 of that passkey's credential id (hex), as stored on-chain for the device. */
  cred: string;
  /** The device's ECDH public key, uncompressed, hex. */
  pub: string;
  kind: DeviceKind;
  at: number;
  nonce: string;
  message: string;
  proof: WriteProof;
}

/** This device's key: the public key is shared, the private key never leaves WebCrypto. */
export interface DeviceKey {
  kind: DeviceKind;
  pub: Uint8Array;
  privateKey: CryptoKey;
}

export class ContactsCryptoError extends Error {
  readonly code: "bad-tag" | "bad-signature" | "malformed" | "no-wrap" | "rollback";
  constructor(code: ContactsCryptoError["code"], message: string) {
    super(message);
    this.name = "ContactsCryptoError";
    this.code = code;
  }
}

const enc = new TextEncoder();
const dec = new TextDecoder();
const subtle = () => globalThis.crypto.subtle;
const buf = (b: Uint8Array) => b as BufferSource;
const u32 = (n: number) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
};
const i64 = (n: number) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigInt64(0, BigInt(n), true);
  return b;
};
const str = (s: string) => {
  const b = enc.encode(s);
  return concat(u32(b.length), b);
};
const bytes = (b: Uint8Array) => concat(u32(b.length), b);
const sha256 = async (b: Uint8Array) => new Uint8Array(await subtle().digest("SHA-256", buf(b)));
const random = (n: number) => globalThis.crypto.getRandomValues(new Uint8Array(n));
const uint = (v: unknown, what: string) => {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0 || v > 0xffffffff) throw new ContactsCryptoError("malformed", `${what}: an unsigned 32-bit integer`);
  return v;
};
const b64 = (v: unknown, what: string, len?: number) => {
  if (typeof v !== "string" || !/^[A-Za-z0-9_-]*$/.test(v)) throw new ContactsCryptoError("malformed", `${what}: base64url`);
  const out = fromBase64Url(v);
  if (len !== undefined && out.length !== len) throw new ContactsCryptoError("malformed", `${what}: ${len} bytes`);
  return out;
};
const point = (v: unknown, what: string) => {
  if (typeof v !== "string" || !/^04[0-9a-f]{128}$/.test(v)) throw new ContactsCryptoError("malformed", `${what}: an uncompressed P-256 key (hex)`);
  return fromHex(v);
};

// ------------------------------------------------------------------ the list

/** Checks every entry (the W6b rules: names, payment keys, no document numbers) and the count. */
export function validateEntries(list: unknown): ContactEntry[] {
  if (!Array.isArray(list)) throw new ContactsCryptoError("malformed", "contacts: a list");
  if (list.length > MAX_CONTACTS) throw new ChargeError(`At most ${MAX_CONTACTS} contacts`);
  const ids = new Set<string>();
  return list.map((raw) => {
    const o = (raw ?? {}) as Record<string, unknown>;
    const f = validateContactFields(o);
    if (ids.has(f.id)) throw new ContactsCryptoError("malformed", "contacts: an id appears twice");
    ids.add(f.id);
    const at = typeof o.at === "number" && Number.isSafeInteger(o.at) && o.at >= 0 ? o.at : 0;
    return { ...f, fav: o.fav === true, at };
  });
}

/** The plaintext bytes: JSON padded with spaces to a multiple of PAD_BYTES. */
export function encodeList(list: readonly ContactEntry[]): Uint8Array {
  const json = enc.encode(JSON.stringify({ v: 1, contacts: validateEntries(list) }));
  const padded = new Uint8Array(Math.ceil((json.length + 1) / PAD_BYTES) * PAD_BYTES).fill(0x20);
  padded.set(json);
  return padded;
}

export function decodeList(plain: Uint8Array): ContactEntry[] {
  let o: { v?: unknown; contacts?: unknown };
  try {
    o = JSON.parse(dec.decode(plain)) as typeof o;
  } catch {
    throw new ContactsCryptoError("malformed", "the decrypted list is not JSON");
  }
  if (o?.v !== 1) throw new ContactsCryptoError("malformed", "the decrypted list has an unknown version");
  return validateEntries(o.contacts);
}

// ------------------------------------------------------------------ box (AES-256-GCM under DK)

export interface BoxContext {
  chainTag: string;
  wallet: PublicKey;
  epoch: number;
  seq: number;
}

export function boxAad(c: BoxContext): Uint8Array {
  return concat(enc.encode(BOX_DOMAIN), str(c.chainTag), c.wallet.toBytes(), u32(c.epoch), u32(c.seq));
}

/** A fresh random 256-bit data key. */
export function newDataKey(): Uint8Array {
  return random(32);
}

async function aesKey(raw: Uint8Array, usage: KeyUsage[]): Promise<CryptoKey> {
  return subtle().importKey("raw", buf(raw), { name: "AES-GCM" }, false, usage);
}

/** Encrypts the list with a fresh 96-bit IV (never reused: a new one on every write). */
export async function sealBox(dk: Uint8Array, list: readonly ContactEntry[], c: BoxContext): Promise<Box> {
  const iv = random(12);
  const ct = await subtle().encrypt({ name: "AES-GCM", iv: buf(iv), additionalData: buf(boxAad(c)) }, await aesKey(dk, ["encrypt"]), buf(encodeList(list)));
  return { iv: toBase64Url(iv), ct: toBase64Url(new Uint8Array(ct)) };
}

/** Throws ContactsCryptoError "bad-tag" when the ciphertext, the IV, the key or the header does not match. */
export async function openBox(dk: Uint8Array, box: Box, c: BoxContext): Promise<ContactEntry[]> {
  const iv = b64(box.iv, "box.iv", 12);
  const ct = b64(box.ct, "box.ct");
  let plain: ArrayBuffer;
  try {
    plain = await subtle().decrypt({ name: "AES-GCM", iv: buf(iv), additionalData: buf(boxAad(c)) }, await aesKey(dk, ["decrypt"]), buf(ct));
  } catch {
    throw new ContactsCryptoError("bad-tag", "the contact list does not decrypt (altered, or another key)");
  }
  return decodeList(new Uint8Array(plain));
}

// ------------------------------------------------------------------ wraps (ECDH-ES + HKDF + AES-GCM)

export interface WrapContext {
  chainTag: string;
  wallet: PublicKey;
  epoch: number;
}

export function wrapInfo(c: WrapContext): Uint8Array {
  return concat(enc.encode(WRAP_DOMAIN), str(c.chainTag), c.wallet.toBytes(), u32(c.epoch));
}

const ecdhPublic = (raw: Uint8Array) => subtle().importKey("raw", buf(raw), { name: "ECDH", namedCurve: "P-256" }, true, []);

async function wrapKek(shared: Uint8Array, ephPub: Uint8Array, toPub: Uint8Array, info: Uint8Array, usage: KeyUsage[]): Promise<CryptoKey> {
  const ikm = await subtle().importKey("raw", buf(shared), "HKDF", false, ["deriveKey"]);
  return subtle().deriveKey({ name: "HKDF", hash: "SHA-256", salt: buf(concat(ephPub, toPub)), info: buf(info) }, ikm, { name: "AES-GCM", length: 256 }, false, usage);
}

/** DK encrypted to one device public key, with a fresh ephemeral key pair. */
export async function wrapKey(dk: Uint8Array, toPub: Uint8Array, c: WrapContext): Promise<Wrap> {
  const eph = await subtle().generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const ephPub = new Uint8Array(await subtle().exportKey("raw", eph.publicKey));
  const shared = new Uint8Array(await subtle().deriveBits({ name: "ECDH", public: await ecdhPublic(toPub) }, eph.privateKey, 256));
  const info = wrapInfo(c);
  const iv = random(12);
  const ct = await subtle().encrypt({ name: "AES-GCM", iv: buf(iv), additionalData: buf(info) }, await wrapKek(shared, ephPub, toPub, info, ["encrypt"]), buf(dk));
  shared.fill(0);
  return { to: hex(toPub), eph: hex(ephPub), iv: toBase64Url(iv), ct: toBase64Url(new Uint8Array(ct)) };
}

/** DK from the wrap addressed to `device`. Throws "no-wrap" or "bad-tag". */
export async function unwrapKey(wraps: readonly Wrap[], device: DeviceKey, c: WrapContext): Promise<Uint8Array> {
  const mine = hex(device.pub);
  const w = wraps.find((x) => x.to === mine);
  if (!w) throw new ContactsCryptoError("no-wrap", "no data key is wrapped for this device yet");
  const ephPub = point(w.eph, "wrap.eph");
  let dk: Uint8Array;
  try {
    const shared = new Uint8Array(await subtle().deriveBits({ name: "ECDH", public: await ecdhPublic(ephPub) }, device.privateKey, 256));
    const info = wrapInfo(c);
    const kek = await wrapKek(shared, ephPub, device.pub, info, ["decrypt"]);
    shared.fill(0);
    dk = new Uint8Array(await subtle().decrypt({ name: "AES-GCM", iv: buf(b64(w.iv, "wrap.iv", 12)), additionalData: buf(info) }, kek, buf(b64(w.ct, "wrap.ct"))));
  } catch (e) {
    if (e instanceof ContactsCryptoError) throw e;
    throw new ContactsCryptoError("bad-tag", "the wrapped data key does not decrypt (altered, or another device key)");
  }
  if (dk.length !== 32) throw new ContactsCryptoError("malformed", "the data key is not 32 bytes");
  return dk;
}

/** The box and one wrap per recipient public key (deduplicated, sorted). */
export async function sealVaultBody(dk: Uint8Array, list: readonly ContactEntry[], recipients: readonly Uint8Array[], c: BoxContext): Promise<{ wraps: Wrap[]; box: Box }> {
  const seen = new Map<string, Uint8Array>();
  for (const r of recipients) seen.set(hex(r), r);
  if (seen.size === 0) throw new ContactsCryptoError("malformed", "a vault needs at least one recipient");
  if (seen.size > MAX_RECIPIENTS) throw new ChargeError(`At most ${MAX_RECIPIENTS} device keys`);
  const wraps = await Promise.all([...seen.values()].map((pub) => wrapKey(dk, pub, c)));
  wraps.sort((a, b) => (a.to < b.to ? -1 : a.to > b.to ? 1 : 0));
  return { wraps, box: await sealBox(dk, list, c) };
}

// ------------------------------------------------------------------ device keys

/** The PRF input for this wallet's contacts (the client hashes it again with "WebAuthn PRF" before the authenticator). */
export async function prfSalt(wallet: PublicKey): Promise<Uint8Array> {
  return sha256(concat(enc.encode(PRF_DOMAIN), wallet.toBytes()));
}

/**
 * The device key derived from a passkey's PRF output: HKDF-SHA256 to 48 bytes, reduced to a P-256
 * scalar, imported as a NON-extractable ECDH private key. The same passkey (synced to another
 * device) gives the same key. `prf` is wiped.
 */
export async function deviceKeyFromPrf(prf: Uint8Array, wallet: PublicKey): Promise<DeviceKey> {
  if (prf.length !== 32) throw new ContactsCryptoError("malformed", "a PRF output is 32 bytes");
  const ikm = await subtle().importKey("raw", buf(prf), "HKDF", false, ["deriveBits"]);
  prf.fill(0);
  const okm = new Uint8Array(await subtle().deriveBits({ name: "HKDF", hash: "SHA-256", salt: buf(wallet.toBytes()), info: buf(enc.encode(DEVICE_KEY_INFO)) }, ikm, 48 * 8));
  const d = mapHashToField(okm, p256.CURVE.n);
  okm.fill(0);
  const pub = p256.getPublicKey(d, false);
  const jwk: JsonWebKey = { kty: "EC", crv: "P-256", d: toBase64Url(d), x: toBase64Url(pub.slice(1, 33)), y: toBase64Url(pub.slice(33)), ext: false };
  d.fill(0);
  const privateKey = await subtle().importKey("jwk", jwk, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  jwk.d = "";
  return { kind: "prf", pub, privateKey };
}

/** A random device key for a browser without PRF: generated non-extractable (it never leaves WebCrypto). */
export async function newLocalDeviceKey(): Promise<DeviceKey> {
  const pair = await subtle().generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  return { kind: "local", pub: new Uint8Array(await subtle().exportKey("raw", pair.publicKey)), privateKey: pair.privateKey };
}

// ------------------------------------------------------------------ signed messages

/** SHA-256 over the wraps (sorted by recipient) and the box: what the owner's signature covers. */
export async function vaultBodyHash(wraps: readonly Wrap[], box: Box): Promise<Uint8Array> {
  const sorted = [...wraps].sort((a, b) => (a.to < b.to ? -1 : a.to > b.to ? 1 : 0));
  const parts: Uint8Array[] = [u32(sorted.length)];
  for (const w of sorted) parts.push(point(w.to, "wrap.to"), point(w.eph, "wrap.eph"), b64(w.iv, "wrap.iv", 12), bytes(b64(w.ct, "wrap.ct")));
  parts.push(b64(box.iv, "box.iv", 12), bytes(b64(box.ct, "box.ct")));
  return sha256(concat(...parts));
}

export async function vaultMessage(p: { chainTag: string; wallet: PublicKey; epoch: number; seq: number; wraps: readonly Wrap[]; box: Box; at: number; nonce: string }): Promise<Uint8Array> {
  if (!Number.isSafeInteger(p.at) || p.at < 0) throw new ChargeError("at: unix seconds");
  return concat(enc.encode(VAULT_DOMAIN), str(p.chainTag), p.wallet.toBytes(), u32(uint(p.epoch, "epoch")), u32(uint(p.seq, "seq")), await vaultBodyHash(p.wraps, p.box), i64(p.at), parseNonce(p.nonce));
}

export function recipientMessage(p: { chainTag: string; wallet: PublicKey; device: string; cred: string; pub: string; kind: DeviceKind; at: number; nonce: string }): Uint8Array {
  if (!/^0[23][0-9a-f]{64}$/.test(p.device)) throw new ChargeError("device: a compressed P-256 key (hex)");
  if (p.kind !== "prf" && p.kind !== "local") throw new ChargeError("kind: prf or local");
  if (!Number.isSafeInteger(p.at) || p.at < 0) throw new ChargeError("at: unix seconds");
  if (!/^[0-9a-f]{64}$/.test(p.cred)) throw new ContactsCryptoError("malformed", "cred: a SHA-256 hash (hex)");
  return concat(enc.encode(RECIPIENT_DOMAIN), str(p.chainTag), p.wallet.toBytes(), fromHex(p.device), fromHex(p.cred), point(p.pub, "pub"), new Uint8Array([p.kind === "prf" ? 1 : 0]), i64(p.at), parseNonce(p.nonce));
}

export function legacyDeleteMessage(p: { chainTag: string; wallet: PublicKey; seq: number; at: number; nonce: string }): Uint8Array {
  if (!Number.isSafeInteger(p.at) || p.at < 0) throw new ChargeError("at: unix seconds");
  return concat(enc.encode(LEGACY_DELETE_DOMAIN), str(p.chainTag), p.wallet.toBytes(), u32(uint(p.seq, "seq")), i64(p.at), parseNonce(p.nonce));
}

// ------------------------------------------------------------------ parsing and verification

/** Checks a vault's shape (not its signature). Throws ContactsCryptoError "malformed" or ChargeError. */
export function parseVault(raw: unknown): Vault {
  const o = (raw ?? {}) as Record<string, unknown>;
  if (o.v !== 1) throw new ContactsCryptoError("malformed", "vault: unknown version");
  const wallet = parseKey(o.wallet, "wallet").toBase58();
  const epoch = uint(o.epoch, "epoch");
  const seq = uint(o.seq, "seq");
  if (epoch < 1 || seq < 1) throw new ContactsCryptoError("malformed", "vault: epoch and seq start at 1");
  if (!Array.isArray(o.wraps) || o.wraps.length < 1 || o.wraps.length > MAX_RECIPIENTS) throw new ContactsCryptoError("malformed", `vault: 1 to ${MAX_RECIPIENTS} wraps`);
  const wraps = o.wraps.map((w: Record<string, unknown>) => {
    point(w?.to, "wrap.to");
    point(w?.eph, "wrap.eph");
    b64(w?.iv, "wrap.iv", 12);
    if (b64(w?.ct, "wrap.ct").length !== 48) throw new ContactsCryptoError("malformed", "wrap.ct: 48 bytes");
    return { to: w.to as string, eph: w.eph as string, iv: w.iv as string, ct: w.ct as string };
  });
  if (new Set(wraps.map((w) => w.to)).size !== wraps.length) throw new ContactsCryptoError("malformed", "vault: two wraps for one device");
  const box = (o.box ?? {}) as Record<string, unknown>;
  b64(box.iv, "box.iv", 12);
  const ct = b64(box.ct, "box.ct");
  if (ct.length < 16 + PAD_BYTES || ct.length > MAX_BOX_BYTES + 16) throw new ContactsCryptoError("malformed", "box.ct: size");
  if (typeof o.at !== "number" || !Number.isSafeInteger(o.at) || o.at < 0) throw new ContactsCryptoError("malformed", "at: unix seconds");
  if (typeof o.nonce !== "string" || typeof o.message !== "string") throw new ContactsCryptoError("malformed", "vault: nonce and message");
  return { v: 1, wallet, epoch, seq, wraps, box: { iv: box.iv as string, ct: box.ct as string }, at: o.at, nonce: o.nonce, message: o.message, proof: parseProof(o.proof) };
}

export function parseRecipient(raw: unknown): Recipient {
  const o = (raw ?? {}) as Record<string, unknown>;
  if (typeof o.device !== "string" || !/^0[23][0-9a-f]{64}$/.test(o.device)) throw new ContactsCryptoError("malformed", "device: a compressed P-256 key (hex)");
  if (typeof o.cred !== "string" || !/^[0-9a-f]{64}$/.test(o.cred)) throw new ContactsCryptoError("malformed", "cred: a SHA-256 hash (hex)");
  point(o.pub, "pub");
  if (o.kind !== "prf" && o.kind !== "local") throw new ContactsCryptoError("malformed", "kind: prf or local");
  if (typeof o.at !== "number" || !Number.isSafeInteger(o.at) || o.at < 0) throw new ContactsCryptoError("malformed", "at: unix seconds");
  if (typeof o.nonce !== "string" || typeof o.message !== "string") throw new ContactsCryptoError("malformed", "recipient: nonce and message");
  return { device: o.device, cred: o.cred, pub: o.pub as string, kind: o.kind, at: o.at, nonce: o.nonce, message: o.message, proof: parseProof(o.proof) };
}

/**
 * Verifies the owner's signature over the vault's ciphertext against the wallet's on-chain keys.
 * Throws ContactsCryptoError "bad-signature" (an RPC failure is rethrown as is).
 */
export async function verifyVault(chain: AccountReader, v: Vault, chainTag: string = DEVNET_CHAIN_TAG): Promise<void> {
  const wallet = parseKey(v.wallet, "wallet");
  const expected = await vaultMessage({ chainTag, wallet, epoch: v.epoch, seq: v.seq, wraps: v.wraps, box: v.box, at: v.at, nonce: v.nonce });
  if (v.message !== toBase64Url(expected)) throw new ContactsCryptoError("bad-signature", "the vault does not match what was signed");
  try {
    await verifyWriteProof(chain, wallet, expected, v.proof, { allowAgent: false, allowSession: true, activeAt: v.at });
  } catch (e) {
    if (e instanceof ChargeError) throw new ContactsCryptoError("bad-signature", `the vault's signature is not valid: ${e.message}`);
    throw e;
  }
}

/**
 * The device-key binding (W7b): true only when the recipient's ECDH key was enrolled with a WebAuthn
 * assertion of the passkey it names (a session key is not enough), and that passkey is ACTIVE on the
 * wallet now (`active`: the on-chain devices) with the same credential id hash. Nothing is ever
 * wrapped for a key this refuses (contacts-engine.ts). A bad signature is false; an RPC failure is
 * rethrown.
 */
export async function recipientValid(chain: AccountReader, wallet: PublicKey, r: Recipient, active: readonly ActiveDevice[], chainTag: string = DEVNET_CHAIN_TAG): Promise<boolean> {
  const device = active.find((k) => hex(k.pubkey) === r.device);
  if (!device || hex(device.credentialIdHash) !== r.cred) return false;
  if (r.proof.kind !== "passkey") return false;
  let expected: Uint8Array;
  try {
    expected = recipientMessage({ chainTag, wallet, device: r.device, cred: r.cred, pub: r.pub, kind: r.kind, at: r.at, nonce: r.nonce });
  } catch {
    return false;
  }
  if (r.message !== toBase64Url(expected)) return false;
  try {
    const signer = await verifyWriteProof(chain, wallet, expected, r.proof, { allowAgent: false, allowSession: false, activeAt: r.at });
    return signer.kind === "owner" && signer.passkey === r.device;
  } catch (e) {
    if (e instanceof ChargeError) return false;
    throw e;
  }
}

export const samePub = (a: Uint8Array, hexB: string) => equalBytes(a, fromHex(hexB));
