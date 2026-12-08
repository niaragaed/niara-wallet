// W7c task C: "Export contacts" builds the decrypted list as JSON on the device (contacts-export.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildContactsExport, exportFileName } from "../src/lib/contacts-export.ts";
import { entry } from "./helpers/contacts-world.ts";

test("export: the decrypted list as JSON, built on the device (names, payment keys, favourites); nothing else", () => {
  const list = [entry("Maria", { fav: true, at: 1_800_000_100 }), entry("Loja", { kind: "alias", target: "loja", at: 0 })];
  const now = new Date("2026-12-08T10:00:00Z");
  const doc = buildContactsExport(list, "Wallet111", "solana:devnet", now);
  assert.equal(doc.format, "niara-wallet-contacts");
  assert.equal(doc.network, "solana:devnet");
  assert.equal(doc.exportedAt, "2026-12-08T10:00:00.000Z");
  assert.deepEqual(doc.contacts.map((c) => [c.name, c.kind, c.target, c.favourite]), [["Maria", "address", list[0]!.target, true], ["Loja", "alias", "loja", false]]);
  assert.equal(doc.contacts[0]!.updatedAt, new Date(1_800_000_100_000).toISOString());
  assert.equal(doc.contacts[1]!.updatedAt, null);
  assert.ok(!("id" in doc.contacts[0]!), "no internal ids");
  assert.equal(exportFileName(now), "niara-contacts-2026-12-08.json");
});
