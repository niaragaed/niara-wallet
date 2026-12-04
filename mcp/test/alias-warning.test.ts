// What the agent is told about a payment key the program would refuse today (spec §6): such keys
// registered before phase 2b keep working, so a payment to one carries a plain warning.
import { test } from "node:test";
import assert from "node:assert/strict";
import { aliasWarning } from "../../app/src/lib/alias-warning.ts";
import { aliasWarningText } from "../src/agent.ts";

test("a domain-like payment key: the agent is warned it is not that name-service name", () => {
  const w = aliasWarning("maria.sol");
  assert.deepEqual(w, { kind: "domain", suffix: "sol" });
  const text = aliasWarningText(w!);
  assert.match(text, /^WARNING:/);
  assert.match(text, /"\.sol"/);
  assert.match(text, /refused by the program/);
  assert.match(text, /Confirm the full address/);
});

test("a reserved payment key: warned without naming the reserved word", () => {
  const scheme = ["p", "i", "x"].join("");
  for (const handle of ["suporte.niara", "nubankoficial", `chave${scheme}`]) {
    const w = aliasWarning(handle);
    assert.equal(w?.kind, "reserved", handle);
    const text = aliasWarningText(w!);
    assert.match(text, /bank, a payment brand, Niara or a support account/);
    assert.doesNotMatch(text, new RegExp(`\\b${scheme}\\b`, "i"));
    assert.ok(!text.includes((w as { name: string }).name), "the matched name is not echoed");
  }
});

test("an ordinary payment key gets no warning", () => {
  assert.equal(aliasWarning("maria"), null);
  assert.equal(aliasWarning("loja.cafe"), null);
});
