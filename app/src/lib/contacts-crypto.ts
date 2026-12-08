// End-to-end encrypted contacts (docs/contacts-e2e-design.md): formats and primitives. WebCrypto
// plus the hybrid KEM of contacts-kem.ts (browser and Node), no storage and no network here.
//
//   DK      256-bit data key per wallet and epoch; encrypts the whole list (the "box", A256GCM).
//   device  an X-Wing key pair per enrolled device (ML-KEM-768 + X25519, contacts-kem.ts): from the
//           passkey's WebAuthn PRF output (HKDF to the 32-byte X-Wing seed), or random and kept in
//           IndexedDB (native non-extractable, or the seed sealed under a non-extractable key).
//   wrap    DK encrypted to one device's public key: X-Wing encapsulation + HKDF-SHA-256 +
//           AES-256-GCM (XWING768-HKDF256-A256GCM). Harvested ciphertext stays closed to an
//           attacker who later breaks X25519 (ML-KEM) or ML-KEM (X25519): both must fall.
//   vault   { epoch, seq, wraps, box } v2: the only server record, signed by an owner device over
//           the ciphertext and the algorithm ids (the existing WriteProof: a passkey, or the
//           charges session key).
//   binding a device's public key (v3: the whole X-Wing key, so the ML-KEM AND the X25519 halves)
//           is enrolled with a WebAuthn assertion of that device's own passkey (never a session
//           key) over RECIPIENT_DOMAIN | chain | wallet | device key | credential id hash | alg |
//           public key | kind | time | nonce. A reader wraps DK only for keys whose assertion
//           verifies against a device ACTIVE on-chain with that same credential id hash
//           (recipientValid), so a key the server substitutes is never wrapped for.
//   ids     every envelope names its algorithm (docs/crypto-policy.md §5); readers refuse an id
//           they do not know ("unknown-alg") instead of guessing.
//
// The W7 formats (vault v1 with P-256 ECDH wraps) are kept READ-ONLY at the end of this file: a
// device that still holds its P-256 key opens a v1 vault once, and writes it again as v2 under a
// NEW data key (contacts-engine.ts), so nothing stays decryptable from a v1 wrap.
//
// Never log a key, a seed, a KEM shared secret, a PRF output or a decrypted list.
import { p256 } from "@noble/curves/nist";
import { mapHashToField } from "@noble/curves/abstract/modular";
import type { PublicKey } from "@solana/web3.js";
import { concat, fromBase64Url, fromHex, hex, toBase64Url } from "./bytes.ts";
import { ChargeError, parseKey, parseNonce, type WriteProof } from "./charges.ts";
import { parseProof, verifyWriteProof, type AccountReader, type ActiveDevice } from "./charge-verify.ts";
import { MAX_CONTACTS, validateContactFields, type ContactFields } from "./contacts.ts";
import { KEM_ALG, KEM_CT_BYTES, KEM_PUB_BYTES, kemDecapsulate, kemEncapsulate, kemFromSeed, kemGenerate, type KemKeyOptions, type KemSecret } from "./contacts-kem.ts";
import { DEVNET_CHAIN_TAG } from "./niara.ts";

export { KEM_ALG } from "./contacts-kem.ts";

export const VAULT_DOMAIN = "niara-wallet:contacts-vault:v2";
export const BOX_DOMAIN = "niara-wallet:contacts-box:v2";
export const WRAP_DOMAIN = "niara-wallet:contacts-wrap:v3";
// v3 (W7c): the X-Wing public key and its algorithm id; v2 (P-256) and v1 records are refused.
export const RECIPIENT_DOMAIN = "niara-wallet:contacts-recipient:v3";
export const LEGACY_DELETE_DOMAIN = "niara-wallet:contacts-legacy-delete:v1";
export const DELETE_ALL_DOMAIN = "niara-wallet:contacts-delete-all:v1";
/** Unchanged since W7: the same passkey gives the same PRF output, from which both key generations derive. */
export const PRF_DOMAIN = "niara-wallet:contacts-prf:v1";
export const DEVICE_SEED_INFO = "niara-wallet:contacts-device-xwing:v3";

/** Algorithm ids (docs/crypto-policy.md §5). */
export const BOX_ALG = "A256GCM";
export const WRAP_ALG = "XWING768-HKDF256-A256GCM";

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
  alg: typeof BOX_ALG;
  iv: string;
  ct: string;
}

