// W6 task 4: direction and the AI-agent mark come from the item, not from words.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import type { ActivityItem } from "../src/lib/activity.ts";
import { PublicKey } from "@solana/web3.js";
import { describeTransaction } from "../src/lib/activity.ts";
import { DISC, ACTION_KINDS } from "../src/lib/accounts.ts";
import { PROGRAM_ID } from "../src/lib/niara.ts";
import { fakeTx } from "./fake-tx.ts";
import { byAgent, isAgentRelated, isOutgoing, isTransfer, signOf } from "../src/lib/activity-view.ts";
import { en } from "../src/lib/i18n/en.ts";
import { pt } from "../src/lib/i18n/pt.ts";

const k = () => Keypair.generate().publicKey;
const base = { signature: "sig", time: 1_800_000_000, ok: true };
const sent: ActivityItem = { ...base, type: "sent", mint: null, amount: 5n, counterparty: k(), reference: null };
const received: ActivityItem = { ...base, type: "received", mint: null, amount: 5n, counterparty: k(), reference: null };
const receivedFromAgent: ActivityItem = { ...base, type: "received", mint: null, amount: 5n, counterparty: k(), reference: null, agent: k() };
const agent: ActivityItem = { ...base, type: "agent", mint: k(), amount: 5n, counterparty: k(), reference: k(), agent: k() };
const action: ActivityItem = { ...base, type: "action", kind: "updateAgentLimits" };
const created: ActivityItem = { ...base, type: "created" };

test("sign and direction: + for received, − for sent and for agent payments", () => {
  for (const i of [sent, agent]) assert.ok(isTransfer(i) && isOutgoing(i) && signOf(i) === "−");
  for (const i of [received, receivedFromAgent]) assert.ok(isTransfer(i) && !isOutgoing(i) && signOf(i) === "+");
});

test("the Nia-Orb marks transactions an AI agent executed, and only those", () => {
  assert.ok(isTransfer(agent) && byAgent(agent));
  assert.ok(isTransfer(receivedFromAgent) && byAgent(receivedFromAgent));
  assert.ok(isTransfer(sent) && !byAgent(sent));
  assert.ok(isTransfer(received) && !byAgent(received));
});

test("system events are not transfers and keep their descriptive titles", () => {
  assert.ok(!isTransfer(action) && !isTransfer(created));
  assert.equal(en.activity.actions.updateAgentLimits, "Agent limits updated");
  assert.equal(en.activity.actions.openChargeSession, "Charges session opened");
  assert.ok(pt.activity.actions.openChargeSession.length > 5);
});

test("the Nia-Orb component keeps its labelled-vector contract and the agent names exist in both languages", () => {
  const src = readFileSync(new URL("../src/components/icons/NiaOrb.tsx", import.meta.url), "utf8");
  assert.match(src, /aria-label=\{title\}/);
  assert.doesNotMatch(src, /<image|\.png|\.jpg|\.webp|data:image/i);
  assert.equal(en.activity.agent, "AI agent");
  assert.equal(pt.activity.agent, "Agente de IA");
});

test("the activity list uses no direction words: only the icon's accessible name carries them", () => {
  const src = readFileSync(new URL("../src/components/ActivityList.tsx", import.meta.url), "utf8");
  // The visible text of a row is the name, the date and time, and the signed amount.
  assert.doesNotMatch(src, /\{t\.activity\.(sent|received)\}/);
  assert.match(src, /aria-label=\{direction\}/);
});

// ---- W6c: which Activity items wear the Nia-Orb

const actionOf = (kind: (typeof ACTION_KINDS)[number]): ActivityItem => ({ ...base, type: "action", kind });
const viaAgentCharge: ActivityItem = { ...base, type: "sent", mint: null, amount: 5n, counterparty: k(), reference: null, viaAgent: true };

test("the Nia-Orb marks every act related to an agent and nothing else", () => {
  // transfers: an agent's own payment, a payment received from one, a charge an agent paid
  for (const i of [agent, receivedFromAgent, viaAgentCharge]) assert.ok(isAgentRelated(i));
  // system events: agent created, limits changed, agent revoked
  for (const kind of ["addAgent", "updateAgentLimits", "revokeAgent"] as const) assert.ok(isAgentRelated(actionOf(kind)), kind);
  // everything else keeps its own icon
  for (const i of [sent, received, created]) assert.ok(!isAgentRelated(i));
  for (const kind of ACTION_KINDS.filter((x) => !["addAgent", "updateAgentLimits", "revokeAgent"].includes(x))) assert.ok(!isAgentRelated(actionOf(kind)), kind);
});

