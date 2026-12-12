// The hybrid post-quantum KEM of the contacts device keys (W7c, docs/crypto-policy.md):
// X-Wing = ML-KEM-768 + X25519 (draft-connolly-cfrg-xwing-kem-11; draft-10 had the same construction and vectors), the construction the WICG
// "Modern Algorithms in the Web Cryptography API" draft names "MLKEM768-X25519".
//
//   native  the browser's own WebCrypto, when SubtleCrypto.supports() says it has MLKEM768-X25519
//           AND a known-answer check against the JS implementation passes (the same public key from
//           the same seed, the same shared secret from the same ciphertext). Private keys are
//           non-extractable CryptoKeys: their bytes never reach JavaScript.
//   js      @noble/post-quantum 0.7.1 (pinned exactly; NOT independently audited, see the policy),
//           for every other browser. The private key is the 32-byte X-Wing seed, held in memory and
//           kept at rest only sealed under a non-extractable AES key (contacts-local.ts).
//
// Both paths produce and accept the same bytes (public key 1216 = ML-KEM 1184 || X25519 32,
// ciphertext 1120, shared secret 32), so a wrap made by one opens with the other.
//
// Never log a seed, a shared secret or a private key.
import { ml_kem768_x25519 as xwing } from "@noble/post-quantum/hybrid.js";
import { fromBase64Url, toBase64Url } from "./bytes.ts";

/** The device-key algorithm id (also the WebCrypto algorithm name). */
export const KEM_ALG = "MLKEM768-X25519";
export const KEM_PUB_BYTES = 1216;
export const KEM_CT_BYTES = 1120;
export const KEM_SEED_BYTES = 32;
/** Of the public key: ML-KEM-768 first, then X25519 (the X-Wing encoding). */
export const MLKEM_PUB_BYTES = 1184;
export const MLKEM_CT_BYTES = 1088;

/** A device's KEM private key: a native non-extractable CryptoKey, or the JS seed. */
export type KemSecret = { kind: "native"; key: CryptoKey } | { kind: "js"; seed: Uint8Array };

export interface KemPair {
  pub: Uint8Array;
  secret: KemSecret;
}

const alg = { name: KEM_ALG } as unknown as Algorithm;
const buf = (b: Uint8Array) => b as BufferSource;

/** The parts of the draft API this module uses (not in the TypeScript DOM types yet). */
interface ModernSubtle {
  encapsulateBits(a: Algorithm, key: CryptoKey): Promise<{ sharedKey: ArrayBuffer; ciphertext: ArrayBuffer }>;
  decapsulateBits(a: Algorithm, key: CryptoKey, ct: BufferSource): Promise<ArrayBuffer>;
  getPublicKey(key: CryptoKey, usages: KeyUsage[]): Promise<CryptoKey>;
  importKey(format: string, data: BufferSource | JsonWebKey, a: Algorithm, extractable: boolean, usages: string[]): Promise<CryptoKey>;
  generateKey(a: Algorithm, extractable: boolean, usages: string[]): Promise<CryptoKeyPair>;
  exportKey(format: "jwk", key: CryptoKey): Promise<JsonWebKey & { pub?: string }>;
}
const modern = () => globalThis.crypto.subtle as unknown as ModernSubtle;

// A fixed known-answer input for the native check (not a secret: it only proves both paths agree).
const KAT_SEED = Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + 3) & 0xff);
const KAT_RAND = Uint8Array.from({ length: 64 }, (_, i) => (i * 13 + 5) & 0xff);

let probed: Promise<boolean> | null = null;

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

async function nativePublic(priv: CryptoKey): Promise<Uint8Array> {
  const pub = await modern().getPublicKey(priv, ["encapsulateBits" as KeyUsage]);
  const jwk = await modern().exportKey("jwk", pub);
  if (typeof jwk.pub !== "string") throw new Error("no public key in the JWK");
  const out = fromBase64Url(jwk.pub);
  if (out.length !== KEM_PUB_BYTES) throw new Error("unexpected public key size");
  return out;
}

