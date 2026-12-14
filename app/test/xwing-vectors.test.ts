// W7d task C: the official X-Wing test vectors of draft-connolly-cfrg-xwing-kem-11, Appendix C
// (test/fixtures/xwing-draft-11-vectors.json, parsed from the IETF text; identical to draft-10's),
// against the pinned @noble/post-quantum 0.7.1 and through the app's own KEM module
// (src/lib/contacts-kem.ts) on its JS path and on its native path. The native path is the WebCrypto
// shim of the test world, and (W7g) also Node.js's own MLKEM768-X25519 where the runtime has one
// (Node 26 does, Node 22 does not); browser engines are checked against the same vectors in
// e2e/browser-compat.spec.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ml_kem768_x25519 as xwing } from "@noble/post-quantum/hybrid.js";
import { KEM_CT_BYTES, KEM_PUB_BYTES, KEM_SEED_BYTES, kemBackend, kemDecapsulate, kemFromSeed } from "../src/lib/contacts-kem.ts";
import { installNativeKem, realNativeKem, runtimeHasNativeKem } from "./helpers/contacts-world.ts";

type Vector = Record<"seed" | "sk" | "pk" | "eseed" | "ct" | "ss", string>;
const fixture = JSON.parse(readFileSync(new URL("./fixtures/xwing-draft-11-vectors.json", import.meta.url), "utf8")) as { source: string; vectors: Vector[] };
const h = (s: string) => Uint8Array.from(Buffer.from(s, "hex"));
const hx = (b: Uint8Array) => Buffer.from(b).toString("hex");

test("the fixture is draft-11's Appendix C: three vectors of the draft's sizes", () => {
  assert.match(fixture.source, /draft-connolly-cfrg-xwing-kem-11/);
  assert.equal(fixture.vectors.length, 3);
  for (const v of fixture.vectors) {
    assert.equal(h(v.seed).length, KEM_SEED_BYTES);
    assert.equal(v.sk, v.seed, "the X-Wing private key is the 32-byte seed");
    assert.equal(h(v.pk).length, KEM_PUB_BYTES);
    assert.equal(h(v.eseed).length, 64);
    assert.equal(h(v.ct).length, KEM_CT_BYTES);
    assert.equal(h(v.ss).length, 32);
  }
});

for (const [i, v] of fixture.vectors.entries()) {
  test(`draft-11 vector ${i + 1}: @noble/post-quantum 0.7.1 keygen from seed, encapsulation with the fixed eseed, decapsulation`, () => {
    const kp = xwing.keygen(h(v.seed));
    assert.equal(hx(kp.publicKey), v.pk, "GenerateKeyPairDerand(seed).pk");
    assert.equal(hx(kp.secretKey), v.sk, "the private key is the seed");
    const e = xwing.encapsulate(h(v.pk), h(v.eseed));
    assert.equal(hx(e.cipherText), v.ct, "EncapsulateDerand(pk, eseed).ct");
    assert.equal(hx(e.sharedSecret), v.ss, "EncapsulateDerand(pk, eseed).ss");
    assert.equal(hx(xwing.decapsulate(h(v.ct), h(v.sk))), v.ss, "Decapsulate(ct, sk)");
  });

  test(`draft-11 vector ${i + 1}: the app's KEM module (JS path, then native path) derives the vector's public key and decapsulates to its shared secret`, async () => {
    assert.equal(await kemBackend(), "js");
    const js = await kemFromSeed(h(v.seed));
    assert.equal(js.secret.kind, "js");
    assert.equal(hx(js.pub), v.pk);
    assert.equal(hx(await kemDecapsulate(js.secret, h(v.ct))), v.ss);
    const shim = installNativeKem();
    try {
      assert.equal(await kemBackend(), "native");
      const nat = await kemFromSeed(h(v.seed));
      assert.equal(nat.secret.kind, "native");
      assert.equal(hx(nat.pub), v.pk);
      assert.equal(hx(await kemDecapsulate(nat.secret, h(v.ct))), v.ss);
    } finally {
      shim.uninstall();
    }
  });

  test(`draft-11 vector ${i + 1}: this Node.js's own MLKEM768-X25519 (WebCrypto, no shim) derives the vector's public key and decapsulates to its shared secret`, { skip: runtimeHasNativeKem() ? false : `Node ${process.versions.node} has no native MLKEM768-X25519` }, async () => {
    const real = realNativeKem();
    try {
      assert.equal(await kemBackend(), "native", "the runtime's implementation passes contacts-kem.ts's known-answer check");
      const nat = await kemFromSeed(h(v.seed));
      assert.equal(nat.secret.kind, "native");
      assert.ok(nat.secret.kind === "native" && nat.secret.key.extractable === false);
      assert.equal(hx(nat.pub), v.pk);
      assert.equal(hx(await kemDecapsulate(nat.secret, h(v.ct))), v.ss);
    } finally {
      real.restore();
    }
    assert.equal(await kemBackend(), "js", "back to the test world's JS path");
  });
}
