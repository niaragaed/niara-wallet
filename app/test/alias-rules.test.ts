// The program refuses exactly the payment keys the app warns about (spec §6, A1/A2):
//  - programs/niara_wallet/src/alias_rules.rs holds the app's reserved names (as sha256 hashes)
//    and domain suffixes, generated from src/lib/alias-warning.ts by scripts/gen-alias-rules.ts (in app/);
//  - the shared cases (programs/niara_wallet/tests/fixtures/alias_cases.txt) give the same kind
//    here as the program's LiteSVM test does on-chain.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { aliasWarning } from "../src/lib/alias-warning.ts";
import { generated } from "../scripts/gen-alias-rules.ts";

const root = new URL("../../programs/niara_wallet/", import.meta.url);
const MARKER = "// ------------------------------------------------------------------ generated\n";

test("the program's reserved hashes and suffixes are generated from the app's list (node app/scripts/gen-alias-rules.ts)", () => {
  const src = readFileSync(new URL("src/alias_rules.rs", root), "utf8");
  const at = src.indexOf(MARKER);
  assert.ok(at > 0, "generated marker");
  assert.equal(src.slice(at), generated());
});

test("the shared cases: the app's warning kind is the program's refusal", () => {
  const lines = readFileSync(new URL("tests/fixtures/alias_cases.txt", root), "utf8")
    .split("\n")
    .filter((l) => l.trim() && !l.startsWith("#"));
  assert.ok(lines.length >= 50);
  for (const line of lines) {
    const [handle, want] = line.split(/\s+/) as [string, string];
    assert.equal(aliasWarning(handle)?.kind ?? "ok", want, handle);
  }
});

test("the instant-payment scheme's name and its variants are reserved (built here, never written out)", () => {
  const w = ["p", "i", "x"].join("");
  const lookalike = ["p", "1", "x"].join("");
  for (const h of [w, lookalike, `${lookalike}.oficial`, `${w}2`, `${w}.oficial`, `chave${w}`, `meu-${w}`, `suporte_${w}`, `${w}brasil`, `${w}bacen`, w.toUpperCase()]) {
    assert.equal(aliasWarning(h)?.kind, "reserved", h);
  }
});
