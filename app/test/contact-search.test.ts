// W6 task 3: the Pay contact search filters while typing, ignoring case and accents.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { completePaymentKey, filterContacts, foldText, keyToResolve } from "../src/lib/contact-search.ts";
import type { ContactFields } from "../src/lib/contacts.ts";

const addr = (): string => Keypair.generate().publicKey.toBase58();
let n = 0;
const alias = (name: string, target: string): ContactFields => ({ id: `id${n++}`.padEnd(22, "x"), name, kind: "alias", target, address: addr() });
const direct = (name: string, address = addr()): ContactFields => ({ id: `id${n++}`.padEnd(22, "x"), name, kind: "address", target: address, address });

const jose = alias("José Álvares", "jose.alvares");
const maria = alias("Maria da Padaria", "maria.padaria");
const ana = alias("Ana", "ana.k");
const loja = direct("Loja do Zé", "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU");
const all = [maria, loja, jose, ana];

test("foldText: case and accents do not matter", () => {
  assert.equal(foldText("  JOSÉ Álvares "), "jose alvares");
  assert.equal(foldText("Zoë"), "zoe");
  assert.equal(foldText("ﬁm"), "fim");
});

test("the list filters on the nickname, ignoring case and accents", () => {
  assert.deepEqual(filterContacts(all, "jose"), [jose]);
  assert.deepEqual(filterContacts(all, "JOSÉ"), [jose]);
  assert.deepEqual(filterContacts(all, "alvar"), [jose], "a word inside the nickname");
  assert.deepEqual(filterContacts(all, "ze"), [loja], "Zé typed without the accent");
});

test("the list filters on the payment key, with or without the @", () => {
  assert.deepEqual(filterContacts(all, "@maria.pad"), [maria]);
  assert.deepEqual(filterContacts(all, "MARIA.PADARIA"), [maria]);
  assert.deepEqual(filterContacts(all, "ana.k"), [ana]);
});

test("the list filters on the beginning of the address only", () => {
  assert.deepEqual(filterContacts(all, "7xKXtg"), [loja]);
  assert.deepEqual(filterContacts(all, "7xkxtg"), [loja], "case-insensitive");
  assert.deepEqual(filterContacts(all, "CW87d9"), [], "a piece from the middle of an address matches nothing");
});

test("an empty query lists everyone by nickname; no match is an empty list; the limit holds", () => {
  assert.deepEqual(filterContacts(all, "").map((c) => c.name), ["Ana", "José Álvares", "Loja do Zé", "Maria da Padaria"]);
  assert.deepEqual(filterContacts(all, "   "), filterContacts(all, ""));
  assert.deepEqual(filterContacts(all, "zzzz"), []);
  assert.equal(filterContacts(all, "", 2).length, 2);
});

test("the best matches come first: a nickname that starts with the text before one that only contains it", () => {
  const a = alias("Marina", "m.one");
  const b = alias("Amaral", "c.two");
  const c = alias("Zeca", "mar.three");
  assert.deepEqual(filterContacts([b, c, a], "mar").map((x) => x.name), ["Marina", "Zeca", "Amaral"]);
});

test("completePaymentKey and keyToResolve: a full key that is not a contact is resolved on-chain", () => {
  assert.equal(completePaymentKey(" @Maria.Silva "), "maria.silva");
  assert.equal(completePaymentKey("ab"), null, "too short");
  assert.equal(completePaymentKey("has space"), null);
  assert.equal(completePaymentKey(""), null);
  assert.equal(keyToResolve(all, "@novo.contato"), "novo.contato");
  assert.equal(keyToResolve(all, "MARIA.PADARIA"), null, "already a contact: nothing to resolve");
  assert.equal(keyToResolve(all, "ma"), null);
});
