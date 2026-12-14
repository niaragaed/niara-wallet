// W6 task 4: the counterparty's display name is the contact's nickname, else the payment key, else the short address.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import { EMPTY_BOOK, displayName, formatWhen, shortAddress, type NameBook } from "../src/lib/display-name.ts";

const maria = Keypair.generate().publicKey.toBase58();
const joao = Keypair.generate().publicKey.toBase58();
const ana = Keypair.generate().publicKey.toBase58();

const book: NameBook = {
  contacts: [
    { kind: "alias", name: "Maria da Padaria", target: "maria.silva", address: maria },
    { kind: "address", name: "João", target: joao, address: joao },
  ],
  paymentKeys: new Map([[maria, "maria.silva"], [joao, "joao.p"], [ana, "ana.k"]]),
};

test("fallback order: nickname, then payment key, then short address", () => {
  assert.deepEqual(displayName(maria, book), { text: "Maria da Padaria", source: "nickname" });
  assert.deepEqual(displayName(joao, book), { text: "João", source: "nickname" }, "a contact beats the payment key the address also has");
  assert.deepEqual(displayName(ana, book), { text: "@ana.k", source: "paymentKey" });
  const stranger = Keypair.generate().publicKey.toBase58();
  assert.deepEqual(displayName(stranger, book), { text: shortAddress(stranger), source: "address" });
  assert.deepEqual(displayName(stranger, EMPTY_BOOK), { text: `${stranger.slice(0, 4)}…${stranger.slice(-4)}`, source: "address" });
});

test("a payment-key contact is also found through the key its address has now", () => {
  const moved = Keypair.generate().publicKey.toBase58();
  const b: NameBook = { contacts: [{ kind: "alias", name: "Padaria", target: "padaria", address: maria }], paymentKeys: new Map([[moved, "padaria"]]) };
  assert.deepEqual(displayName(moved, b), { text: "Padaria", source: "nickname" });
});

test("an unknown counterparty has no name (the caller words it)", () => {
  assert.deepEqual(displayName(null, book), { text: "", source: "unknown" });
  assert.deepEqual(displayName(undefined, book), { text: "", source: "unknown" });
});

test("date and time follow the app's language (not the browser's), whole, empty when there is no time", () => {
  const t = Date.UTC(2026, 11, 7, 17, 5) / 1000;
  assert.equal(formatWhen(t, "en", "UTC"), "Dec 7, 2026, 5:05 PM");
  assert.equal(formatWhen(t, "pt", "UTC").replace(/\u202f/g, " "), "7 de dez. de 2026, 17:05");
  assert.equal(formatWhen(t, "pt", "America/Sao_Paulo"), "7 de dez. de 2026, 14:05");
  assert.equal(formatWhen(BigInt(t), "en", "UTC"), formatWhen(t, "en", "UTC"), "a bigint (an on-chain i64) works too");
  assert.equal(formatWhen(null, "en"), "");
  for (const lang of ["en", "pt"] as const) assert.doesNotMatch(formatWhen(t, lang, "UTC"), /…|\.\.\./, "never cut with an ellipsis");
});

test("no component formats a date with the browser's locale or its own locale string", () => {
  for (const f of readdirSync(new URL("../src/components/", import.meta.url)).filter((x) => x.endsWith(".tsx"))) {
    const src = readFileSync(new URL(`../src/components/${f}`, import.meta.url), "utf8");
    assert.doesNotMatch(src, /toLocale(Date|Time)?String|new Intl\.DateTimeFormat/, f);
  }
});
