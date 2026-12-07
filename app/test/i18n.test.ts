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

/** The one file allowed to contain the word: the reserved payment-key list (data, never shown as text). */
const RESERVED_LIST_FILE = "lib/alias-warning.ts";

test('the word "Pix" never appears in the app, except as data in the reserved payment-key list', () => {
  const src = new URL("../src", import.meta.url).pathname;
  for (const f of files(src)) {
    if (f === join(src, RESERVED_LIST_FILE)) continue;
    assert.doesNotMatch(readFileSync(f, "utf8"), /\bpix\b/i, f);
  }
  const strings = JSON.stringify(shape(en)) + JSON.stringify(en) + JSON.stringify(pt);
  assert.doesNotMatch(strings, /\bpix\b/i);
});

test("the reserved payment-key list holds the word only as data, and no UI string can echo it", async () => {
  const { RESERVED_NAMES, aliasWarning } = await import("../src/lib/alias-warning.ts");
  const word = ["p", "i", "x"].join("");
  assert.ok(RESERVED_NAMES.includes(word));
  // The UI messages for a reserved match take no name: nothing matched can be shown.
  assert.equal(typeof en.aliasWarning.reserved, "string");
  assert.equal(typeof en.aliasWarning.registerReserved, "string");
  assert.equal(typeof pt.aliasWarning.reserved, "string");
  assert.equal(aliasWarning(word)?.kind, "reserved");
});

test('PT wording: "aparelho" everywhere, "dispositivo" nowhere (W6 task 7)', () => {
  const src = readFileSync(new URL("../src/lib/i18n/pt.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /dispositiv/i);
  assert.doesNotMatch(JSON.stringify(pt), /dispositiv/i);
  assert.match(pt.cosign.unknownDevice, /aparelho/);
  assert.equal(pt.settings.device(2), "Aparelho 2");
  assert.equal(pt.onboarding.devicesOption(1), "1 aparelho (este)");
  assert.equal(pt.onboarding.devicesOption(3), "3 aparelhos");
});
