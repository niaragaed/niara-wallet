import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync, writeFileSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Keypair } from "@solana/web3.js";
import { agentHome, keyPath, loadOrCreateAgentKey } from "../src/key.ts";

const tmp = () => mkdtempSync(path.join(tmpdir(), "niara-agent-test-"));

test("first run creates a 0600 key in a 0700 directory, second run reuses it", () => {
  const home = path.join(tmp(), "agent");
  const env = { NIARA_AGENT_HOME: home };
  const first = loadOrCreateAgentKey(env);
  assert.equal(first.created, true);
  assert.equal(first.file, path.join(home, "key.json"));
  assert.equal(statSync(first.file).mode & 0o777, 0o600);
  assert.equal(statSync(home).mode & 0o777, 0o700);
  const second = loadOrCreateAgentKey(env);
  assert.equal(second.created, false);
  assert.ok(second.keypair.publicKey.equals(first.keypair.publicKey));
  rmSync(path.dirname(home), { recursive: true });
});

test("the file is a standard Solana keypair", () => {
  const env = { NIARA_AGENT_HOME: tmp() };
  const { keypair, file } = loadOrCreateAgentKey(env);
  const bytes = JSON.parse(readFileSync(file, "utf8")) as number[];
  assert.equal(bytes.length, 64);
  assert.ok(Keypair.fromSecretKey(Uint8Array.from(bytes)).publicKey.equals(keypair.publicKey));
});

test("a key readable by others is tightened to 0600 with a warning", () => {
  const home = tmp();
  const env = { NIARA_AGENT_HOME: home };
  const { file } = loadOrCreateAgentKey(env);
  chmodSync(file, 0o644);
  const warnings: string[] = [];
  loadOrCreateAgentKey(env, (m) => warnings.push(m));
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(warnings.length, 1);
});

test("warnings never contain key material", () => {
  const home = tmp();
  const env = { NIARA_AGENT_HOME: home };
  const { file, keypair } = loadOrCreateAgentKey(env);
  chmodSync(file, 0o666);
  const warnings: string[] = [];
  loadOrCreateAgentKey(env, (m) => warnings.push(m));
  const secret = JSON.stringify(Array.from(keypair.secretKey));
  assert.ok(warnings.every((w) => !w.includes(secret) && !w.includes(secret.slice(1, 20))));
});

test("a corrupt or foreign key file is refused, never replaced", () => {
  const home = tmp();
  const env = { NIARA_AGENT_HOME: home };
  const file = keyPath(env);
  for (const bad of ["not json", "[1,2,3]", JSON.stringify(new Array(64).fill(7))]) {
    writeFileSync(file, bad, { mode: 0o600 });
    assert.throws(() => loadOrCreateAgentKey(env), /keypair|JSON|public key/i);
    assert.equal(readFileSync(file, "utf8"), bad);
  }
});

test("NIARA_AGENT_HOME overrides the default directory", () => {
  assert.equal(agentHome({ NIARA_AGENT_HOME: "/tmp/x/../y" }), "/tmp/y");
  assert.match(agentHome({}), /\.niara-agent$/);
});
