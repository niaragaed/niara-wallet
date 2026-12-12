// End-to-end encrypted contacts (docs/contacts-e2e-design.md): formats and primitives. WebCrypto
// plus the hybrid KEM of contacts-kem.ts (browser and Node), no storage and no network here.
//
//   DK      256-bit data key per wallet and epoch; encrypts the whole list (the "box", A256GCM).
//   device  "prf": an X-Wing key pair (ML-KEM-768 + X25519, contacts-kem.ts) from the passkey's
//           WebAuthn PRF output (HKDF to the 32-byte X-Wing seed). "local" (no PRF, W7d): a random
//           X-Wing key pair AND a P-256 ECDH key pair whose private key is a non-extractable
//           CryptoKey, both kept in IndexedDB (the X-Wing key native non-extractable, or its seed
//           sealed under a non-extractable key).
//   wrap    DK encrypted to one device's public key(s). prf: X-Wing encapsulation + HKDF-SHA-256 +
//           AES-256-GCM (XWING768-HKDF256-A256GCM). local: X-Wing AND an ephemeral-static ECDH
//           P-256 exchange with the device's non-extractable key, HKDF-SHA-256 over both shared
//           secrets (XWING768+ECDHP256-HKDF256-A256GCM), so a copied X-Wing seed alone opens nothing
//           (W7d). Harvested ciphertext stays closed to an attacker who later breaks X25519 (ML-KEM)
//           or ML-KEM (X25519): both must fall.
//   vault   { epoch, seq, wraps, box } v2: the only server record, signed by an owner device over
//           the ciphertext and the algorithm ids (the existing WriteProof: a passkey, or the
//           charges session key).
//   binding a device's public key (v3: the whole X-Wing key, so the ML-KEM AND the X25519 halves,
//           and for a local device also its P-256 ECDH key) is enrolled with a WebAuthn assertion of that device's own passkey (never a session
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
/** The wraps of local (non-PRF) devices: X-Wing + ECDH P-256 (W7d). */
export const LOCAL_WRAP_DOMAIN = "niara-wallet:contacts-wrap-local:v1";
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
/** The wrap of a local device (W7d): X-Wing and ephemeral-static ECDH P-256, HKDF-SHA-256 over both secrets, AES-256-GCM. */
export const LOCAL_WRAP_ALG = "XWING768+ECDHP256-HKDF256-A256GCM";
/** The device-key algorithm of a local device (W7d): an X-Wing key and a P-256 ECDH key, both required. */
export const LOCAL_KEM_ALG = "MLKEM768-X25519+ECDH-P256";
/** Uncompressed P-256 public key bytes. */
export const EC_PUB_BYTES = 65;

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

/** A PRF device's wrap: X-Wing only. */
export interface XWingWrap {
  alg: typeof WRAP_ALG;
  /** The recipient: SHA-256 of its X-Wing public key, hex (recipientId). */
  to: string;
  /** The X-Wing ciphertext (1120 bytes), base64url. */
  kem: string;
  iv: string;
  ct: string;
}

/** A local device's wrap (W7d): X-Wing and ECDH P-256. */
export interface LocalWrap {
  alg: typeof LOCAL_WRAP_ALG;
  /** The recipient: SHA-256 of its X-Wing public key || its P-256 public key, hex (recipientKeyId). */
  to: string;
  /** The X-Wing ciphertext (1120 bytes), base64url. */
  kem: string;
  /** The ephemeral P-256 public key, uncompressed (65 bytes), base64url. */
  eph: string;
  iv: string;
  ct: string;
}

export type Wrap = XWingWrap | LocalWrap;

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

/** The device-key algorithm: X-Wing alone (PRF devices), or X-Wing and P-256 (local devices, W7d). */
export type DeviceAlg = typeof KEM_ALG | typeof LOCAL_KEM_ALG;

