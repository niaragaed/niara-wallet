// P-256 helpers for WebAuthn: DER signature -> 64-byte compact (r || s) with
// low-S normalization, and public key compression.
//
// WebAuthn authenticators return ECDSA signatures DER-encoded, and some of
// them (and some browsers) return a "high" S value. The Solana secp256r1
// precompile only accepts S <= n/2, so S is replaced by n - S when needed;
// (r, n - s) is an equally valid signature of the same message.

/** Order n of the P-256 group. */
export const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
export const P256_HALF_N = P256_N >> 1n;

function bytesToBigInt(b: Uint8Array): bigint {
  let n = 0n;
  for (const x of b) n = (n << 8n) | BigInt(x);
  return n;
}

function bigIntTo32(n: bigint): Uint8Array {
  if (n < 0n || n >= 1n << 256n) throw new Error("scalar out of range");
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  return out;
}

function readDerLength(der: Uint8Array, at: number): [number, number] {
  const first = der[at];
  if (first === undefined) throw new Error("DER: truncated length");
  if (first < 0x80) return [first, at + 1];
  const count = first & 0x7f;
  if (count !== 1) throw new Error("DER: unsupported length form");
  const len = der[at + 1];
  if (len === undefined || len < 0x80) throw new Error("DER: non-minimal length");
  return [len, at + 2];
}

function readDerInteger(der: Uint8Array, at: number): [bigint, number] {
  if (der[at] !== 0x02) throw new Error("DER: expected INTEGER");
  const [len, start] = readDerLength(der, at + 1);
  const end = start + len;
  if (len === 0 || end > der.length) throw new Error("DER: bad INTEGER length");
  const bytes = der.subarray(start, end);
  if (bytes[0]! & 0x80) throw new Error("DER: negative INTEGER");
  if (len > 1 && bytes[0] === 0 && !(bytes[1]! & 0x80)) throw new Error("DER: non-minimal INTEGER");
  return [bytesToBigInt(bytes), end];
}

/** Replaces S by n - S when S > n/2. Input and output: r || s (64 bytes). */
export function normalizeLowS(compact: Uint8Array): Uint8Array {
  if (compact.length !== 64) throw new Error("compact signature must be 64 bytes");
  const s = bytesToBigInt(compact.subarray(32));
  if (s <= P256_HALF_N) return Uint8Array.from(compact);
  const out = new Uint8Array(64);
  out.set(compact.subarray(0, 32), 0);
  out.set(bigIntTo32(P256_N - s), 32);
  return out;
}

export function isLowS(compact: Uint8Array): boolean {
  return bytesToBigInt(compact.subarray(32, 64)) <= P256_HALF_N;
}

/**
 * DER ECDSA-Sig-Value (SEQUENCE { r INTEGER, s INTEGER }) -> r || s, each
 * 32 bytes big-endian, with low-S normalization.
 */
export function derToCompactLowS(der: Uint8Array): Uint8Array {
  if (der[0] !== 0x30) throw new Error("DER: expected SEQUENCE");
  const [seqLen, body] = readDerLength(der, 1);
  if (body + seqLen !== der.length) throw new Error("DER: trailing or missing bytes");
  const [r, afterR] = readDerInteger(der, body);
  const [s, afterS] = readDerInteger(der, afterR);
  if (afterS !== der.length) throw new Error("DER: trailing bytes");
  if (r <= 0n || r >= P256_N || s <= 0n || s >= P256_N) throw new Error("signature scalar out of range");
  const out = new Uint8Array(64);
  out.set(bigIntTo32(r), 0);
  out.set(bigIntTo32(s > P256_HALF_N ? P256_N - s : s), 32);
  return out;
}

/** 65-byte uncompressed SEC1 point (0x04 || X || Y) -> 33-byte compressed. */
export function compressP256(uncompressed: Uint8Array): Uint8Array {
  if (uncompressed.length !== 65 || uncompressed[0] !== 0x04) {
    throw new Error("expected 65-byte uncompressed P-256 point");
  }
  const out = new Uint8Array(33);
  out[0] = (uncompressed[64]! & 1) === 0 ? 0x02 : 0x03;
  out.set(uncompressed.subarray(1, 33), 1);
  return out;
}

/**
 * SubjectPublicKeyInfo DER of a P-256 key (what
 * `AuthenticatorAttestationResponse.getPublicKey()` returns) -> compressed.
 * The uncompressed point is the last 65 bytes of the SPKI.
 */
export function compressSpkiP256(spki: Uint8Array): Uint8Array {
  if (spki.length !== 91 || !P256_SPKI_PREFIX.every((b, i) => spki[i] === b)) {
    throw new Error("not a P-256 SubjectPublicKeyInfo");
  }
  return compressP256(spki.subarray(26));
}

/** DER header of a P-256 SubjectPublicKeyInfo (id-ecPublicKey, prime256v1). */
const P256_SPKI_PREFIX = Uint8Array.from([
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a,
  0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
]);