test("the Activity list renders the orb for system events of an agent (not Sparkles) and keeps Sparkles for the rest", () => {
  const src = readFileSync(new URL("../src/components/ActivityList.tsx", import.meta.url), "utf8");
  assert.match(src, /isAgentRelated\(item\) \?[\s\S]*?<NiaOrb[\s\S]*?\) : \([\s\S]*?<Sparkles/);
  // the orb is 36 px (h-9), in its own colors: no sent/received tone class around it
  assert.match(src, /<NiaOrb title=\{t\.activity\.agent\} className="h-9 w-9"/);
  assert.doesNotMatch(src, /<NiaOrb[^>]*(text-negative|text-positive|\$\{tone\})/);
});

// A transaction whose log carries one program event, as the RPC returns it.
const u64 = (n: bigint) => new Uint8Array(new BigUint64Array([n]).buffer);
const i64 = u64;
const cat = (...p: Uint8Array[]) => Uint8Array.from(p.flatMap((x) => [...x]));
const eventTx = (data: Uint8Array, keys: PublicKey[]) => {
  const tx = fakeTx({ keys });
  tx.meta!.logMessages = [`Program ${PROGRAM_ID.toBase58()} invoke [1]`, `Program data: ${Buffer.from(data).toString("base64")}`, `Program ${PROGRAM_ID.toBase58()} success`];
  return tx;
};
const chargePaid = (wallet: PublicKey, payer: PublicKey, path: number) =>
  cat(DISC.chargePaid, k().toBytes(), wallet.toBytes(), k().toBytes(), k().toBytes(), u64(7n), new Uint8Array(32), payer.toBytes(), k().toBytes(), k().toBytes(), Uint8Array.of(path), i64(1n), i64(2n));

test("a ChargePaid with pay_path AGENT (2) is an agent's payment; direct (0) and owner (1) are not; the event names no agent key", () => {
  const me = k();
  const shop = k();
  for (const [path, expected] of [[0, false], [1, false], [2, true]] as const) {
    const out = describeTransaction(eventTx(chargePaid(shop, me, path), [me, shop]), "sig", me, []);
    assert.equal(out.length, 1);
    const i = out[0]!;
    assert.ok(isTransfer(i) && i.type === "sent");
    assert.equal(byAgent(i as never), expected, `path ${path}`);
    assert.ok(!("agent" in i), "ChargePaid cannot say which agent");
  }
  // the payee's side: it sees an agent paid it
  const asPayee = describeTransaction(eventTx(chargePaid(shop, me, 2), [me, shop]), "sig", shop, []);
  assert.ok(asPayee[0]!.type === "received" && isAgentRelated(asPayee[0]!));
});

test("owner-signed agent events (kind index) become the action items the orb marks", () => {
  const me = k();
  for (const kind of ["addAgent", "updateAgentLimits", "revokeAgent", "setPolicy"] as const) {
    const data = cat(DISC.ownerActionExecuted, me.toBytes(), u64(1n), Uint8Array.of(ACTION_KINDS.indexOf(kind)), Uint8Array.of(1));
    const out = describeTransaction(eventTx(data, [me]), "sig", me, []);
    assert.equal(out.length, 1);
    assert.equal(isAgentRelated(out[0]!), kind !== "setPolicy", kind);
  }
});

test("a REAL devnet agent transfer (wallet 6h5vR4TL…, agent J9fgexv4…) is an agent item and wears the Nia-Orb", async () => {
  const { devnetAgentTransfer, DEVNET_AGENT, DEVNET_AGENT_WALLET } = await import("./helpers/devnet-agent-tx.ts");
  const { signature, tx } = devnetAgentTransfer();
  const items = describeTransaction(tx, signature, DEVNET_AGENT_WALLET, []);
  assert.equal(items.length, 1);
  const item = items[0]!;
  assert.ok(item.type === "agent" && item.agent.equals(DEVNET_AGENT), "the event names the agent");
  assert.ok(isAgentRelated(item) && isTransfer(item) && byAgent(item) && isOutgoing(item));
  // The payee of that transfer sees the agent too.
  const to = item.type === "agent" ? item.counterparty : null;
  const asPayee = describeTransaction(tx, signature, to!, []);
  assert.ok(asPayee[0]!.type === "received" && isAgentRelated(asPayee[0]!));
});
