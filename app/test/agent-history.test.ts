// W6f task C: an agent's configuration events (created, limits changed, renewed, revoked) are read for
// Agents > Agent history, newest first, and are not Statement rows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, type Connection } from "@solana/web3.js";
import { ACTION_KINDS, DISC } from "../src/lib/accounts.ts";
import { fetchAgentHistory } from "../src/lib/activity.ts";
import { classifyRow, isActivityRow } from "../src/lib/activity-view.ts";
import { concat } from "../src/lib/bytes.ts";
import { encodeAction, PROGRAM_ID } from "../src/lib/niara.ts";
import { en } from "../src/lib/i18n/en.ts";
import { pt } from "../src/lib/i18n/pt.ts";
import { fakeTx } from "./fake-tx.ts";

const u64 = (n: bigint) => new Uint8Array(new BigUint64Array([n]).buffer);
const wallet = Keypair.generate().publicKey;
const agent = Keypair.generate().publicKey;
const mint = Keypair.generate().publicKey;
const limits = (expiresAt: bigint) => ({ mints: [{ mint, maxPerPayment: 5_000_000n, dailyCap: 20_000_000n }], recipients: [], expiresAt });

function ownerExecute(action: Parameters<typeof encodeAction>[0], time: number) {
  const tx = fakeTx({
    keys: [wallet, PROGRAM_ID],
    instructions: [{ programIdIndex: 1, accountKeyIndexes: [0], data: concat(DISC.ixExecute, encodeAction(action), u64(7n), u64(1n), Uint8Array.of(0, 0, 0, 0)) }],
  });
  tx.blockTime = time;
  const ev = concat(DISC.ownerActionExecuted, wallet.toBytes(), u64(1n), Uint8Array.of(ACTION_KINDS.indexOf(action.kind as (typeof ACTION_KINDS)[number])), Uint8Array.of(1));
  const id = PROGRAM_ID.toBase58();
  tx.meta!.logMessages = [`Program ${id} invoke [1]`, `Program data: ${Buffer.from(ev).toString("base64")}`, `Program ${id} success`];
  return tx;
}

/** Newest first. Every account read says the agent has no previous limits, unless `previous` says otherwise. */
function chain(txs: { signature: string; tx: ReturnType<typeof fakeTx> }[]): Connection {
  return {
    getSignaturesForAddress: async () => txs.map((t, i) => ({ signature: t.signature, slot: 100 - i, err: null, memo: null, blockTime: t.tx.blockTime })),
    getTransaction: async (sig: string) => txs.find((t) => t.signature === sig)?.tx ?? null,
  } as unknown as Connection;
}

test("the agent history lists created and revoked, newest first, with the agent and the time", async () => {
  const rows = await fetchAgentHistory(
    wallet,
    50,
    chain([
      { signature: "revoke", tx: ownerExecute({ kind: "revokeAgent", agent }, 1_800_000_200) },
      { signature: "add", tx: ownerExecute({ kind: "addAgent", agent, limits: limits(1_900_000_000n) }, 1_800_000_100) },
    ]),
  );
  assert.deepEqual(rows.map((r) => [r.kind, r.agent?.toBase58(), r.time]), [["revoked", agent.toBase58(), 1_800_000_200], ["created", agent.toBase58(), 1_800_000_100]]);
  for (const r of rows) {
    assert.equal(classifyRow(r), "agent");
    assert.ok(!isActivityRow(r), "an agent's configuration is not a Statement row");
  }
});

test("a limits update is listed as limits changed when no earlier limits can be read", async () => {
  const rows = await fetchAgentHistory(wallet, 50, chain([{ signature: "u", tx: ownerExecute({ kind: "updateAgentLimits", agent, limits: limits(1_900_000_000n) }, 1_800_000_300) }]));
  assert.deepEqual(rows.map((r) => r.kind), ["limits"]);
});

test("other wallet events are not in the agent history", async () => {
  const tx = fakeTx({ keys: [wallet] });
  tx.blockTime = 1_800_000_400;
  const ev = concat(DISC.ownerActionExecuted, wallet.toBytes(), u64(1n), Uint8Array.of(ACTION_KINDS.indexOf("setPolicy")), Uint8Array.of(1));
  const id = PROGRAM_ID.toBase58();
  tx.meta!.logMessages = [`Program ${id} invoke [1]`, `Program data: ${Buffer.from(ev).toString("base64")}`, `Program ${id} success`];
  assert.deepEqual(await fetchAgentHistory(wallet, 50, chain([{ signature: "p", tx }])), []);
});

test("the section and its four events have their words in both languages", () => {
  for (const d of [en, pt]) {
    for (const k of ["history", "historyIntro", "historyEmpty", "historyFailed"] as const) assert.ok(d.agents[k].length > 5, k);
    for (const k of ["created", "limits", "renewed", "revoked"] as const) assert.ok(d.activity.agentConfig[k].length > 3, k);
  }
  assert.equal(en.agents.history, "Agent history");
  assert.equal(pt.agents.history, "Histórico do agente");
});
