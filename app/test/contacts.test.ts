// Week 1, item 4: contacts signed by the owner, verified in the browser, and blocked on an alias hijack.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { Keypair, type Connection, type PublicKey } from "@solana/web3.js";
import { DISC } from "../src/lib/accounts.ts";
import { concat, hex, toBase64Url } from "../src/lib/bytes.ts";
import { ChargeError, chargeChallenge } from "../src/lib/charges.ts";
import { DEVNET_CHAIN_TAG, PROGRAM_ID, base64url } from "../src/lib/niara.ts";
import { contactCheck, contactMessage, findContact, newContactId, parseContactTarget, validateContactFields, verifiedContacts, type Contact, type ContactFields } from "../src/lib/contacts.ts";
import { contactsFor, nonceFor } from "../src/lib/server/charges-api.ts";
import { saveContact as seedPlaintext } from "../src/lib/server/charge-store.ts";

delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.KV_REST_API_URL;

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const jwk = publicKey.export({ format: "jwk" });
const passkey = new Uint8Array([Buffer.from(jwk.y!, "base64url")[31]! & 1 ? 3 : 2, ...Buffer.from(jwk.x!, "base64url")]);
const wallet = Keypair.generate().publicKey;
const NOW = 1_800_000_000;
const u32 = (n: number) => Uint8Array.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24]);
const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigInt64(0, n, true);
  return b;
};
const walletData = concat(DISC.wallet, new Uint8Array(32), u32(1), passkey, new Uint8Array(32), u64(0n), Uint8Array.of(255), Uint8Array.of(1), u64(0n), new Uint8Array(64), u32(0)); // threshold, SOL allowance, its 24-hour window (W7j), no mint allowances
const chain = {
  async getAccountInfo(key: PublicKey) {
    return key.equals(wallet) ? { owner: PROGRAM_ID, data: Buffer.from(walletData), lamports: 1, executable: false } : null;
  },
} as unknown as Connection;

async function passkeyProof(message: Uint8Array) {
  const clientDataJSON = Buffer.from(`{"type":"webauthn.get","challenge":"${base64url(await chargeChallenge(message))}","origin":"http://localhost:3000","crossOrigin":false}`);
  const authenticatorData = Buffer.concat([createHash("sha256").update("localhost").digest(), Buffer.from([0x05]), Buffer.alloc(4)]);
  const sig = sign("sha256", Buffer.concat([authenticatorData, createHash("sha256").update(clientDataJSON).digest()]), { key: privateKey, dsaEncoding: "der" });
  return { kind: "passkey" as const, passkey: hex(passkey), authenticatorData: toBase64Url(authenticatorData), clientDataJSON: toBase64Url(clientDataJSON), signature: toBase64Url(sig) };
}
const nonce = async () => (await nonceFor({ wallet: wallet.toBase58() })).body.nonce as string;
const maria = Keypair.generate().publicKey.toBase58();
const fields = (over: Partial<ContactFields> = {}): ContactFields => ({ id: newContactId(), name: "Maria", kind: "alias", target: "maria.silva", address: maria, ...over });

/** A pre-W7 plaintext record as the old store held it (W7 reads them only to migrate them). */
async function save(f: ContactFields) {
  const n = await nonce();
  const message = contactMessage({ chainTag: DEVNET_CHAIN_TAG, wallet, op: "save", id: f.id, fields: f, at: NOW, nonce: n });
  await seedPlaintext({ ...f, wallet: wallet.toBase58(), at: NOW, nonce: n, message: toBase64Url(message), proof: await passkeyProof(message) }, 200);
  return { status: 200, body: {} };
}

test("contact fields: a name of 1 to 32 characters, an address contact targets its own address, a payment key is normalized", () => {
  assert.equal(validateContactFields(fields({ name: "  Maria  " })).name, "Maria");
  for (const bad of [{ name: "" }, { name: "x".repeat(33) }, { name: "a\nb" }, { target: "Maria.Silva" }, { target: "ab" }, { kind: "address" as const }, { address: "nope" }, { id: "short" }]) {
    assert.throws(() => validateContactFields(fields(bad as Partial<ContactFields>)), ChargeError, JSON.stringify(bad));
  }
  assert.equal(validateContactFields(fields({ kind: "address", target: maria })).kind, "address");
  assert.deepEqual(parseContactTarget("@Maria.Silva"), { kind: "alias", handle: "maria.silva" });
  assert.equal(parseContactTarget(maria).kind, "address");
  assert.throws(() => parseContactTarget("a b"), ChargeError);
});

