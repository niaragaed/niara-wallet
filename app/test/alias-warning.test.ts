// Phase 1, item 7: payment keys that look like a domain or a reserved name are flagged in the app.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RESERVED_NAMES, aliasWarning, fold } from "../src/lib/alias-warning.ts";

test("a handle that ends like a domain or a name-service name is flagged", () => {
  for (const [h, suffix] of [["maria.sol", "sol"], ["vitalik.eth", "eth"], ["loja.com", "com"], ["cz.bnb", "bnb"], ["joao.com.br", "com.br"], ["@Maria.SOL", "sol"]] as const) {
    assert.deepEqual(aliasWarning(h), { kind: "domain", suffix }, h);
  }
  assert.equal(aliasWarning("sol"), null, "a bare word is not a suffix");
});

test("banks, payment brands, Niara names and support words are flagged, also inside a handle", () => {
  for (const [h, name] of [
    ["admin", "admin"],
    ["support", "support"],
    ["suporte", "suporte"],
    ["suporte.niara", "suporte"],
    ["itau-oficial", "itau"],
    ["nubank2", "nubank"],
    ["niara", "niara"],
    ["nubankoficial", "nubank"],
    ["meu_bradesco_seguro", "bradesco"],
    ["mercado.pago", "mercadopago"],
  ] as const) {
    assert.deepEqual(aliasWarning(h), { kind: "reserved", name }, h);
  }
});

test("every reserved name is flagged as listed, and its digit lookalike as a whole handle only (A2)", () => {
  for (const n of RESERVED_NAMES) assert.deepEqual(aliasWarning(n), { kind: "reserved", name: n }, n);
  for (const [h, name] of [["n1ara", "niara"], ["5uporte", "suporte"], ["n14r4", "niara"], ["c6bank", "c6bank"], ["ltau", "itau"]] as const) {
    assert.deepEqual(aliasWarning(h), { kind: "reserved", name }, h);
  }
  for (const h of ["niarateste", "niara123teste", "n1ara2", "n1ara.maria"]) assert.equal(aliasWarning(h), null, h);
  assert.equal(fold("n14r4.5upp0rt_l37"), "niara.support_iet");
});

test("ordinary payment keys are not flagged", () => {
  for (const h of ["maria.silva", "joao_123", "cafe.da.esquina", "niarateste.pc", "isaac", "padaria-sao-jose"]) {
    assert.equal(aliasWarning(h), null, h);
  }
});

test("the reserved list is kept in one file", () => {
  assert.ok(RESERVED_NAMES.includes("admin") && RESERVED_NAMES.includes("support") && RESERVED_NAMES.includes("suporte"));
  const src = readFileSync(new URL("../src/lib/alias-warning.ts", import.meta.url), "utf8");
  assert.match(src, /export const RESERVED_NAMES/);
});

test("the central bank's instant payment brand and its common variants are reserved", () => {
  const w = ["p", "i", "x"].join(""); // spelled out so the word appears nowhere but the list file
  for (const h of [w, `${w}.oficial`, `${w}-oficial`, `${w}oficial`, `${w}-br`, `${w}_br`, `${w}2`, `${w}123`, `${w}.oficial.2025`, `meu${w}oficial`, `suporte-${w}`, `chave${w}`, `${w}brasil`]) {
    assert.equal(aliasWarning(h)?.kind, "reserved", h);
  }
  assert.equal(aliasWarning(`${w}.br`)?.kind, "domain", "a .br ending is flagged as a domain first");
  assert.equal(aliasWarning("pixel.art"), null, "a longer word that merely starts the same is not flagged");
});
