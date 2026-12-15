// W7j task C.2: an owner-approved payment an agent proposed (execute_proposal) carries
// AgentProposalExecuted: both sides show it as that agent's act.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import { DISC, decodeEvent } from "../src/lib/accounts.ts";
import { describeTransaction } from "../src/lib/activity.ts";
import { agentRequested, byAgent, classifyRow, isAgentRelated, receivedFromAgent, type TransferItem } from "../src/lib/activity-view.ts";
import { PROGRAM_ID } from "../src/lib/niara.ts";
import { en } from "../src/lib/i18n/en.ts";
import { pt } from "../src/lib/i18n/pt.ts";
import { fakeTx } from "./fake-tx.ts";

const k = () => Keypair.generate().publicKey;
const u64 = (n: bigint) => new Uint8Array(new BigUint64Array([n]).buffer);
const cat = (...p: Uint8Array[]) => Uint8Array.from(p.flatMap((x) => [...x]));
const mint = k();

function withEvents(tx: ReturnType<typeof fakeTx>, events: Uint8Array[]) {
  const id = PROGRAM_ID.toBase58();
  tx.meta!.logMessages = [`Program ${id} invoke [1]`, ...events.map((e) => `Program data: ${Buffer.from(e).toString("base64")}`), `Program ${id} success`];
  return tx;
}

const ownerTransfer = (wallet: typeof mint, recipient: typeof mint, amount: bigint) =>
  cat(DISC.ownerTransfer, wallet.toBytes(), Uint8Array.of(1), mint.toBytes(), u64(amount), recipient.toBytes(), Uint8Array.of(0));
const ownerAction = (wallet: typeof mint, nonce: bigint, kind: number) => cat(DISC.ownerActionExecuted, wallet.toBytes(), u64(nonce), Uint8Array.of(kind), Uint8Array.of(1));
const proposal = (wallet: typeof mint, nonce: bigint, kind: number, agent: typeof mint) =>
  cat(DISC.agentProposalExecuted, wallet.toBytes(), u64(nonce), Uint8Array.of(kind), agent.toBytes());

test("AgentProposalExecuted: the IDL's layout, decoded", () => {
  const idl = JSON.parse(readFileSync(new URL("../../client/idl/niara_wallet.json", import.meta.url), "utf8")) as {
    types: { name: string; type: { fields?: { name: string; type: unknown }[] } }[];
  };
  const fields = idl.types.find((t) => t.name === "AgentProposalExecuted")!.type.fields!.map((f) => [f.name, f.type]);
  assert.deepEqual(fields, [["wallet", "pubkey"], ["nonce", "u64"], ["kind", "u8"], ["agent", "pubkey"]]);
  const wallet = k();
  const agent = k();
  const ev = decodeEvent(proposal(wallet, 9n, 1, agent));
  assert.ok(ev?.name === "AgentProposalExecuted");
  if (ev?.name === "AgentProposalExecuted") assert.deepEqual([ev.wallet.equals(wallet), ev.nonce, ev.kind, ev.agent.equals(agent)], [true, 9n, 1, true]);
});

test("a payment an agent proposed and the owner approved is the agent's act on both sides; a plain owner payment is not", () => {
  const payer = k();
  const payee = k();
  const agent = k();
  const tx = () => fakeTx({ keys: [payer, payee] });
  const proposed = withEvents(tx(), [ownerTransfer(payer, payee, 15_000_000n), ownerAction(payer, 4n, 1), proposal(payer, 4n, 1, agent)]);
  const sent = describeTransaction(proposed, "s", payer, [])[0] as TransferItem;
  const got = describeTransaction(proposed, "s", payee, [])[0] as TransferItem;
  assert.equal(sent.type, "sent");
  assert.ok(sent.type === "sent" && sent.proposedBy?.equals(agent));
  assert.ok(agentRequested(sent) && byAgent(sent) && isAgentRelated(sent), "the payer's row wears the Nia-Orb");
  assert.equal(classifyRow(sent), "value", "still a payment row in Activity");
  assert.ok(got.type === "received" && got.proposedBy?.equals(agent));
  assert.ok(receivedFromAgent(got) && isAgentRelated(got), "the payee's row knows an agent asked for it");

  const plain = withEvents(tx(), [ownerTransfer(payer, payee, 15_000_000n), ownerAction(payer, 4n, 1)]);
  const plainSent = describeTransaction(plain, "s", payer, [])[0] as TransferItem;
  const plainGot = describeTransaction(plain, "s", payee, [])[0] as TransferItem;
  assert.ok(!byAgent(plainSent) && !agentRequested(plainSent) && !isAgentRelated(plainSent));
  assert.ok(!receivedFromAgent(plainGot));

  // The proposal event names its own wallet: another wallet's transfer in the same transaction is not marked.
  const other = k();
  const mixed = withEvents(tx(), [ownerTransfer(other, payee, 1n), proposal(payer, 4n, 1, agent)]);
  assert.ok(!agentRequested(describeTransaction(mixed, "s", other, [])[0] as TransferItem));
});

test("the proposal's words exist in both languages", () => {
  for (const d of [en, pt]) {
    assert.ok(d.activity.requestedByAgent.length > 0);
    assert.ok(d.receipt.requestedByAgent.length > 0 && d.receipt.requestedByAgentOther.length > 0);
    assert.ok(d.approve.origin && d.approve.originAgent && d.approve.originNone);
  }
  assert.notEqual(en.activity.requestedByAgent, pt.activity.requestedByAgent);
});
