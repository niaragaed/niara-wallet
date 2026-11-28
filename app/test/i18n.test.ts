import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { en } from "../src/lib/i18n/en.ts";
import { pt } from "../src/lib/i18n/pt.ts";

function shape(o: unknown, prefix = ""): string[] {
  if (typeof o === "function") return [`${prefix}()`];
  if (typeof o !== "object" || o === null) return [prefix];
  return Object.entries(o).flatMap(([k, v]) => shape(v, prefix ? `${prefix}.${k}` : k)).sort();
}

test("PT has exactly the same keys as EN", () => {
  assert.deepEqual(shape(pt), shape(en));
});

test("the testnet banner text is fixed", () => {
  assert.equal(en.testnet.label, "TESTNET — no real value");
});

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : /\.(tsx?|css)$/.test(f) ? [p] : [];
  });
}

test('the word "Pix" never appears in the app', () => {
  const src = new URL("../src", import.meta.url).pathname;
  for (const f of files(src)) {
    assert.doesNotMatch(readFileSync(f, "utf8"), /\bpix\b/i, f);
  }
  const strings = JSON.stringify(shape(en)) + JSON.stringify(en) + JSON.stringify(pt);
  assert.doesNotMatch(strings, /\bpix\b/i);
});
