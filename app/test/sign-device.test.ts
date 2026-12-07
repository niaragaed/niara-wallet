// W5 task B: /sign with a passkey on another device (lib/sign-device.ts). The answer counts only
// if its credential id hashes to an active device of the requested wallet, read on-chain after the
// assertion, and the signature verifies under that device's on-chain public key.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { p256 } from "@noble/curves/nist";
import { toBase64Url } from "../src/lib/bytes.ts";
import { crossDeviceRpIds, deviceOfCredential, signWithAnyDevice, type CredentialAssertion, type WalletDevice } from "../src/lib/sign-device.ts";

const sha = (b: Uint8Array | string) => new Uint8Array(createHash("sha256").update(b).digest());
const ORIGIN = "http://localhost:3000";

/** A P-256 passkey with a credential id, able to answer a WebAuthn get on ORIGIN. */
function passkey(label: string) {
  const secret = sha(`secret:${label}`);
  const credentialId = sha(`cred:${label}`).subarray(0, 16);
  const device: WalletDevice = { pubkey: p256.getPublicKey(secret, true), credentialIdHash: sha(credentialId) };
  const answer = (rpId: string, challenge: Uint8Array): CredentialAssertion => {
    const clientDataJSON = new TextEncoder().encode(JSON.stringify({ type: "webauthn.get", challenge: toBase64Url(challenge), origin: ORIGIN, crossOrigin: false }));
    const authenticatorData = Uint8Array.from([...sha(rpId), 0x05, 0, 0, 0, 1]);
    const digest = sha(Buffer.concat([authenticatorData, sha(clientDataJSON)]));
    const signature = p256.sign(digest, secret, { prehash: false, lowS: true }).toDERRawBytes();
    return { credentialId, authenticatorData, clientDataJSON, signature };
  };
  return { credentialId, device, answer };
}

const CANCEL = new Error("cancelled");
const challenge = sha("order text");
const check = async (a: { authenticatorData: Uint8Array; clientDataJSON: Uint8Array; signature: Uint8Array }, pubkey: Uint8Array, c: string) => {
  const { checkAssertion } = await import("../src/lib/webauthn-check.ts");
  return checkAssertion(a, pubkey, c, [ORIGIN]);
};

test("rpIds: this device's first, then the accepted ones, no repeats", () => {
  assert.deepEqual(crossDeviceRpIds(null, ["wallet.niaraglobal.com", "niaraglobal.com"]), ["wallet.niaraglobal.com", "niaraglobal.com"]);
  assert.deepEqual(crossDeviceRpIds("niaraglobal.com", ["wallet.niaraglobal.com", "niaraglobal.com"]), ["niaraglobal.com", "wallet.niaraglobal.com"]);
  assert.deepEqual(crossDeviceRpIds("localhost", []), ["localhost"]);
});

test("the credential id's SHA-256 must be a device of the wallet", async () => {
  const a = passkey("a");
  const b = passkey("b");
  assert.equal(await deviceOfCredential([a.device], a.credentialId), a.device);
  assert.equal(await deviceOfCredential([a.device], b.credentialId), null);
  assert.equal(await deviceOfCredential([], a.credentialId), null);
});

test("a passkey of the wallet on another device signs; the on-chain key is the one returned", async () => {
  const phone = passkey("phone");
  const laptop = passkey("laptop");
  let reads = 0;
  const out = await signWithAnyDevice({
    rpIds: ["localhost"],
    challenge,
    ask: async (rpId, c) => phone.answer(rpId, c),
    isCancel: (e) => e === CANCEL,
    devices: async () => {
      reads++;
      return [laptop.device, phone.device];
    },
    check,
  });
  assert.equal(out.ok, true);
  assert.ok(out.ok && out.device === phone.device && out.rpId === "localhost");
  assert.equal(reads, 1, "the wallet is read after the assertion");
});

test("a passkey that is not an active device of the wallet is refused", async () => {
  const stranger = passkey("stranger");
  const owner = passkey("owner");
  for (const devices of [[owner.device], [], null]) {
    const out = await signWithAnyDevice({
      rpIds: ["localhost"],
      challenge,
      ask: async (rpId, c) => stranger.answer(rpId, c),
      isCancel: (e) => e === CANCEL,
      devices: async () => devices,
      check,
    });
    assert.deepEqual(out, { ok: false, error: "unknown_device" });
  }
});

test("a known credential id with a signature by another key is refused", async () => {
  const owner = passkey("owner");
  const forger = passkey("forger");
  const out = await signWithAnyDevice({
    rpIds: ["localhost"],
    challenge,
    // The forger presents the owner's credential id with its own signature.
    ask: async (rpId, c) => ({ ...forger.answer(rpId, c), credentialId: owner.credentialId }),
    isCancel: (e) => e === CANCEL,
    devices: async () => [owner.device],
    check,
  });
  assert.deepEqual(out, { ok: false, error: "failed", why: "bad-signature" });
});

test("an answer for another challenge or another rpId is refused", async () => {
  const owner = passkey("owner");
  const other = await signWithAnyDevice({
    rpIds: ["localhost"],
    challenge,
    ask: async (rpId) => owner.answer(rpId, sha("another text")),
    isCancel: (e) => e === CANCEL,
    devices: async () => [owner.device],
    check,
  });
  assert.deepEqual(other, { ok: false, error: "failed", why: "other-request" });
  const site = await signWithAnyDevice({
    rpIds: ["localhost"],
    challenge,
    ask: async (_rpId, c) => owner.answer("evil.example", c),
    isCancel: (e) => e === CANCEL,
    devices: async () => [owner.device],
    check,
  });
  assert.deepEqual(site, { ok: false, error: "failed", why: "other-site" });
});

test("a dismissed prompt tries the next rpId; the last dismissal is thrown", async () => {
  const owner = passkey("owner");
  const asked: string[] = [];
  const out = await signWithAnyDevice({
    rpIds: ["wallet.niaraglobal.com", "localhost"],
    challenge,
    ask: async (rpId, c) => {
      asked.push(rpId);
      if (rpId !== "localhost") throw CANCEL;
      return owner.answer(rpId, c);
    },
    isCancel: (e) => e === CANCEL,
    devices: async () => [owner.device],
    check,
  });
  assert.ok(out.ok);
  assert.deepEqual(asked, ["wallet.niaraglobal.com", "localhost"]);
  await assert.rejects(
    signWithAnyDevice({ rpIds: ["a", "b"], challenge, ask: async () => Promise.reject(CANCEL), isCancel: (e) => e === CANCEL, devices: async () => [], check }),
    (e) => e === CANCEL,
  );
  await assert.rejects(signWithAnyDevice({ rpIds: [], challenge, ask: async () => owner.answer("x", challenge), isCancel: () => false, devices: async () => [], check }));
});