test("the signed message binds the name, the target, the saved address, the operation and the time", async () => {
  const f = fields();
  const n = await nonce();
  const base = { chainTag: DEVNET_CHAIN_TAG, wallet, op: "save" as const, id: f.id, fields: f, at: NOW, nonce: n };
  const m = contactMessage(base);
  for (const other of [
    { ...base, fields: { ...f, name: "Mario" } },
    { ...base, fields: { ...f, target: "maria.silva2" } },
    { ...base, fields: { ...f, address: Keypair.generate().publicKey.toBase58() } },
    { ...base, at: NOW + 1 },
    { ...base, op: "delete" as const, fields: undefined },
  ]) {
    assert.notDeepEqual(contactMessage(other), m);
  }
});

test("pre-W7 plaintext records: readers (the migration) keep only those whose owner signature verifies", async () => {
  const f = fields();
  const r = await save(f);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const stored = ((await contactsFor(wallet.toBase58())).body.contacts as Contact[]).find((c) => c.id === f.id)!;
  assert.equal((await verifiedContacts(chain, wallet.toBase58(), [stored])).length, 1);
  // Written into the store without the owner: another address, or the same contact on another wallet.
  const forged = [{ ...stored, address: Keypair.generate().publicKey.toBase58() }, { ...stored, name: "Bank" }, { ...stored, wallet: Keypair.generate().publicKey.toBase58() }];
  assert.equal((await verifiedContacts(chain, wallet.toBase58(), forged)).length, 0);
});

test("alias hijack: a payment key that now resolves elsewhere, or nowhere, blocks payment", () => {
  const saved = { kind: "alias" as const, address: maria };
  assert.equal(contactCheck(saved, { toBase58: () => maria } as PublicKey), "ok");
  assert.equal(contactCheck(saved, Keypair.generate().publicKey), "alias-changed");
  assert.equal(contactCheck(saved, null), "alias-gone");
  assert.equal(contactCheck({ kind: "address", address: maria }, null), "ok", "an address contact does not depend on any payment key");
});

test("W6b: a new contact's name is never a document number; findContact matches by address or payment key", () => {
  const addr = Keypair.generate().publicKey.toBase58();
  const base = { id: newContactId(), kind: "address", target: addr, address: addr };
  for (const bad of ["123.456.789-09", "12345678909", "João 12345678901", "12.345.678/0001-95"]) assert.throws(() => validateContactFields({ ...base, name: bad }), ChargeError, bad);
  for (const ok of ["Maria", "Padaria do Zé", "Loja 24h", "Apto 1204"]) assert.equal(validateContactFields({ ...base, name: ok }).name, ok);
  const list = [validateContactFields({ ...base, name: "Maria", kind: "alias", target: "maria.silva" })];
  assert.ok(findContact(list, { handle: "@MARIA.SILVA" }));
  assert.ok(findContact(list, { address: addr }));
  assert.equal(findContact(list, { handle: "ana" }), undefined);
});

test("W7: Pay's list puts favourites first, then alphabetical in the user's language, ignoring case and accents", async () => {
  const { sortContacts } = await import("../src/lib/contacts.ts");
  const c = (name: string, fav = false, id = name) => ({ id, name, fav });
  const list = [c("bruno"), c("Zé", true), c("Álvaro"), c("alvaro", false, "b"), c("Loja 10"), c("Loja 2"), c("Érica"), c("Ana", true), c("ana", false, "z")];
  assert.deepEqual(
    sortContacts(list, "pt").map((x) => x.name),
    ["Ana", "Zé", "alvaro", "Álvaro", "ana", "bruno", "Érica", "Loja 2", "Loja 10"], // equal names: by id
  );
  assert.deepEqual(sortContacts([c("Émile"), c("Eve"), c("eagle")], "en").map((x) => x.name), ["eagle", "Émile", "Eve"]);
});
