// W7j task D: every agent act is visible. A charge an agent created or cancelled (create_charge /
// revoke_charge signed by the agent: no owner action, so no other row) is an agent row with the
// Nia-Orb on the wallet the charge is for.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { DISC } from "../src/lib/accounts.ts";
import { CHARGE_BY_AGENT, describeTransaction, type ActivityItem } from "../src/lib/activity.ts";
import { classifyRow, isAgentRelated } from "../src/lib/activity-view.ts";
import { PROGRAM_ID } from "../src/lib/niara.ts";
import { en } from "../src/lib/i18n/en.ts";
import { pt } from "../src/lib/i18n/pt.ts";
import { fakeTx } from "./fake-tx.ts";

const k = () => Keypair.generate().publicKey;
const u64 = (n: bigint) => new Uint8Array(new BigUint64Array([n]).buffer);
const i64 = u64;
const cat = (...p: Uint8Array[]) => Uint8Array.from(p.flatMap((x) => [...x]));
const mint = k();

function withEvents(tx: ReturnType<typeof fakeTx>, events: Uint8Array[]) {
  const id = PROGRAM_ID.toBase58();
  tx.meta!.logMessages = [`Program ${id} invoke [1]`, ...events.map((e) => `Program data: ${Buffer.from(e).toString("base64")}`), `Program ${id} success`];
  return tx;
}

const charge = (name: "chargeCreated" | "chargeRevoked", wallet: typeof mint, byKind: number, by: typeof mint, amount = 2_500_000n) =>
  cat(DISC[name], k().toBytes(), wallet.toBytes(), k().toBytes(), mint.toBytes(), u64(amount), new Uint8Array(32), Uint8Array.of(byKind), by.toBytes(), i64(1_800_000_000n));

test("a charge an agent created or cancelled is an agent row with the Nia-Orb; the owner's and a session's are not", () => {
  const wallet = k();
  const agent = k();
  const rows = (ev: Uint8Array, as = wallet): ActivityItem[] => describeTransaction(withEvents(fakeTx({ keys: [agent, wallet] }), [ev]), "s", as, []);
  const created = rows(charge("chargeCreated", wallet, CHARGE_BY_AGENT, agent));
  assert.equal(created.length, 1);
  const c = created[0]!;
  assert.ok(c.type === "agentCharge" && c.kind === "created" && c.agent.equals(agent) && c.mint.equals(mint) && c.amount === 2_500_000n);
  assert.equal(classifyRow(c), "charge");
  assert.ok(isAgentRelated(c));
  const revoked = rows(charge("chargeRevoked", wallet, CHARGE_BY_AGENT, agent))[0]!;
  assert.ok(revoked.type === "agentCharge" && revoked.kind === "revoked" && revoked.agent.equals(agent));
  // Created or cancelled by the owner (0) or a charges session (2): no agent row.
  for (const by of [0, 2]) {
    assert.ok(!rows(charge("chargeCreated", wallet, by, k())).some((r) => r.type === "agentCharge"));
    assert.ok(!rows(charge("chargeRevoked", wallet, by, k())).some((r) => r.type === "agentCharge"));
  }
  // Only the wallet the charge is for gets the row.
  assert.deepEqual(rows(charge("chargeCreated", wallet, CHARGE_BY_AGENT, agent), k()), []);
});

test("the charge rows have their words in both languages, with the amount", () => {
  for (const d of [en, pt]) {
    assert.match(d.activity.agentCharge.created("US$ 2.50"), /US\$ 2\.50/);
    assert.match(d.activity.agentCharge.revoked("US$ 2.50"), /US\$ 2\.50/);
  }
  assert.notEqual(en.activity.agentCharge.created("x"), pt.activity.agentCharge.created("x"));
});