async function probe(): Promise<boolean> {
  try {
    const S = (globalThis as { SubtleCrypto?: { supports?: (op: string, a: unknown) => boolean } }).SubtleCrypto;
    if (typeof S?.supports !== "function") return false;
    for (const op of ["generateKey", "importKey", "encapsulateBits", "decapsulateBits"]) if (!S.supports(op, alg)) return false;
    const s = modern();
    if (typeof s.getPublicKey !== "function" || typeof s.encapsulateBits !== "function" || typeof s.decapsulateBits !== "function") return false;
    // Known answer: the native key from KAT_SEED has the JS public key, and decapsulates a JS
    // ciphertext to the JS shared secret.
    const js = xwing.keygen(KAT_SEED);
    const priv = await s.importKey("raw-seed", buf(new Uint8Array(KAT_SEED)), alg, false, ["decapsulateBits"]);
    if (priv.extractable) return false;
    if (!same(await nativePublic(priv), js.publicKey)) return false;
    const e = xwing.encapsulate(js.publicKey, KAT_RAND);
    return same(new Uint8Array(await s.decapsulateBits(alg, priv, buf(e.cipherText))), e.sharedSecret);
  } catch {
    return false;
  }
}

/** "native" when this browser's WebCrypto has MLKEM768-X25519 and agrees with the JS one; else "js". Checked once per page. */
export async function kemBackend(): Promise<"native" | "js"> {
  probed ??= probe();
  return (await probed) ? "native" : "js";
}

/** Forget the backend check (tests that install or remove a WebCrypto shim). */
export function resetKemBackend(): void {
  probed = null;
}

/**
 * Where a new private key may live. `native: false` forces the JS seed even when the browser has
 * the native algorithm: Chromium 159 implements MLKEM768-X25519 but cannot store its CryptoKeys
 * (IndexedDB and structuredClone give back null), so a native key that has to outlive the page is
 * only used where contacts-local.ts proved it survives IndexedDB.
 */
export interface KemKeyOptions {
  native?: boolean;
}

const nativeAllowed = async (o: KemKeyOptions) => o.native !== false && (await kemBackend()) === "native";

/** A random device key pair: native non-extractable when possible and allowed, else a random JS seed. */
export async function kemGenerate(opts: KemKeyOptions = {}): Promise<KemPair> {
  if (await nativeAllowed(opts)) {
    const pair = await modern().generateKey(alg, false, ["encapsulateBits", "decapsulateBits"]);
    return { pub: await nativePublic(pair.privateKey), secret: { kind: "native", key: pair.privateKey } };
  }
  const seed = globalThis.crypto.getRandomValues(new Uint8Array(KEM_SEED_BYTES));
  return { pub: xwing.keygen(seed).publicKey, secret: { kind: "js", seed } };
}

/**
 * The key pair of a 32-byte X-Wing seed (a passkey PRF derivation). Native: imported
 * non-extractable and `seed` is wiped; JS: `seed` becomes the secret (not copied).
 */
export async function kemFromSeed(seed: Uint8Array, opts: KemKeyOptions = {}): Promise<KemPair> {
  if (seed.length !== KEM_SEED_BYTES) throw new Error("an X-Wing seed is 32 bytes");
  if (await nativeAllowed(opts)) {
    try {
      const key = await modern().importKey("raw-seed", buf(seed), alg, false, ["decapsulateBits"]);
      return { pub: await nativePublic(key), secret: { kind: "native", key } };
    } finally {
      seed.fill(0);
    }
  }
  return { pub: xwing.keygen(seed).publicKey, secret: { kind: "js", seed } };
}

/** A fresh shared secret and its ciphertext for a recipient public key (either backend: same bytes). */
export async function kemEncapsulate(pub: Uint8Array): Promise<{ ss: Uint8Array; ct: Uint8Array }> {
  if (pub.length !== KEM_PUB_BYTES) throw new Error("an X-Wing public key is 1216 bytes");
  if ((await kemBackend()) === "native") {
    const jwk = { kty: "AKP", alg: KEM_ALG, key_ops: ["encapsulateBits"], ext: true, pub: toBase64Url(pub) } as JsonWebKey;
    const key = await modern().importKey("jwk", jwk, alg, true, ["encapsulateBits"]);
    const e = await modern().encapsulateBits(alg, key);
    return { ss: new Uint8Array(e.sharedKey), ct: new Uint8Array(e.ciphertext) };
  }
  const e = xwing.encapsulate(pub);
  return { ss: e.sharedSecret, ct: e.cipherText };
}

/** The shared secret of a ciphertext. A wrong or altered ciphertext gives a different (implicit-rejection) secret, not an error. */
export async function kemDecapsulate(secret: KemSecret, ct: Uint8Array): Promise<Uint8Array> {
  if (ct.length !== KEM_CT_BYTES) throw new Error("an X-Wing ciphertext is 1120 bytes");
  if (secret.kind === "native") return new Uint8Array(await modern().decapsulateBits(alg, secret.key, buf(ct)));
  return xwing.decapsulate(ct, secret.seed);
}
