import { test } from "node:test";
import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import {
  compressP256,
  compressSpkiP256,
  derToCompactLowS,
  isLowS,
  normalizeLowS,
  P256_HALF_N,
  P256_N,
} from "../src/p256.ts";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const big = (b: Uint8Array) => BigInt("0x" + (hex(b) || "0"));
const to32 = (n: bigint) => Uint8Array.from(Buffer.from(n.toString(16).padStart(64, "0"), "hex"));

function derInt(n: bigint): Uint8Array {
  let h = n.toString(16);
  if (h.length % 2) h = "0" + h;
  let b = Buffer.from(h, "hex");
  if (b[0]! & 0x80) b = Buffer.concat([Buffer.of(0), b]);
  return Uint8Array.from([0x02, b.length, ...b]);
}
function der(r: bigint, s: bigint): Uint8Array {
  const body = [...derInt(r), ...derInt(s)];
  return Uint8Array.from([0x30, body.length, ...body]);
}

test("DER -> compact is low-S and verifies (many signatures)", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  let sawHigh = false;
  for (let i = 0; i < 300; i++) {
    const msg = Buffer.from(`message ${i}`);
    const d = new Uint8Array(sign("sha256", msg, { key: privateKey, dsaEncoding: "der" }));
    const p1363 = new Uint8Array(sign("sha256", msg, { key: privateKey, dsaEncoding: "ieee-p1363" }));
    if (big(p1363.subarray(32)) > P256_HALF_N) sawHigh = true;
    const c = derToCompactLowS(d);
    assert.equal(c.length, 64);
    assert.ok(isLowS(c));
    assert.ok(verify("sha256", msg, { key: publicKey, dsaEncoding: "ieee-p1363" }, c));
  }
  assert.ok(sawHigh, "node produced at least one high-S signature, so normalization was exercised");
});

test("high-S DER is flipped to n - s", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const msg = Buffer.from("flip");
  const c = normalizeLowS(new Uint8Array(sign("sha256", msg, { key: privateKey, dsaEncoding: "ieee-p1363" })));
  const r = big(c.subarray(0, 32));
  const s = big(c.subarray(32));
  const highDer = der(r, P256_N - s);
  const out = derToCompactLowS(highDer);
  assert.equal(hex(out), hex(c));
  // The high-S form is also a valid ECDSA signature (the precompile still rejects it).
  const highCompact = new Uint8Array([...to32(r), ...to32(P256_N - s)]);
  assert.ok(verify("sha256", msg, { key: publicKey, dsaEncoding: "ieee-p1363" }, highCompact));
  assert.ok(!isLowS(highCompact));
});

test("short and zero-padded integers", () => {
  const out = derToCompactLowS(der(1n, 2n));
  assert.equal(big(out.subarray(0, 32)), 1n);
  assert.equal(big(out.subarray(32)), 2n);
  const r = 0x80n << 248n; // needs a 0x00 pad byte in DER
  const out2 = derToCompactLowS(der(r, 5n));
  assert.equal(big(out2.subarray(0, 32)), r);
});

test("malformed DER rejected", () => {
  const good = der(3n, 4n);
  assert.throws(() => derToCompactLowS(good.subarray(1)));
  assert.throws(() => derToCompactLowS(Uint8Array.from([...good, 0])));
  assert.throws(() => derToCompactLowS(der(0n, 4n)));
  assert.throws(() => derToCompactLowS(der(P256_N, 4n)));
  assert.throws(() => derToCompactLowS(Uint8Array.from([0x30, 6, 0x02, 1, 0x80, 0x02, 1, 1]))); // negative r
  assert.throws(() => derToCompactLowS(Uint8Array.from([0x30, 7, 0x02, 2, 0x00, 0x01, 0x02, 1, 1]))); // non-minimal
});

test("public key compression matches the JWK point", () => {
  for (let i = 0; i < 20; i++) {
    const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = publicKey.export({ format: "jwk" });
    const x = Buffer.from(jwk.x!, "base64url");
    const y = Buffer.from(jwk.y!, "base64url");
    const expected = Uint8Array.from([(y[31]! & 1) === 0 ? 2 : 3, ...x]);
    const spki = new Uint8Array(publicKey.export({ format: "der", type: "spki" }));
    assert.equal(hex(compressSpkiP256(spki)), hex(expected));
    assert.equal(hex(compressP256(Uint8Array.from([4, ...x, ...y]))), hex(expected));
    // Sanity: the SPKI rebuilt from (x, y) imports to the same key.
    const back = createPublicKey({ key: Buffer.concat([spki.subarray(0, 26), Buffer.of(4), x, y]), format: "der", type: "spki" });
    assert.equal(back.export({ format: "jwk" }).x, jwk.x);
  }
  assert.throws(() => compressSpkiP256(new Uint8Array(91)));
});