export interface Recipient {
  /** KEM_ALG for a "prf" device, LOCAL_KEM_ALG for a "local" one (W7d; a local X-Wing-only record is refused). */
  alg: DeviceAlg;
  /** The passkey (on-chain device key) that enrolled this device key: compressed P-256, hex. */
  device: string;
  /** SHA-256 of that passkey's credential id (hex), as stored on-chain for the device. */
  cred: string;
  /** The device's X-Wing public key (ML-KEM-768 1184 bytes || X25519 32 bytes), base64url. */
  pub: string;
  /** LOCAL_KEM_ALG only: the device's P-256 ECDH public key, uncompressed (65 bytes), base64url. */
  ec?: string;
  kind: DeviceKind;
  at: number;
  nonce: string;
  message: string;
  proof: WriteProof;
}

/** A local device's P-256 ECDH key (W7d): the private key is a non-extractable CryptoKey (deriveBits). */
export interface EcPart {
  pub: Uint8Array;
  key: CryptoKey;
}

/**
 * This device's key: the public key is shared; the X-Wing secret is a non-extractable CryptoKey or
 * the JS seed (contacts-kem.ts). A local device (LOCAL_KEM_ALG) also has `ec`. A local key with
 * KEM_ALG and no `ec` is the W7c form, replaced at the next unlock (contacts-engine.ts).
 */
export interface DeviceKey {
  kind: DeviceKind;
  alg: DeviceAlg;
  pub: Uint8Array;
  secret: KemSecret;
  ec?: EcPart;
}

