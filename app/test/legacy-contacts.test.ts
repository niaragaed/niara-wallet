// W6b: the W6 device-local contacts are read only to be synced once (explicitly) and then deleted.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { newContactId, type ContactFields } from "../src/lib/contacts.ts";
import { clearLegacyContacts, loadLegacyContacts, toSync, type KeyValueStore } from "../src/lib/legacy-contacts.ts";

function memoryStore(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, removeItem: (k) => void data.delete(k) };
}
const wallet = Keypair.generate().publicKey.toBase58();
const maria = Keypair.generate().publicKey.toBase58();
const entry = (over: Partial<ContactFields> = {}): ContactFields => ({ id: newContactId(), name: "Maria", kind: "alias", target: "maria.silva", address: maria, ...over });

test("W6 entries are read per wallet; a damaged or foreign entry is dropped; the extra savedAt field is ignored", () => {
  const store = memoryStore();
  const good = entry();
  store.data.set(`niara:contacts:v1:${wallet}`, JSON.stringify([{ ...good, savedAt: 1 }, { id: "x", name: "", kind: "alias" }, 42, { cpf: "123" }]));
  assert.deepEqual(loadLegacyContacts(store, wallet), [good]);
  assert.deepEqual(loadLegacyContacts(store, Keypair.generate().publicKey.toBase58()), [], "another wallet has its own list");
  store.data.set(`niara:contacts:v1:${wallet}`, "not json");
  assert.deepEqual(loadLegacyContacts(store, wallet), []);
});

test("reading never deletes; clearing deletes only this wallet's key", () => {
  const store = memoryStore();
  const other = Keypair.generate().publicKey.toBase58();
  store.data.set(`niara:contacts:v1:${wallet}`, JSON.stringify([entry()]));
  store.data.set(`niara:contacts:v1:${other}`, JSON.stringify([entry()]));
  loadLegacyContacts(store, wallet);
  assert.equal(loadLegacyContacts(store, wallet).length, 1, "nothing is migrated or removed silently");
  clearLegacyContacts(store, wallet);
  assert.equal(store.data.has(`niara:contacts:v1:${wallet}`), false);
  assert.equal(store.data.has(`niara:contacts:v1:${other}`), true);
});

test("entries already synced (same address, or same payment key) are not sent again", () => {
  const fresh = entry({ name: "Joao", target: "joao.p", address: Keypair.generate().publicKey.toBase58() });
  const dupByAddress = entry({ target: "maria.nova" });
  const dupByKey = entry({ address: Keypair.generate().publicKey.toBase58() });
  const synced = [entry()];
  assert.deepEqual(toSync([fresh, dupByAddress, dupByKey], synced), [fresh]);
});
