// W6 task 4: direction and the AI-agent mark come from the item, not from words.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import type { ActivityItem } from "../src/lib/activity.ts";
import { byAgent, isOutgoing, isTransfer, signOf } from "../src/lib/activity-view.ts";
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

test("the Nia-Orb is one vector component: 24x24 viewBox, currentColor, labelled, no raster image", () => {
  const src = readFileSync(new URL("../src/components/icons/NiaOrb.tsx", import.meta.url), "utf8");
  assert.match(src, /viewBox="0 0 24 24"/);
  assert.match(src, /stroke="currentColor"/);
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
