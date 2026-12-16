// W6 task 4: direction and the AI-agent mark come from the item, not from words.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import type { AccountEventKind, ActivityItem } from "../src/lib/activity.ts";
import { PublicKey } from "@solana/web3.js";
import { describeTransaction } from "../src/lib/activity.ts";
import { DISC, ACTION_KINDS } from "../src/lib/accounts.ts";
import { PROGRAM_ID } from "../src/lib/niara.ts";
import { fakeTx } from "./fake-tx.ts";
import { accountIcon, byAgent, classifyRow, isAccountEvent, isActivityRow, isAgentRelated, isOutgoing, isTransfer, signOf } from "../src/lib/activity-view.ts";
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

const actionOf = (kind: AccountEventKind): ActivityItem => ({ ...base, type: "action", kind });
const agentConfig = (kind: "created" | "limits" | "renewed" | "revoked"): ActivityItem => ({ ...base, type: "agentConfig", kind, agent: k(), limits: null });
const viaAgentCharge: ActivityItem = { ...base, type: "sent", mint: null, amount: 5n, counterparty: k(), reference: null, viaAgent: true };

test("the Nia-Orb marks every act related to an agent and nothing else", () => {
  // transfers: an agent's own payment, a payment received from one, a charge an agent paid
  for (const i of [agent, receivedFromAgent, viaAgentCharge]) assert.ok(isAgentRelated(i));
  // the agent's configuration: created, limits changed, renewed, revoked
  for (const kind of ["created", "limits", "renewed", "revoked"] as const) assert.ok(isAgentRelated(agentConfig(kind)), kind);
  // everything else is no agent act
  for (const i of [sent, received, created]) assert.ok(!isAgentRelated(i));
  for (const kind of [...ACTION_KINDS, "closeChargeSession" as const]) assert.ok(!isAgentRelated(actionOf(kind)), kind);
});

// ---- W6d/W6f: the row classifier. The Statement = money in and out only; agent configuration goes to Agent history, account events to Settings.

test("row classifier: only money rows are Statement rows; agent configuration and account events are not", () => {
  for (const i of [sent, received, receivedFromAgent, agent, viaAgentCharge]) assert.equal(classifyRow(i), "value");
  for (const kind of ["created", "limits", "renewed", "revoked"] as const) assert.equal(classifyRow(agentConfig(kind)), "agent");
  for (const i of [sent, received, receivedFromAgent, agent]) assert.ok(isActivityRow(i) && !isAccountEvent(i));
  for (const kind of ["created", "limits", "renewed", "revoked"] as const) assert.ok(!isActivityRow(agentConfig(kind)) && !isAccountEvent(agentConfig(kind)), kind);
  const account = [created, ...[...ACTION_KINDS, "closeChargeSession" as const].map(actionOf)];
  for (const i of account) assert.equal(classifyRow(i), "account", i.type === "action" ? i.kind : i.type);
  for (const i of account) assert.ok(!isActivityRow(i) && isAccountEvent(i));
});

test("account events each get the icon of their kind", () => {
  const icon = (kind: AccountEventKind) => accountIcon(actionOf(kind) as never);
  assert.equal(icon("addPasskey"), "key");
  assert.equal(icon("removePasskey"), "key");
  assert.equal(icon("setPolicy"), "shield");
  assert.equal(icon("registerAlias"), "at");
  assert.equal(icon("releaseAlias"), "at");
  assert.equal(icon("openChargeSession"), "charges");
  assert.equal(icon("closeChargeSession"), "charges");
  assert.equal(icon("approveDelegation"), "delegation");
  assert.equal(accountIcon(created as never), "wallet");
});

test("every account event has a title in both languages, and a row's date is not cut", () => {
  for (const d of [en, pt]) for (const kind of [...ACTION_KINDS, "closeChargeSession" as const]) assert.ok(d.activity.actions[kind].length > 3, kind);
  for (const d of [en, pt]) for (const k of ["created", "limits", "renewed", "revoked"] as const) assert.ok(d.activity.agentConfig[k].length > 3, k);
  assert.equal(pt.settings.accountHistory, "Histórico da conta");
  assert.equal(en.settings.accountHistory, "Account history");
  const src = readFileSync(new URL("../src/components/ActivityList.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(src, /Sparkles/, "the sparkle icon is gone from Activity");
  assert.doesNotMatch(src, /truncate[^"]*"[^>]*data-testid="activity-when"/, "the date and time are never cut with an ellipsis");
  assert.match(src, /items\.filter\(isActivityRow\)/);
  const all = ["AccountHistory", "ActivityList", "HomeScreen", "SettingsScreen", "Receipt", "Shell", "AgentsScreen"];
  for (const f of all) assert.doesNotMatch(readFileSync(new URL(`../src/components/${f}.tsx`, import.meta.url), "utf8"), /Sparkles/, f);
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

test("owner-signed agent events (kind index) become the agent-config rows the orb marks; the rest are account events", () => {
  const me = k();
  for (const kind of ["addAgent", "updateAgentLimits", "revokeAgent", "setPolicy"] as const) {
    const data = cat(DISC.ownerActionExecuted, me.toBytes(), u64(1n), Uint8Array.of(ACTION_KINDS.indexOf(kind)), Uint8Array.of(1));
    const out = describeTransaction(eventTx(data, [me]), "sig", me, []);
    assert.equal(out.length, 1);
    assert.equal(isAgentRelated(out[0]!), kind !== "setPolicy", kind);
    assert.equal(classifyRow(out[0]!), kind === "setPolicy" ? "account" : "agent", kind);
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