export interface Wrap {
  alg: typeof WRAP_ALG;
  /** The recipient: SHA-256 of its X-Wing public key, hex (recipientId). */
  to: string;
  /** The X-Wing ciphertext (1120 bytes), base64url. */
  kem: string;
  iv: string;
  ct: string;
}

export interface Vault {
  v: 2;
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

/**
 * What the server keeps after "Delete all contacts": an owner-signed marker in the vault's place,
 * so a deletion cannot be confused with data the server lost or rolled back, and the next vault
 * continues after it (seq + 1, a new data key at a higher epoch).
 */
export interface Tombstone {
  v: "deleted";
  wallet: string;
  /** The deletion's own version: the deleted vault's seq + 1. */
  seq: number;
  /** The deleted vault's epoch: the next vault must use a higher one. */
  epoch: number;
  at: number;
  nonce: string;
  message: string;
  proof: WriteProof;
}

export type DeviceKind = "prf" | "local";

export interface Recipient {
  alg: typeof KEM_ALG;
  /** The passkey (on-chain device key) that enrolled this device key: compressed P-256, hex. */
  device: string;
  /** SHA-256 of that passkey's credential id (hex), as stored on-chain for the device. */
  cred: string;
  /** The device's X-Wing public key (ML-KEM-768 1184 bytes || X25519 32 bytes), base64url. */
  pub: string;
  kind: DeviceKind;
  at: number;
  nonce: string;
  message: string;
  proof: WriteProof;
}

/** This device's key: the public key is shared; the secret is a non-extractable CryptoKey or the JS seed (contacts-kem.ts). */
export interface DeviceKey {
  kind: DeviceKind;
  alg: typeof KEM_ALG;
  pub: Uint8Array;
  secret: KemSecret;
}

export class ContactsCryptoError extends Error {
  readonly code: "bad-tag" | "bad-signature" | "malformed" | "no-wrap" | "rollback" | "unknown-alg";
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
const sha256Hex = (v: unknown, what: string) => {
  if (typeof v !== "string" || !/^[0-9a-f]{64}$/.test(v)) throw new ContactsCryptoError("malformed", `${what}: a SHA-256 hash (hex)`);
  return fromHex(v);
};
/** An algorithm id field: exactly `want`, else "unknown-alg" (never a fallback to another construction). */
const algId = <T extends string>(v: unknown, want: T, what: string): T => {
  if (v !== want) throw new ContactsCryptoError("unknown-alg", `${what}: unknown algorithm ${typeof v === "string" ? JSON.stringify(v.slice(0, 40)) : "(none)"}`);
  return want;
};
const kemPub = (v: unknown, what: string) => b64(v, what, KEM_PUB_BYTES);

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
  return concat(enc.encode(BOX_DOMAIN), str(BOX_ALG), str(c.chainTag), c.wallet.toBytes(), u32(c.epoch), u32(c.seq));
}

/** A fresh random 256-bit data key. */
export function newDataKey(): Uint8Array {
  return random(32);
}

async function aesKey(raw: Uint8Array, usage: KeyUsage[]): Promise<CryptoKey> {
  return subtle().importKey("raw", buf(raw), { name: "AES-GCM" }, false, usage);
}

async function aesOpen(key: Uint8Array, iv: Uint8Array, ct: Uint8Array, aad: Uint8Array, what: string): Promise<Uint8Array> {
  try {
    return new Uint8Array(await subtle().decrypt({ name: "AES-GCM", iv: buf(iv), additionalData: buf(aad) }, await aesKey(key, ["decrypt"]), buf(ct)));
  } catch {
    throw new ContactsCryptoError("bad-tag", `${what} does not decrypt (altered, or another key)`);
  }
}

/** Encrypts the list with a fresh 96-bit IV (never reused: a new one on every write). */
export async function sealBox(dk: Uint8Array, list: readonly ContactEntry[], c: BoxContext): Promise<Box> {
  const iv = random(12);
  const ct = await subtle().encrypt({ name: "AES-GCM", iv: buf(iv), additionalData: buf(boxAad(c)) }, await aesKey(dk, ["encrypt"]), buf(encodeList(list)));
  return { alg: BOX_ALG, iv: toBase64Url(iv), ct: toBase64Url(new Uint8Array(ct)) };
}

/** Throws "unknown-alg" for another algorithm id, "bad-tag" when the ciphertext, the IV, the key or the header does not match. */
export async function openBox(dk: Uint8Array, box: Box, c: BoxContext): Promise<ContactEntry[]> {
  algId(box.alg, BOX_ALG, "box.alg");
  return decodeList(await aesOpen(dk, b64(box.iv, "box.iv", 12), b64(box.ct, "box.ct"), boxAad(c), "the contact list"));
}

// ------------------------------------------------------------------ wraps (X-Wing + HKDF + AES-GCM)

export interface WrapContext {
  chainTag: string;
  wallet: PublicKey;
  epoch: number;
}

/** The recipient id of an X-Wing public key: SHA-256, hex. */
export async function recipientId(pub: Uint8Array): Promise<string> {
  return hex(await sha256(pub));
}

/** HKDF info and AES-GCM AAD of a wrap: binds the algorithm, the wallet, the epoch and the recipient. */
export function wrapInfo(c: WrapContext, to: Uint8Array): Uint8Array {
  return concat(enc.encode(WRAP_DOMAIN), str(WRAP_ALG), str(c.chainTag), c.wallet.toBytes(), u32(c.epoch), to);
}

/** The key-encryption key: HKDF-SHA-256 over the X-Wing shared secret, salted with the ciphertext and the public key. */
async function wrapKek(ss: Uint8Array, kemCt: Uint8Array, pub: Uint8Array, info: Uint8Array, usage: KeyUsage[]): Promise<CryptoKey> {
  const ikm = await subtle().importKey("raw", buf(ss), "HKDF", false, ["deriveKey"]);
  ss.fill(0);
  return subtle().deriveKey({ name: "HKDF", hash: "SHA-256", salt: buf(await sha256(concat(kemCt, pub))), info: buf(info) }, ikm, { name: "AES-GCM", length: 256 }, false, usage);
}

/** DK encrypted to one device's X-Wing public key, with a fresh encapsulation. */
export async function wrapKey(dk: Uint8Array, toPub: Uint8Array, c: WrapContext): Promise<Wrap> {
  if (toPub.length !== KEM_PUB_BYTES) throw new ContactsCryptoError("malformed", "an X-Wing public key is 1216 bytes");
  const to = await sha256(toPub);
  const { ss, ct: kemCt } = await kemEncapsulate(toPub);
  const info = wrapInfo(c, to);
  const iv = random(12);
  const ct = await subtle().encrypt({ name: "AES-GCM", iv: buf(iv), additionalData: buf(info) }, await wrapKek(ss, kemCt, toPub, info, ["encrypt"]), buf(dk));
  return { alg: WRAP_ALG, to: hex(to), kem: toBase64Url(kemCt), iv: toBase64Url(iv), ct: toBase64Url(new Uint8Array(ct)) };
}

/** DK from the wrap addressed to `device`. Throws "no-wrap", "unknown-alg" or "bad-tag". */
export async function unwrapKey(wraps: readonly Wrap[], device: DeviceKey, c: WrapContext): Promise<Uint8Array> {
  const to = await sha256(device.pub);
  const w = wraps.find((x) => x.to === hex(to));
  if (!w) throw new ContactsCryptoError("no-wrap", "no data key is wrapped for this device yet");
  algId(w.alg, WRAP_ALG, "wrap.alg");
  const kemCt = b64(w.kem, "wrap.kem", KEM_CT_BYTES);
  const iv = b64(w.iv, "wrap.iv", 12);
  const ct = b64(w.ct, "wrap.ct", 48);
  let dk: Uint8Array;
  try {
    // X-Wing never fails on a wrong ciphertext (implicit rejection): the GCM tag below does.
    const ss = await kemDecapsulate(device.secret, kemCt);
    const info = wrapInfo(c, to);
    const kek = await wrapKek(ss, kemCt, device.pub, info, ["decrypt"]);
    dk = new Uint8Array(await subtle().decrypt({ name: "AES-GCM", iv: buf(iv), additionalData: buf(info) }, kek, buf(ct)));
  } catch {
    throw new ContactsCryptoError("bad-tag", "the wrapped data key does not decrypt (altered, or another device key)");
  }
  if (dk.length !== 32) throw new ContactsCryptoError("malformed", "the data key is not 32 bytes");
  return dk;
}

/** The box and one wrap per recipient public key (deduplicated, sorted by recipient id). */
export async function sealVaultBody(dk: Uint8Array, list: readonly ContactEntry[], recipients: readonly Uint8Array[], c: BoxContext): Promise<{ wraps: Wrap[]; box: Box }> {
  const seen = new Map<string, Uint8Array>();
  for (const r of recipients) seen.set(await recipientId(r), r);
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
 * The device key derived from a passkey's PRF output: HKDF-SHA-256 (salt: the wallet) to the
 * 32-byte X-Wing seed, then the key pair (native: imported non-extractable, the seed wiped). The
 * same passkey (synced to another device) gives the same key. `prf` is wiped. `opts.native: false`
 * keeps the key in JS (a browser whose native keys cannot be stored, contacts-kem.ts).
 */
export async function deviceKeyFromPrf(prf: Uint8Array, wallet: PublicKey, opts: KemKeyOptions = {}): Promise<DeviceKey> {
  if (prf.length !== 32) throw new ContactsCryptoError("malformed", "a PRF output is 32 bytes");
  const ikm = await subtle().importKey("raw", buf(prf), "HKDF", false, ["deriveBits"]);
  prf.fill(0);
  const seed = new Uint8Array(await subtle().deriveBits({ name: "HKDF", hash: "SHA-256", salt: buf(wallet.toBytes()), info: buf(enc.encode(DEVICE_SEED_INFO)) }, ikm, 256));
  const pair = await kemFromSeed(seed, opts);
  return { kind: "prf", alg: KEM_ALG, pub: pair.pub, secret: pair.secret };
}

/** A random device key for a browser without PRF (native: generated non-extractable, it never leaves WebCrypto). */
export async function newLocalDeviceKey(opts: KemKeyOptions = {}): Promise<DeviceKey> {
  const pair = await kemGenerate(opts);
  return { kind: "local", alg: KEM_ALG, pub: pair.pub, secret: pair.secret };
}

// ------------------------------------------------------------------ signed messages

/** SHA-256 over the algorithm ids, the wraps (sorted by recipient) and the box: what the owner's signature covers. */
export async function vaultBodyHash(wraps: readonly Wrap[], box: Box): Promise<Uint8Array> {
  const sorted = [...wraps].sort((a, b) => (a.to < b.to ? -1 : a.to > b.to ? 1 : 0));
  const parts: Uint8Array[] = [u32(sorted.length)];
  for (const w of sorted) parts.push(str(algId(w.alg, WRAP_ALG, "wrap.alg")), sha256Hex(w.to, "wrap.to"), bytes(b64(w.kem, "wrap.kem")), b64(w.iv, "wrap.iv", 12), bytes(b64(w.ct, "wrap.ct")));
  parts.push(str(algId(box.alg, BOX_ALG, "box.alg")), b64(box.iv, "box.iv", 12), bytes(b64(box.ct, "box.ct")));
  return sha256(concat(...parts));
}

export async function vaultMessage(p: { chainTag: string; wallet: PublicKey; epoch: number; seq: number; wraps: readonly Wrap[]; box: Box; at: number; nonce: string }): Promise<Uint8Array> {
  if (!Number.isSafeInteger(p.at) || p.at < 0) throw new ChargeError("at: unix seconds");
  return concat(enc.encode(VAULT_DOMAIN), str(p.chainTag), p.wallet.toBytes(), u32(uint(p.epoch, "epoch")), u32(uint(p.seq, "seq")), await vaultBodyHash(p.wraps, p.box), i64(p.at), parseNonce(p.nonce));
}

/** The binding (v3): signs the whole X-Wing public key, i.e. both its ML-KEM-768 and its X25519 half, and the algorithm id. */
export function recipientMessage(p: { chainTag: string; wallet: PublicKey; device: string; cred: string; alg: string; pub: string; kind: DeviceKind; at: number; nonce: string }): Uint8Array {
  if (!/^0[23][0-9a-f]{64}$/.test(p.device)) throw new ChargeError("device: a compressed P-256 key (hex)");
  if (p.kind !== "prf" && p.kind !== "local") throw new ChargeError("kind: prf or local");
  if (!Number.isSafeInteger(p.at) || p.at < 0) throw new ChargeError("at: unix seconds");
  return concat(
    enc.encode(RECIPIENT_DOMAIN),
    str(p.chainTag),
    p.wallet.toBytes(),
    fromHex(p.device),
    sha256Hex(p.cred, "cred"),
    str(algId(p.alg, KEM_ALG, "alg")),
    bytes(kemPub(p.pub, "pub")),
    new Uint8Array([p.kind === "prf" ? 1 : 0]),
    i64(p.at),
    parseNonce(p.nonce),
  );
}

export function legacyDeleteMessage(p: { chainTag: string; wallet: PublicKey; seq: number; at: number; nonce: string }): Uint8Array {
  if (!Number.isSafeInteger(p.at) || p.at < 0) throw new ChargeError("at: unix seconds");
  return concat(enc.encode(LEGACY_DELETE_DOMAIN), str(p.chainTag), p.wallet.toBytes(), u32(uint(p.seq, "seq")), i64(p.at), parseNonce(p.nonce));
}

/** "Delete all contacts": the owner signs the deletion's seq and the deleted epoch. */
export function deleteAllMessage(p: { chainTag: string; wallet: PublicKey; seq: number; epoch: number; at: number; nonce: string }): Uint8Array {
  if (!Number.isSafeInteger(p.at) || p.at < 0) throw new ChargeError("at: unix seconds");
  return concat(enc.encode(DELETE_ALL_DOMAIN), str(p.chainTag), p.wallet.toBytes(), u32(uint(p.seq, "seq")), u32(uint(p.epoch, "epoch")), i64(p.at), parseNonce(p.nonce));
}

// ------------------------------------------------------------------ parsing and verification

const unixAt = (v: unknown) => {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) throw new ContactsCryptoError("malformed", "at: unix seconds");
  return v;
};

/** Checks a v2 vault's shape and algorithm ids (not its signature). Throws ContactsCryptoError ("unknown-alg" for an id it does not know) or ChargeError. */
export function parseVault(raw: unknown): Vault {
  const o = (raw ?? {}) as Record<string, unknown>;
  if (o.v !== 2) throw new ContactsCryptoError("malformed", "vault: unknown version");
  const wallet = parseKey(o.wallet, "wallet").toBase58();
  const epoch = uint(o.epoch, "epoch");
  const seq = uint(o.seq, "seq");
  if (epoch < 1 || seq < 1) throw new ContactsCryptoError("malformed", "vault: epoch and seq start at 1");
  if (!Array.isArray(o.wraps) || o.wraps.length < 1 || o.wraps.length > MAX_RECIPIENTS) throw new ContactsCryptoError("malformed", `vault: 1 to ${MAX_RECIPIENTS} wraps`);
  const wraps = o.wraps.map((w: Record<string, unknown>): Wrap => {
    const alg = algId(w?.alg, WRAP_ALG, "wrap.alg");
    sha256Hex(w.to, "wrap.to");
    b64(w.kem, "wrap.kem", KEM_CT_BYTES);
    b64(w.iv, "wrap.iv", 12);
    b64(w.ct, "wrap.ct", 48);
    return { alg, to: w.to as string, kem: w.kem as string, iv: w.iv as string, ct: w.ct as string };
  });
  if (new Set(wraps.map((w) => w.to)).size !== wraps.length) throw new ContactsCryptoError("malformed", "vault: two wraps for one device");
  const box = (o.box ?? {}) as Record<string, unknown>;
  const boxAlg = algId(box.alg, BOX_ALG, "box.alg");
  b64(box.iv, "box.iv", 12);
  const ct = b64(box.ct, "box.ct");
  if (ct.length < 16 + PAD_BYTES || ct.length > MAX_BOX_BYTES + 16) throw new ContactsCryptoError("malformed", "box.ct: size");
  const at = unixAt(o.at);
  if (typeof o.nonce !== "string" || typeof o.message !== "string") throw new ContactsCryptoError("malformed", "vault: nonce and message");
  return { v: 2, wallet, epoch, seq, wraps, box: { alg: boxAlg, iv: box.iv as string, ct: box.ct as string }, at, nonce: o.nonce, message: o.message, proof: parseProof(o.proof) };
}

export function parseTombstone(raw: unknown): Tombstone {
  const o = (raw ?? {}) as Record<string, unknown>;
  if (o.v !== "deleted") throw new ContactsCryptoError("malformed", "tombstone: unknown version");
  const wallet = parseKey(o.wallet, "wallet").toBase58();
  const seq = uint(o.seq, "seq");
  const epoch = uint(o.epoch, "epoch");
  if (seq < 1) throw new ContactsCryptoError("malformed", "tombstone: seq starts at 1");
  const at = unixAt(o.at);
  if (typeof o.nonce !== "string" || typeof o.message !== "string") throw new ContactsCryptoError("malformed", "tombstone: nonce and message");
  return { v: "deleted", wallet, seq, epoch, at, nonce: o.nonce, message: o.message, proof: parseProof(o.proof) };
}

/** Checks a v3 enrollment's shape and algorithm id. v2 (P-256) records are refused ("unknown-alg" or "malformed"). */
export function parseRecipient(raw: unknown): Recipient {
  const o = (raw ?? {}) as Record<string, unknown>;
  const alg = algId(o.alg, KEM_ALG, "recipient.alg");
  if (typeof o.device !== "string" || !/^0[23][0-9a-f]{64}$/.test(o.device)) throw new ContactsCryptoError("malformed", "device: a compressed P-256 key (hex)");
  sha256Hex(o.cred, "cred");
  kemPub(o.pub, "pub");
  if (o.kind !== "prf" && o.kind !== "local") throw new ContactsCryptoError("malformed", "kind: prf or local");
  const at = unixAt(o.at);
  if (typeof o.nonce !== "string" || typeof o.message !== "string") throw new ContactsCryptoError("malformed", "recipient: nonce and message");
  return { alg, device: o.device, cred: o.cred as string, pub: o.pub as string, kind: o.kind, at, nonce: o.nonce, message: o.message, proof: parseProof(o.proof) };
}

/** An owner signature (passkey or charges session key) of the wallet at `at`; "bad-signature" otherwise. */
async function verifyOwner(chain: AccountReader, wallet: PublicKey, expected: Uint8Array, message: string, proof: WriteProof, at: number, what: string): Promise<void> {
  if (message !== toBase64Url(expected)) throw new ContactsCryptoError("bad-signature", `the ${what} does not match what was signed`);
  try {
    await verifyWriteProof(chain, wallet, expected, proof, { allowAgent: false, allowSession: true, activeAt: at });
  } catch (e) {
    if (e instanceof ChargeError) throw new ContactsCryptoError("bad-signature", `the ${what}'s signature is not valid: ${e.message}`);
    throw e;
  }
}

/**
 * Verifies the owner's signature over the vault's ciphertext and algorithm ids against the wallet's
 * on-chain keys. Throws ContactsCryptoError "bad-signature" (an RPC failure is rethrown as is).
 */
export async function verifyVault(chain: AccountReader, v: Vault, chainTag: string = DEVNET_CHAIN_TAG): Promise<void> {
  const wallet = parseKey(v.wallet, "wallet");
  const expected = await vaultMessage({ chainTag, wallet, epoch: v.epoch, seq: v.seq, wraps: v.wraps, box: v.box, at: v.at, nonce: v.nonce });
  await verifyOwner(chain, wallet, expected, v.message, v.proof, v.at, "vault");
}

export async function verifyTombstone(chain: AccountReader, t: Tombstone, chainTag: string = DEVNET_CHAIN_TAG): Promise<void> {
  const wallet = parseKey(t.wallet, "wallet");
  const expected = deleteAllMessage({ chainTag, wallet, seq: t.seq, epoch: t.epoch, at: t.at, nonce: t.nonce });
  await verifyOwner(chain, wallet, expected, t.message, t.proof, t.at, "deletion");
}

/**
 * The device-key binding (W7b, v3 in W7c): true only when the recipient's X-Wing key was enrolled
 * with a WebAuthn assertion of the passkey it names (a session key is not enough), over the whole
 * public key (ML-KEM and X25519 halves) and its algorithm id, and that passkey is ACTIVE on the
 * wallet now (`active`: the on-chain devices) with the same credential id hash. Nothing is ever
 * wrapped for a key this refuses (contacts-engine.ts). A bad signature is false; an RPC failure is
 * rethrown.
 */
export async function recipientValid(chain: AccountReader, wallet: PublicKey, r: Recipient, active: readonly ActiveDevice[], chainTag: string = DEVNET_CHAIN_TAG): Promise<boolean> {
  if (r.alg !== KEM_ALG) return false;
  const device = active.find((k) => hex(k.pubkey) === r.device);
  if (!device || hex(device.credentialIdHash) !== r.cred) return false;
  if (r.proof.kind !== "passkey") return false;
  let expected: Uint8Array;
  try {
    expected = recipientMessage({ chainTag, wallet, device: r.device, cred: r.cred, alg: r.alg, pub: r.pub, kind: r.kind, at: r.at, nonce: r.nonce });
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

// ================================================================== legacy v1 (W7), READ-ONLY
//
// Vault v1: wraps P256-HKDF256-A256GCM (ephemeral ECDH P-256 + HKDF-SHA-256 + AES-256-GCM, keys
// addressed by their uncompressed P-256 public key) and a box without an algorithm id. Kept only so
// a device holding its W7 P-256 key can open a v1 vault ONCE and migrate it (contacts-engine.ts);
// nothing here writes a v1 envelope. Delete with the migration window (docs/crypto-policy.md §4).

export const LEGACY_WRAP_ALG = "P256-HKDF256-A256GCM";
const LEGACY_VAULT_DOMAIN = "niara-wallet:contacts-vault:v1";
const LEGACY_BOX_DOMAIN = "niara-wallet:contacts-box:v1";
const LEGACY_WRAP_DOMAIN = "niara-wallet:contacts-wrap:v1";
const LEGACY_DEVICE_KEY_INFO = "niara-wallet:contacts-device-ecdh:v1";

export interface LegacyWrap {
  /** Recipient device public key, uncompressed P-256 (65 bytes), hex. */
  to: string;
  eph: string;
  iv: string;
  ct: string;
}

export interface LegacyVault {
  v: 1;
  wallet: string;
  epoch: number;
  seq: number;
  wraps: LegacyWrap[];
  box: { iv: string; ct: string };
  at: number;
  nonce: string;
  message: string;
  proof: WriteProof;
}

/** A W7 device key: P-256 ECDH, private key non-extractable. Only to open a v1 vault for migration. */
export interface LegacyDeviceKey {
  kind: DeviceKind;
  pub: Uint8Array;
  privateKey: CryptoKey;
}

const point = (v: unknown, what: string) => {
  if (typeof v !== "string" || !/^04[0-9a-f]{128}$/.test(v)) throw new ContactsCryptoError("malformed", `${what}: an uncompressed P-256 key (hex)`);
  return fromHex(v);
};

export function parseLegacyVault(raw: unknown): LegacyVault {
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
    b64(w?.ct, "wrap.ct", 48);
    return { to: w.to as string, eph: w.eph as string, iv: w.iv as string, ct: w.ct as string };
  });
  const box = (o.box ?? {}) as Record<string, unknown>;
  b64(box.iv, "box.iv", 12);
  const ct = b64(box.ct, "box.ct");
  if (ct.length < 16 + PAD_BYTES || ct.length > MAX_BOX_BYTES + 16) throw new ContactsCryptoError("malformed", "box.ct: size");
  const at = unixAt(o.at);
  if (typeof o.nonce !== "string" || typeof o.message !== "string") throw new ContactsCryptoError("malformed", "vault: nonce and message");
  return { v: 1, wallet, epoch, seq, wraps, box: { iv: box.iv as string, ct: box.ct as string }, at, nonce: o.nonce, message: o.message, proof: parseProof(o.proof) };
}

export async function legacyVaultMessage(p: { chainTag: string; wallet: PublicKey; epoch: number; seq: number; wraps: readonly LegacyWrap[]; box: { iv: string; ct: string }; at: number; nonce: string }): Promise<Uint8Array> {
  const sorted = [...p.wraps].sort((a, b) => (a.to < b.to ? -1 : a.to > b.to ? 1 : 0));
  const parts: Uint8Array[] = [u32(sorted.length)];
  for (const w of sorted) parts.push(point(w.to, "wrap.to"), point(w.eph, "wrap.eph"), b64(w.iv, "wrap.iv", 12), bytes(b64(w.ct, "wrap.ct")));
  parts.push(b64(p.box.iv, "box.iv", 12), bytes(b64(p.box.ct, "box.ct")));
  const body = await sha256(concat(...parts));
  return concat(enc.encode(LEGACY_VAULT_DOMAIN), str(p.chainTag), p.wallet.toBytes(), u32(uint(p.epoch, "epoch")), u32(uint(p.seq, "seq")), body, i64(p.at), parseNonce(p.nonce));
}

export async function verifyLegacyVault(chain: AccountReader, v: LegacyVault, chainTag: string = DEVNET_CHAIN_TAG): Promise<void> {
  const wallet = parseKey(v.wallet, "wallet");
  await verifyOwner(chain, wallet, await legacyVaultMessage({ ...v, chainTag, wallet }), v.message, v.proof, v.at, "vault");
}

/** Opens a verified v1 vault with this device's W7 P-256 key. Throws "no-wrap" or "bad-tag". */
export async function openLegacyVault(v: LegacyVault, key: LegacyDeviceKey, chainTag: string = DEVNET_CHAIN_TAG): Promise<{ dk: Uint8Array; contacts: ContactEntry[] }> {
  const wallet = parseKey(v.wallet, "wallet");
  const w = v.wraps.find((x) => x.to === hex(key.pub));
  if (!w) throw new ContactsCryptoError("no-wrap", "no data key is wrapped for this device's previous key");
  const ephPub = point(w.eph, "wrap.eph");
  const info = concat(enc.encode(LEGACY_WRAP_DOMAIN), str(chainTag), wallet.toBytes(), u32(v.epoch));
  let dk: Uint8Array;
  try {
    const eph = await subtle().importKey("raw", buf(ephPub), { name: "ECDH", namedCurve: "P-256" }, true, []);
    const shared = new Uint8Array(await subtle().deriveBits({ name: "ECDH", public: eph }, key.privateKey, 256));
    const ikm = await subtle().importKey("raw", buf(shared), "HKDF", false, ["deriveKey"]);
    shared.fill(0);
    const kek = await subtle().deriveKey({ name: "HKDF", hash: "SHA-256", salt: buf(concat(ephPub, key.pub)), info: buf(info) }, ikm, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    dk = new Uint8Array(await subtle().decrypt({ name: "AES-GCM", iv: buf(b64(w.iv, "wrap.iv", 12)), additionalData: buf(info) }, kek, buf(b64(w.ct, "wrap.ct"))));
  } catch {
    throw new ContactsCryptoError("bad-tag", "the v1 wrapped data key does not decrypt");
  }
  const aad = concat(enc.encode(LEGACY_BOX_DOMAIN), str(chainTag), wallet.toBytes(), u32(v.epoch), u32(v.seq));
  const contacts = decodeList(await aesOpen(dk, b64(v.box.iv, "box.iv", 12), b64(v.box.ct, "box.ct"), aad, "the v1 contact list"));
  return { dk, contacts };
}

/** The W7 P-256 device key of a passkey's PRF output (to open a v1 vault on a new browser). `prf` is wiped. */
export async function legacyDeviceKeyFromPrf(prf: Uint8Array, wallet: PublicKey): Promise<LegacyDeviceKey> {
  if (prf.length !== 32) throw new ContactsCryptoError("malformed", "a PRF output is 32 bytes");
  const ikm = await subtle().importKey("raw", buf(prf), "HKDF", false, ["deriveBits"]);
  prf.fill(0);
  const okm = new Uint8Array(await subtle().deriveBits({ name: "HKDF", hash: "SHA-256", salt: buf(wallet.toBytes()), info: buf(enc.encode(LEGACY_DEVICE_KEY_INFO)) }, ikm, 48 * 8));
  const d = mapHashToField(okm, p256.CURVE.n);
  okm.fill(0);
  const pub = p256.getPublicKey(d, false);
  const jwk: JsonWebKey = { kty: "EC", crv: "P-256", d: toBase64Url(d), x: toBase64Url(pub.slice(1, 33)), y: toBase64Url(pub.slice(33)), ext: false };
  d.fill(0);
  const privateKey = await subtle().importKey("jwk", jwk, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  jwk.d = "";
  return { kind: "prf", pub, privateKey };
}
