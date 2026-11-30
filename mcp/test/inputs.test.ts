// Phase 1, item 10: every MCP tool input has an explicit size limit (GHSA-mrhx-c7xc-m3w5 is fixed in zod 4.6.6+).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { INPUT_SCHEMAS } from "../src/server.ts";

const tool = (name: keyof typeof INPUT_SCHEMAS) => z.object(INPUT_SCHEMAS[name]).strict();
const ok = (name: keyof typeof INPUT_SCHEMAS, v: unknown) => tool(name).safeParse(v).success;

test("the connector runs on zod 4.6.6 or later", () => {
  const pkg = JSON.parse(readFileSync(new URL("../node_modules/zod/package.json", import.meta.url), "utf8")) as { version: string };
  const [major, minor, patch] = pkg.version.split(".").map(Number);
  assert.ok(major! > 4 || (major === 4 && (minor! > 6 || (minor === 6 && patch! >= 6))), pkg.version);
});

test("strings are bounded", () => {
  assert.equal(ok("pay", { target: "maria", amount: "5" }), true);
  assert.equal(ok("pay", { target: "x".repeat(1025), amount: "5" }), false, "target");
  assert.equal(ok("pay", { target: "maria", amount: "5".repeat(33) }), false, "amount as text");
  assert.equal(ok("pay", { target: "maria", amount: "5", mint: "m".repeat(65) }), false, "mint");
  assert.equal(ok("pay", { target: "maria", amount: "5", note: "n".repeat(141) }), false, "note");
  assert.equal(ok("create_charge", { amount: "1", note: "n".repeat(141) }), false);
  assert.equal(ok("check_payment", { reference: "r".repeat(45) }), false);
  assert.equal(ok("check_payment", { reference: "r".repeat(31) }), false);
});

test("numbers are finite and bounded", () => {
  assert.equal(ok("create_charge", { amount: 12.5 }), true);
  for (const amount of [Infinity, NaN, 0, -1, 1e13]) assert.equal(ok("create_charge", { amount }), false, String(amount));
  assert.equal(ok("recent_activity", { limit: 21 }), false);
  assert.equal(ok("recent_activity", { limit: 2.5 }), false);
});

test("no tool takes an array or an unknown field", () => {
  assert.equal(ok("pay", { target: "maria", amount: "5", extra: "x" }), false);
  for (const shape of Object.values(INPUT_SCHEMAS)) {
    for (const field of Object.values(shape)) assert.ok(!(field instanceof z.ZodArray), "an array input needs a .max() limit");
  }
});
