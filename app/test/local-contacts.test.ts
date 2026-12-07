// W6 task 2: contacts kept on this device (nickname + payment key or address), saved from Pay.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { ChargeError } from "../src/lib/charges.ts";
import { LOCAL_CONTACTS_KEY, addLocalContact, findContact, loadLocalContacts, removeLocalContact, validateNickname, type KeyValueStore } from "../src/lib/local-contacts.ts";

function memoryStore(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}
const wallet = Keypair.generate().publicKey.toBase58();
const maria = Keypair.generate().publicKey;

test("saving a payment key keeps the nickname, the key and the address it resolved to, per wallet", () => {
  const store = memoryStore();
  const c = addLocalContact(store, wallet, { kind: "alias", handle: "maria.silva", address: maria, nickname: "  Maria  " }, 1_800_000_000)!;
  assert.deepEqual({ name: c.name, kind: c.kind, target: c.target, address: c.address, savedAt: c.savedAt }, { name: "Maria", kind: "alias", target: "maria.silva", address: maria.toBase58(), savedAt: 1_800_000_000 });
  assert.deepEqual(loadLocalContacts(store, wallet).map((x) => x.id), [c.id]);
  assert.deepEqual(loadLocalContacts(store, Keypair.generate().publicKey.toBase58()), [], "another wallet has its own list");
  // Only these fields are written: nothing personal beyond nickname, key and address.
  assert.deepEqual(Object.keys(JSON.parse(store.data.get(`${LOCAL_CONTACTS_KEY}:${wallet}`)!)[0]).sort(), ["address", "id", "kind", "name", "savedAt", "target"]);
});

test("with no nickname the payment key is the name; an address contact needs a nickname", () => {
  const store = memoryStore();
  assert.equal(addLocalContact(store, wallet, { kind: "alias", handle: "joao.p", address: maria }, 1)!.name, "joao.p");
  assert.throws(() => addLocalContact(store, wallet, { kind: "address", address: Keypair.generate().publicKey, nickname: "" }, 1), ChargeError);
  const other = Keypair.generate().publicKey;
  const c = addLocalContact(store, wallet, { kind: "address", address: other, nickname: "Padaria" }, 1)!;
  assert.deepEqual({ kind: c.kind, target: c.target }, { kind: "address", target: other.toBase58() });
});

test("a recipient that is already a contact is not saved twice (by address or by payment key)", () => {
  const store = memoryStore();
  const first = addLocalContact(store, wallet, { kind: "alias", handle: "maria.silva", address: maria, nickname: "Maria" }, 1)!;
  const again = addLocalContact(store, wallet, { kind: "alias", handle: "Maria.Silva", address: maria, nickname: "Outra" }, 2)!;
  assert.equal(again.id, first.id);
  assert.equal(loadLocalContacts(store, wallet).length, 1);
  assert.ok(findContact(loadLocalContacts(store, wallet), { handle: "@MARIA.SILVA" }));
  assert.ok(findContact(loadLocalContacts(store, wallet), { address: maria.toBase58() }));
  assert.equal(findContact(loadLocalContacts(store, wallet), { handle: "ana" }), undefined);
});

test("a nickname that looks like a CPF, CNPJ or other document number is refused; ordinary names pass", () => {
  for (const bad of ["123.456.789-09", "12345678909", "João 12345678901", "12.345.678/0001-95"]) assert.throws(() => validateNickname(bad), ChargeError, bad);
  for (const ok of ["Maria", "Padaria do Zé", "Loja 24h", "Apto 1204"]) assert.equal(validateNickname(ok), ok);
});

test("a damaged or foreign entry is dropped, the rest is kept; removing deletes one", () => {
  const store = memoryStore();
  const c = addLocalContact(store, wallet, { kind: "alias", handle: "maria.silva", address: maria, nickname: "Maria" }, 1)!;
  const key = `${LOCAL_CONTACTS_KEY}:${wallet}`;
  store.data.set(key, JSON.stringify([...JSON.parse(store.data.get(key)!), { id: "x", name: "", kind: "alias" }, 42, { cpf: "123" }]));
  assert.deepEqual(loadLocalContacts(store, wallet).map((x) => x.id), [c.id]);
  store.data.set(key, "not json");
  assert.deepEqual(loadLocalContacts(store, wallet), []);
  store.data.set(key, JSON.stringify([{ ...c }]));
  removeLocalContact(store, wallet, c.id);
  assert.deepEqual(loadLocalContacts(store, wallet), []);
});

test("a full or blocked store saves nothing and does not throw", () => {
  const store: KeyValueStore = { getItem: () => null, setItem: () => { throw new Error("quota"); } };
  assert.equal(addLocalContact(store, wallet, { kind: "alias", handle: "maria.silva", address: maria }, 1), null);
});