/** What a wrap is made for: a recipient's public key(s). */
export interface RecipientKey {
  alg: DeviceAlg;
  pub: Uint8Array;
  /** LOCAL_KEM_ALG: the P-256 public key, uncompressed. */
  ec?: Uint8Array;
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
const ecPoint = (v: unknown, what: string) => {
  const out = b64(v, what, EC_PUB_BYTES);
  if (out[0] !== 4) throw new ContactsCryptoError("malformed", `${what}: an uncompressed P-256 key`);
  return out;
};
/** A device-key algorithm id: X-Wing alone or X-Wing + P-256, else "unknown-alg". */
const deviceAlg = (v: unknown, what: string): DeviceAlg => {
  if (v === KEM_ALG || v === LOCAL_KEM_ALG) return v;
  throw new ContactsCryptoError("unknown-alg", `${what}: unknown algorithm ${typeof v === "string" ? JSON.stringify(v.slice(0, 40)) : "(none)"}`);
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

/** The recipient id of an X-Wing public key: SHA-256, hex (a PRF device's id, and W7c's). */
export async function recipientId(pub: Uint8Array): Promise<string> {
  return hex(await sha256(pub));
}

/** The recipient id of a device key: SHA-256 of the X-Wing key, followed by the P-256 key for a local device. */
export async function recipientKeyId(k: { alg: DeviceAlg; pub: Uint8Array; ec?: Uint8Array | EcPart }): Promise<string> {
  return hex(await recipientIdBytes(k));
}

async function recipientIdBytes(k: { alg: DeviceAlg; pub: Uint8Array; ec?: Uint8Array | EcPart }): Promise<Uint8Array> {
  if (k.alg === KEM_ALG) return sha256(k.pub);
  const ec = k.ec instanceof Uint8Array ? k.ec : k.ec?.pub;
  if (!ec || ec.length !== EC_PUB_BYTES) throw new ContactsCryptoError("malformed", "a local device key has a P-256 public key");
  return sha256(concat(k.pub, ec));
}

/** The public part of a device key (what others wrap for). */
export function recipientKeyOf(k: DeviceKey): RecipientKey {
  return k.alg === LOCAL_KEM_ALG ? { alg: k.alg, pub: k.pub, ec: k.ec?.pub } : { alg: k.alg, pub: k.pub };
}

/** HKDF info and AES-GCM AAD of a wrap: binds the algorithm, the wallet, the epoch and the recipient. */
export function wrapInfo(c: WrapContext, to: Uint8Array): Uint8Array {
  return concat(enc.encode(WRAP_DOMAIN), str(WRAP_ALG), str(c.chainTag), c.wallet.toBytes(), u32(c.epoch), to);
}

/**
 * HKDF info and AES-GCM AAD of a local wrap (W7d): the algorithm id, the chain, the wallet, the
 * epoch, the recipient (device id), the X-Wing ciphertext (by its SHA-256: HKDF implementations
 * cap `info` at 1024 bytes, Node's and OpenSSL's among them, and the ciphertext alone is 1120) and
 * the ephemeral P-256 public key (65 bytes, as is).
 */
export async function localWrapInfo(c: WrapContext, to: Uint8Array, kemCt: Uint8Array, eph: Uint8Array): Promise<Uint8Array> {
  return concat(enc.encode(LOCAL_WRAP_DOMAIN), str(LOCAL_WRAP_ALG), str(c.chainTag), c.wallet.toBytes(), u32(c.epoch), to, await sha256(kemCt), bytes(eph));
}

/** The key-encryption key: HKDF-SHA-256 over the X-Wing shared secret, salted with the ciphertext and the public key. */
async function wrapKek(ss: Uint8Array, kemCt: Uint8Array, pub: Uint8Array, info: Uint8Array, usage: KeyUsage[]): Promise<CryptoKey> {
  const ikm = await subtle().importKey("raw", buf(ss), "HKDF", false, ["deriveKey"]);
  ss.fill(0);
  return subtle().deriveKey({ name: "HKDF", hash: "SHA-256", salt: buf(await sha256(concat(kemCt, pub))), info: buf(info) }, ikm, { name: "AES-GCM", length: 256 }, false, usage);
}

/**
 * The local key-encryption key (W7d): HKDF-SHA-256 over BOTH shared secrets (X-Wing || ECDH P-256),
 * salted with the recipient's two public keys, `info` = localWrapInfo. Both secrets are wiped.
 */
async function localWrapKek(ssKem: Uint8Array, ssEc: Uint8Array, pub: Uint8Array, ec: Uint8Array, info: Uint8Array, usage: KeyUsage[]): Promise<CryptoKey> {
  const both = concat(ssKem, ssEc);
  ssKem.fill(0);
  ssEc.fill(0);
  const ikm = await subtle().importKey("raw", buf(both), "HKDF", false, ["deriveKey"]);
  both.fill(0);
  return subtle().deriveKey({ name: "HKDF", hash: "SHA-256", salt: buf(await sha256(concat(pub, ec))), info: buf(info) }, ikm, { name: "AES-GCM", length: 256 }, false, usage);
}

const importEcPub = (raw: Uint8Array) => subtle().importKey("raw", buf(raw), { name: "ECDH", namedCurve: "P-256" }, true, []);

/** DK encrypted to one device's X-Wing public key, with a fresh encapsulation. */
export async function wrapKey(dk: Uint8Array, toPub: Uint8Array, c: WrapContext): Promise<XWingWrap> {
  if (toPub.length !== KEM_PUB_BYTES) throw new ContactsCryptoError("malformed", "an X-Wing public key is 1216 bytes");
  const to = await sha256(toPub);
  const { ss, ct: kemCt } = await kemEncapsulate(toPub);
  const info = wrapInfo(c, to);
  const iv = random(12);
  const ct = await subtle().encrypt({ name: "AES-GCM", iv: buf(iv), additionalData: buf(info) }, await wrapKek(ss, kemCt, toPub, info, ["encrypt"]), buf(dk));
  return { alg: WRAP_ALG, to: hex(to), kem: toBase64Url(kemCt), iv: toBase64Url(iv), ct: toBase64Url(new Uint8Array(ct)) };
}

/** DK encrypted to a local device (W7d): a fresh X-Wing encapsulation AND a fresh ephemeral P-256 key against the device's P-256 key. */
export async function wrapKeyLocal(dk: Uint8Array, to: { pub: Uint8Array; ec: Uint8Array }, c: WrapContext): Promise<LocalWrap> {
  if (to.pub.length !== KEM_PUB_BYTES) throw new ContactsCryptoError("malformed", "an X-Wing public key is 1216 bytes");
  if (to.ec.length !== EC_PUB_BYTES || to.ec[0] !== 4) throw new ContactsCryptoError("malformed", "a P-256 public key is 65 bytes, uncompressed");
  const id = await recipientIdBytes({ alg: LOCAL_KEM_ALG, pub: to.pub, ec: to.ec });
  const recipientEc = await importEcPub(to.ec);
  const { ss, ct: kemCt } = await kemEncapsulate(to.pub);
  const eph = await subtle().generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const ephPub = new Uint8Array(await subtle().exportKey("raw", eph.publicKey));
  const ssEc = new Uint8Array(await subtle().deriveBits({ name: "ECDH", public: recipientEc }, eph.privateKey, 256));
  const info = await localWrapInfo(c, id, kemCt, ephPub);
  const iv = random(12);
  const kek = await localWrapKek(ss, ssEc, to.pub, to.ec, info, ["encrypt"]);
  const ct = await subtle().encrypt({ name: "AES-GCM", iv: buf(iv), additionalData: buf(info) }, kek, buf(dk));
  return { alg: LOCAL_WRAP_ALG, to: hex(id), kem: toBase64Url(kemCt), eph: toBase64Url(ephPub), iv: toBase64Url(iv), ct: toBase64Url(new Uint8Array(ct)) };
}

/** DK wrapped for a recipient key, in the construction its algorithm id names. */
export async function wrapFor(dk: Uint8Array, k: RecipientKey, c: WrapContext): Promise<Wrap> {
  if (k.alg === KEM_ALG) return wrapKey(dk, k.pub, c);
  if (k.alg === LOCAL_KEM_ALG && k.ec) return wrapKeyLocal(dk, { pub: k.pub, ec: k.ec }, c);
  throw new ContactsCryptoError("unknown-alg", "no wrap construction for this device key");
}

/**
 * DK from the wrap addressed to `device`. Throws "no-wrap", "unknown-alg" or "bad-tag". A local
 * device opens only a local wrap and needs BOTH its X-Wing secret and its P-256 private key.
 */
export async function unwrapKey(wraps: readonly Wrap[], device: DeviceKey, c: WrapContext): Promise<Uint8Array> {
  const to = await recipientIdBytes(device);
  const w = wraps.find((x) => x.to === hex(to));
  if (!w) throw new ContactsCryptoError("no-wrap", "no data key is wrapped for this device yet");
  const want = device.alg === LOCAL_KEM_ALG ? LOCAL_WRAP_ALG : WRAP_ALG;
  algId(w.alg, want, "wrap.alg");
  const kemCt = b64(w.kem, "wrap.kem", KEM_CT_BYTES);
  const iv = b64(w.iv, "wrap.iv", 12);
  const ct = b64(w.ct, "wrap.ct", 48);
  // Shape problems are "malformed", decided before any decryption: a local wrap needs this device's
  // P-256 key and an ephemeral key that is a P-256 point. Only a failed decryption is "bad-tag".
  let local: { ec: NonNullable<DeviceKey["ec"]>; eph: Uint8Array; ephKey: CryptoKey } | null = null;
  if (w.alg === LOCAL_WRAP_ALG) {
    // No P-256 private key (none stored, or IndexedDB returned the record without its CryptoKey).
    if (!device.ec || !(device.ec.key instanceof CryptoKey)) throw new ContactsCryptoError("malformed", "this device has no P-256 key");
    const eph = ecPoint(w.eph, "wrap.eph");
    let ephKey: CryptoKey;
    try {
      ephKey = await importEcPub(eph);
    } catch {
      throw new ContactsCryptoError("malformed", "wrap.eph: not a P-256 point");
    }
    local = { ec: device.ec, eph, ephKey };
  }
  let dk: Uint8Array;
  try {
    // X-Wing never fails on a wrong ciphertext (implicit rejection): the GCM tag below does.
    const ss = await kemDecapsulate(device.secret, kemCt);
    let kek: CryptoKey;
    let info: Uint8Array;
    if (local) {
      const ssEc = new Uint8Array(await subtle().deriveBits({ name: "ECDH", public: local.ephKey }, local.ec.key, 256));
      info = await localWrapInfo(c, to, kemCt, local.eph);
      kek = await localWrapKek(ss, ssEc, device.pub, local.ec.pub, info, ["decrypt"]);
    } else {
      info = wrapInfo(c, to);
      kek = await wrapKek(ss, kemCt, device.pub, info, ["decrypt"]);
    }
    dk = new Uint8Array(await subtle().decrypt({ name: "AES-GCM", iv: buf(iv), additionalData: buf(info) }, kek, buf(ct)));
  } catch (e) {
    // Our own errors keep their code; any failure of the decryption itself is the tag.
    if (e instanceof ContactsCryptoError) throw e;
    throw new ContactsCryptoError("bad-tag", "the wrapped data key does not decrypt (altered, or another device key)");
  }
  if (dk.length !== 32) throw new ContactsCryptoError("malformed", "the data key is not 32 bytes");
  return dk;
}

/** The box and one wrap per recipient key (deduplicated, sorted by recipient id). A bare Uint8Array is an X-Wing (PRF) key. */
export async function sealVaultBody(dk: Uint8Array, list: readonly ContactEntry[], recipients: readonly (Uint8Array | RecipientKey)[], c: BoxContext): Promise<{ wraps: Wrap[]; box: Box }> {
  const seen = new Map<string, RecipientKey>();
  for (const r of recipients) {
    const k: RecipientKey = r instanceof Uint8Array ? { alg: KEM_ALG, pub: r } : r;
    seen.set(await recipientKeyId(k), k);
  }
  if (seen.size === 0) throw new ContactsCryptoError("malformed", "a vault needs at least one recipient");
  if (seen.size > MAX_RECIPIENTS) throw new ChargeError(`At most ${MAX_RECIPIENTS} device keys`);
  const wraps = await Promise.all([...seen.values()].map((k) => wrapFor(dk, k, c)));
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

/**
 * A random device key for a browser without PRF (W7d): an X-Wing key pair (native: generated
 * non-extractable; JS: a seed the caller keeps sealed) AND a P-256 ECDH key pair whose private key
 * is generated non-extractable, so it can only be used by this page while it is open.
 */
export async function newLocalDeviceKey(opts: KemKeyOptions = {}): Promise<DeviceKey> {
  const pair = await kemGenerate(opts);
  const ec = await subtle().generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const ecPub = new Uint8Array(await subtle().exportKey("raw", ec.publicKey));
  return { kind: "local", alg: LOCAL_KEM_ALG, pub: pair.pub, secret: pair.secret, ec: { pub: ecPub, key: ec.privateKey } };
}

/** A local device key in the W7c form (X-Wing only, no P-256 key): replaced at the next unlock (W7d). */
export function outdatedDeviceKey(k: DeviceKey): boolean {
  return k.kind === "local" && (k.alg !== LOCAL_KEM_ALG || !k.ec);
}

// ------------------------------------------------------------------ signed messages

/** A wrap algorithm id this version knows, else "unknown-alg". */
const wrapAlg = (v: unknown): typeof WRAP_ALG | typeof LOCAL_WRAP_ALG => {
  if (v === WRAP_ALG || v === LOCAL_WRAP_ALG) return v;
  return algId(v, WRAP_ALG, "wrap.alg");
};

/** SHA-256 over the algorithm ids, the wraps (sorted by recipient) and the box: what the owner's signature covers. */
export async function vaultBodyHash(wraps: readonly Wrap[], box: Box): Promise<Uint8Array> {
  const sorted = [...wraps].sort((a, b) => (a.to < b.to ? -1 : a.to > b.to ? 1 : 0));
  const parts: Uint8Array[] = [u32(sorted.length)];
  for (const w of sorted) {
    // An X-Wing wrap hashes exactly as in W7c (its signatures still verify); a local wrap adds its ephemeral P-256 key.
    const alg = wrapAlg(w.alg);
    parts.push(str(alg), sha256Hex(w.to, "wrap.to"), bytes(b64(w.kem, "wrap.kem")));
    if (alg === LOCAL_WRAP_ALG) parts.push(bytes(ecPoint((w as LocalWrap).eph, "wrap.eph")));
    parts.push(b64(w.iv, "wrap.iv", 12), bytes(b64(w.ct, "wrap.ct")));
  }
  parts.push(str(algId(box.alg, BOX_ALG, "box.alg")), b64(box.iv, "box.iv", 12), bytes(b64(box.ct, "box.ct")));
  return sha256(concat(...parts));
}

export async function vaultMessage(p: { chainTag: string; wallet: PublicKey; epoch: number; seq: number; wraps: readonly Wrap[]; box: Box; at: number; nonce: string }): Promise<Uint8Array> {
  if (!Number.isSafeInteger(p.at) || p.at < 0) throw new ChargeError("at: unix seconds");
  return concat(enc.encode(VAULT_DOMAIN), str(p.chainTag), p.wallet.toBytes(), u32(uint(p.epoch, "epoch")), u32(uint(p.seq, "seq")), await vaultBodyHash(p.wraps, p.box), i64(p.at), parseNonce(p.nonce));
}

/** Which device-key algorithm each kind uses (W7d): prf X-Wing alone, local X-Wing + P-256. */
function checkKindAlg(kind: DeviceKind, alg: DeviceAlg, ec: unknown): void {
  if (kind === "prf" && (alg !== KEM_ALG || ec !== undefined)) throw new ContactsCryptoError("malformed", "a PRF device key is X-Wing only");
  if (kind === "local" && alg !== LOCAL_KEM_ALG) throw new ContactsCryptoError("unknown-alg", `a local device key is ${LOCAL_KEM_ALG} (the W7c X-Wing-only form is enrolled again at the next unlock)`);
  if (kind === "local" && ec === undefined) throw new ContactsCryptoError("malformed", "a local device key has a P-256 public key");
}

/**
 * The binding (v3): signs the algorithm id and the whole X-Wing public key (its ML-KEM-768 and its
 * X25519 half); for a local device (LOCAL_KEM_ALG, W7d) also its P-256 public key.
 */
export function recipientMessage(p: { chainTag: string; wallet: PublicKey; device: string; cred: string; alg: string; pub: string; ec?: string; kind: DeviceKind; at: number; nonce: string }): Uint8Array {
  if (!/^0[23][0-9a-f]{64}$/.test(p.device)) throw new ChargeError("device: a compressed P-256 key (hex)");
  if (p.kind !== "prf" && p.kind !== "local") throw new ChargeError("kind: prf or local");
  if (!Number.isSafeInteger(p.at) || p.at < 0) throw new ChargeError("at: unix seconds");
  const alg = deviceAlg(p.alg, "alg");
  checkKindAlg(p.kind, alg, p.ec);
  return concat(
    enc.encode(RECIPIENT_DOMAIN),
    str(p.chainTag),
    p.wallet.toBytes(),
    fromHex(p.device),
    sha256Hex(p.cred, "cred"),
    str(alg),
    bytes(kemPub(p.pub, "pub")),
    ...(alg === LOCAL_KEM_ALG ? [bytes(ecPoint(p.ec, "ec"))] : []),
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
    const alg = wrapAlg(w?.alg);
    sha256Hex(w.to, "wrap.to");
    b64(w.kem, "wrap.kem", KEM_CT_BYTES);
    b64(w.iv, "wrap.iv", 12);
    b64(w.ct, "wrap.ct", 48);
    if (alg === LOCAL_WRAP_ALG) {
      ecPoint(w.eph, "wrap.eph");
      return { alg, to: w.to as string, kem: w.kem as string, eph: w.eph as string, iv: w.iv as string, ct: w.ct as string };
    }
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

/**
 * Checks a v3 enrollment's shape and algorithm id: a "prf" device with KEM_ALG, a "local" device
 * with LOCAL_KEM_ALG and its P-256 key (W7d). v2 (P-256) records and W7c local X-Wing-only records
 * are refused ("unknown-alg" or "malformed").
 */
export function parseRecipient(raw: unknown): Recipient {
  const o = (raw ?? {}) as Record<string, unknown>;
  const alg = deviceAlg(o.alg, "recipient.alg");
  if (typeof o.device !== "string" || !/^0[23][0-9a-f]{64}$/.test(o.device)) throw new ContactsCryptoError("malformed", "device: a compressed P-256 key (hex)");
  sha256Hex(o.cred, "cred");
  kemPub(o.pub, "pub");
  if (o.kind !== "prf" && o.kind !== "local") throw new ContactsCryptoError("malformed", "kind: prf or local");
  checkKindAlg(o.kind, alg, o.ec);
  if (alg === LOCAL_KEM_ALG) ecPoint(o.ec, "ec");
  const at = unixAt(o.at);
  if (typeof o.nonce !== "string" || typeof o.message !== "string") throw new ContactsCryptoError("malformed", "recipient: nonce and message");
  return { alg, device: o.device, cred: o.cred as string, pub: o.pub as string, ...(alg === LOCAL_KEM_ALG ? { ec: o.ec as string } : {}), kind: o.kind, at, nonce: o.nonce, message: o.message, proof: parseProof(o.proof) };
}

/** The key(s) an enrollment names, for wrapping. */
export function recipientKeyFrom(r: Recipient): RecipientKey {
  return r.alg === LOCAL_KEM_ALG ? { alg: r.alg, pub: fromBase64Url(r.pub), ec: fromBase64Url(r.ec ?? "") } : { alg: r.alg, pub: fromBase64Url(r.pub) };
}

/**
 * An owner signature of the wallet at `at` (a device's passkey; the charges session key too unless
 * `allowSession` is false); "bad-signature" otherwise.
 */
async function verifyOwner(chain: AccountReader, wallet: PublicKey, expected: Uint8Array, message: string, proof: WriteProof, at: number, what: string, allowSession = true): Promise<void> {
  if (message !== toBase64Url(expected)) throw new ContactsCryptoError("bad-signature", `the ${what} does not match what was signed`);
  try {
    await verifyWriteProof(chain, wallet, expected, proof, { allowAgent: false, allowSession, activeAt: at });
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

/**
 * A deletion counts only when a device's passkey signed it (W7e). The charges session key signs
 * without a prompt, so a tombstone it signed (W7c wrote some) is refused here: "bad-signature".
 */
export async function verifyTombstone(chain: AccountReader, t: Tombstone, chainTag: string = DEVNET_CHAIN_TAG): Promise<void> {
  if (!passkeySigned(t)) throw new ContactsCryptoError("bad-signature", "a deletion must be signed by a device's passkey");
  const wallet = parseKey(t.wallet, "wallet");
  const expected = deleteAllMessage({ chainTag, wallet, seq: t.seq, epoch: t.epoch, at: t.at, nonce: t.nonce });
  await verifyOwner(chain, wallet, expected, t.message, t.proof, t.at, "deletion", false);
}

/** True for a tombstone signed by a device's passkey, the only kind of deletion devices obey (W7e). */
export function passkeySigned(t: Pick<Tombstone, "proof">): boolean {
  return t.proof.kind === "passkey";
}

/**
 * The device-key binding (W7b, v3 in W7c): true only when the recipient's X-Wing key was enrolled
 * with a WebAuthn assertion of the passkey it names (a session key is not enough), over the whole
 * public key (ML-KEM and X25519 halves), a local device's P-256 key too (W7d), and the algorithm id, and that passkey is ACTIVE on the
 * wallet now (`active`: the on-chain devices) with the same credential id hash. Nothing is ever
 * wrapped for a key this refuses (contacts-engine.ts). A bad signature is false; an RPC failure is
 * rethrown.
 */
export async function recipientValid(chain: AccountReader, wallet: PublicKey, r: Recipient, active: readonly ActiveDevice[], chainTag: string = DEVNET_CHAIN_TAG): Promise<boolean> {
  if (r.alg !== KEM_ALG && r.alg !== LOCAL_KEM_ALG) return false;
  const device = active.find((k) => hex(k.pubkey) === r.device);
  if (!device || hex(device.credentialIdHash) !== r.cred) return false;
  if (r.proof.kind !== "passkey") return false;
  let expected: Uint8Array;
  try {
    expected = recipientMessage({ chainTag, wallet, device: r.device, cred: r.cred, alg: r.alg, pub: r.pub, ec: r.ec, kind: r.kind, at: r.at, nonce: r.nonce });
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
