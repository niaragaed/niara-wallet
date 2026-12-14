// W6d: both sides of an agent's act, the renewal (detected from the `execute` instruction, since the
// program has no event or instruction of its own for it), the charges session closing, and the
// agent-config rows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Keypair, PublicKey } from "@solana/web3.js";
import { ACTION_KINDS, DISC } from "../src/lib/accounts.ts";
import { agentActionsOf, isRenewal, previousLimits, type AgentLimitsData } from "../src/lib/agent-actions.ts";
import { describeTransaction, markRenewals, type ActivityItem } from "../src/lib/activity.ts";
import { agentPayerTitle, byAgent, classifyRow, receivedFromAgent, type TransferItem } from "../src/lib/activity-view.ts";
import { EMPTY_BOOK, type NameBook } from "../src/lib/display-name.ts";
import { PROGRAM_ID, agentPda, encodeAction } from "../src/lib/niara.ts";
import { buildReceipt } from "../src/lib/receipt.ts";
import { en } from "../src/lib/i18n/en.ts";
import { pt } from "../src/lib/i18n/pt.ts";
import { fakeTx } from "./fake-tx.ts";

const k = () => Keypair.generate().publicKey;
const u64 = (n: bigint) => new Uint8Array(new BigUint64Array([n]).buffer);
const i64 = u64;
const cat = (...p: Uint8Array[]) => Uint8Array.from(p.flatMap((x) => [...x]));
const idl = JSON.parse(readFileSync(new URL("../../client/idl/niara_wallet.json", import.meta.url), "utf8")) as {
  instructions: { name: string; discriminator: number[] }[];
  types: { name: string; type: { variants?: { name: string }[] } }[];
};

// ---- the discriminators the renewal detection relies on, from the program IDL

test("the renewal is an `execute` (IDL discriminator) carrying the WalletAction variant UpdateAgentLimits (IDL variant index)", () => {
  const exec = idl.instructions.find((i) => i.name === "execute")!;
  assert.deepEqual([...DISC.ixExecute], exec.discriminator);
  const close = idl.instructions.find((i) => i.name === "close_charge_session")!;
  assert.deepEqual([...DISC.ixCloseChargeSession], close.discriminator);
  const variants = idl.types.find((t) => t.name === "WalletAction")!.type.variants!.map((v) => v.name);
  for (const [kind, name] of [["addAgent", "AddAgent"], ["updateAgentLimits", "UpdateAgentLimits"], ["revokeAgent", "RevokeAgent"]] as const) {
    assert.equal(ACTION_KINDS.indexOf(kind), variants.indexOf(name), kind);
  }
  // The IDL has no instruction named for a renewal: the program does not have one.
  assert.ok(!idl.instructions.some((i) => /renew/i.test(i.name)));
});

// ---- instruction data

const mint = k();
const limits = (expiresAt: number, over: Partial<{ max: bigint; daily: bigint; recipients: PublicKey[] }> = {}) => ({
  mints: [{ mint, maxPerPayment: over.max ?? 5_000_000n, dailyCap: over.daily ?? 20_000_000n }],
  recipients: over.recipients ?? [],
  expiresAt: BigInt(expiresAt),
});
function executeTx(wallet: PublicKey, action: Parameters<typeof encodeAction>[0], extra: Partial<Parameters<typeof fakeTx>[0]> = {}) {
  const keys = [wallet, PROGRAM_ID];
  return fakeTx({ keys, instructions: [{ programIdIndex: 1, accountKeyIndexes: [0], data: cat(DISC.ixExecute, encodeAction(action), u64(7n), i64(1n), Uint8Array.of(0, 0, 0, 0)) }], ...extra });
}

test("agentActionsOf reads the agent and the limits the owner signed, and ignores other programs and other actions", () => {
  const wallet = k();
  const agentKey = k();
  const r1 = k();
  const tx = executeTx(wallet, { kind: "updateAgentLimits", agent: agentKey, limits: limits(1_900_000_000, { recipients: [r1] }) });
  const [a] = agentActionsOf(tx);
  assert.equal(a!.kind, "updateAgentLimits");
  assert.ok(a!.agent.equals(agentKey));
  assert.deepEqual(a!.limits, { mints: [{ mint: mint.toBase58(), maxPerPayment: 5_000_000n, dailyCap: 20_000_000n }], recipients: [r1.toBase58()], expiresAt: 1_900_000_000 });
  const add = agentActionsOf(executeTx(wallet, { kind: "addAgent", agent: agentKey, limits: limits(1_800_000_000) }));
  assert.equal(add[0]!.kind, "addAgent");
  const rev = agentActionsOf(executeTx(wallet, { kind: "revokeAgent", agent: agentKey }));
  assert.deepEqual([rev[0]!.kind, rev[0]!.limits], ["revokeAgent", null]);
  assert.deepEqual(agentActionsOf(executeTx(wallet, { kind: "setPolicy", threshold: 1, solDailyAllowance: 0n, allowances: [] } as never)), []);
  const other = fakeTx({ keys: [wallet, k()], instructions: [{ programIdIndex: 1, accountKeyIndexes: [0], data: tx.transaction.message.compiledInstructions[0]!.data }] });
  assert.deepEqual(agentActionsOf(other), [], "another program's instruction is not ours");
});

test("isRenewal: same limits and a later expiry only", () => {
  const prev: AgentLimitsData = { mints: [{ mint: "m", maxPerPayment: 5n, dailyCap: 20n }], recipients: ["a", "b"], expiresAt: 1000 };
  assert.ok(isRenewal(prev, { ...prev, recipients: ["b", "a"], expiresAt: 2000 }), "later expiry, same limits (recipient order is irrelevant)");
  assert.ok(!isRenewal(prev, { ...prev, expiresAt: 1000 }), "same expiry is not a renewal");
  assert.ok(!isRenewal(prev, { ...prev, expiresAt: 500 }), "a shorter expiry is not a renewal");
  assert.ok(!isRenewal(prev, { ...prev, expiresAt: 2000, mints: [{ mint: "m", maxPerPayment: 6n, dailyCap: 20n }] }), "a changed cap is a limits change");
  assert.ok(!isRenewal(prev, { ...prev, expiresAt: 2000, recipients: ["a"] }), "a changed recipient list is a limits change");
  assert.ok(!isRenewal(null, prev), "no previous limits known: limits changed");
});

// ---- the rows

const OWNER_ACTION = (wallet: PublicKey, kind: (typeof ACTION_KINDS)[number]) =>
  cat(DISC.ownerActionExecuted, wallet.toBytes(), u64(1n), Uint8Array.of(ACTION_KINDS.indexOf(kind)), Uint8Array.of(1));
function withEvent(tx: ReturnType<typeof fakeTx>, data: Uint8Array) {
  tx.meta!.logMessages = [`Program ${PROGRAM_ID.toBase58()} invoke [1]`, `Program data: ${Buffer.from(data).toString("base64")}`, `Program ${PROGRAM_ID.toBase58()} success`];
  return tx;
}

test("an agent add / update / revoke row names the agent and carries the limits; classified as an agent act", () => {
  const wallet = k();
  const agentKey = k();
  const rows = (["addAgent", "updateAgentLimits", "revokeAgent"] as const).map((kind) => {
    const action = kind === "revokeAgent" ? { kind, agent: agentKey } : { kind, agent: agentKey, limits: limits(1_900_000_000) };
    return describeTransaction(withEvent(executeTx(wallet, action), OWNER_ACTION(wallet, kind)), "sig", wallet, [])[0]!;
  });
  assert.deepEqual(rows.map((r) => r.type === "agentConfig" && r.kind), ["created", "limits", "revoked"]);
  for (const r of rows) {
    assert.ok(r.type === "agentConfig" && r.agent?.equals(agentKey));
    assert.equal(classifyRow(r), "agent");
  }
  assert.ok(rows[1]!.type === "agentConfig" && rows[1]!.limits?.expiresAt === 1_900_000_000);
});

/** A fake RPC for the agent policy account's history. */
function policySource(wallet: PublicKey, agentKey: PublicKey, history: { signature: string; expiresAt: number; max?: bigint }[]) {
  const policy = agentPda(wallet, agentKey).toBase58();
  return {
    asked: [] as string[],
    async getSignaturesForAddress(address: PublicKey, o: { before?: string; limit: number }) {
      assert.ok(o.limit >= 1 && o.limit <= 25, "the app's RPC proxy refuses a limit above 25 (lib/rpc/allowlist.ts)");
      this.asked.push(`${address.toBase58()}<${o.before}`);
      assert.equal(address.toBase58(), policy, "the policy account's own history is read");
      return history.map((h) => ({ signature: h.signature, err: null }));
    },
    async getTransaction(signature: string) {
      const h = history.find((x) => x.signature === signature)!;
      return executeTx(wallet, { kind: "updateAgentLimits", agent: agentKey, limits: limits(h.expiresAt, { max: h.max }) });
    },
  };
}

test("a limits update that only moves the expiry later is shown as renewed; any other change stays 'limits changed'", async () => {
  const wallet = k();
  const agentKey = k();
  const row = (expiresAt: number, max?: bigint): ActivityItem => {
    const tx = executeTx(wallet, { kind: "updateAgentLimits", agent: agentKey, limits: limits(expiresAt, { max }) });
    return describeTransaction(withEvent(tx, OWNER_ACTION(wallet, "updateAgentLimits")), "sig-now", wallet, [])[0]!;
  };
  const src = policySource(wallet, agentKey, [{ signature: "older", expiresAt: 1_800_000_000 }]);
  const renewed = await markRenewals([row(1_900_000_000)], wallet, src as never);
  assert.ok(renewed[0]!.type === "agentConfig" && renewed[0]!.kind === "renewed");
  assert.deepEqual(src.asked, [`${agentPda(wallet, agentKey).toBase58()}<sig-now`], "only reads this agent's own history, before this transaction");
  const changed = await markRenewals([row(1_900_000_000, 9_000_000n)], wallet, src as never);
  assert.ok(changed[0]!.type === "agentConfig" && changed[0]!.kind === "limits");
  const noHistory = await markRenewals([row(1_900_000_000)], wallet, policySource(wallet, agentKey, []) as never);
  assert.ok(noHistory[0]!.type === "agentConfig" && noHistory[0]!.kind === "limits");
  const failing = { getSignaturesForAddress: async () => { throw new Error("rpc down"); } };
  assert.ok((await markRenewals([row(1_900_000_000)], wallet, failing as never))[0]!.type === "agentConfig", "an RPC error leaves the row as it was");
  assert.equal((await previousLimits(src as never, wallet, agentKey, "sig-now"))!.expiresAt, 1_800_000_000);
});

test("a busy agent: its own payments fill the first page, the previous limits are found on the next one", async () => {
  const wallet = k();
  const agentKey = k();
  const pay = (i: number) => ({ signature: `pay-${i}`, kind: "pay" as const });
  const pages = [Array.from({ length: 25 }, (_, i) => pay(i)), [{ signature: "older", kind: "update" as const }]];
  const asked: (string | undefined)[] = [];
  const src = {
    async getSignaturesForAddress(_a: PublicKey, o: { before?: string; limit: number }) {
      assert.ok(o.limit <= 25);
      asked.push(o.before);
      return (o.before === "sig-now" ? pages[0]! : pages[1]!).map((s) => ({ signature: s.signature, err: null }));
    },
    async getTransaction(signature: string) {
      return signature === "older" ? executeTx(wallet, { kind: "updateAgentLimits", agent: agentKey, limits: limits(1_800_000_000) }) : fakeTx({ keys: [wallet] });
    },
  };
  assert.equal((await previousLimits(src as never, wallet, agentKey, "sig-now"))!.expiresAt, 1_800_000_000);
  assert.deepEqual(asked, ["sig-now", "pay-24"]);
});

test("a charges session closed (close_charge_session, no event) is an account event of the wallet it names", () => {
  const wallet = k();
  const keys = [k(), PROGRAM_ID, k(), wallet, k()];
  const tx = fakeTx({ keys, instructions: [{ programIdIndex: 1, accountKeyIndexes: [2, 3, 4], data: DISC.ixCloseChargeSession }] });
  const mine = describeTransaction(tx, "sig", wallet, []);
  assert.deepEqual(mine.map((i) => i.type === "action" && i.kind), ["closeChargeSession"]);
  assert.equal(classifyRow(mine[0]!), "account");
  assert.deepEqual(describeTransaction(tx, "sig", k(), []), [], "another wallet does not see it");
});

// ---- both sides of an agent's payment

test("AgentTransfer: the payer wallet has an agent row, the receiving wallet a 'received' row that knows the agent", () => {
  const payer = k();
  const payee = k();
  const agentKey = k();
  const ev = cat(DISC.agentTransfer, payer.toBytes(), agentKey.toBytes(), mint.toBytes(), u64(15_000_000n), payee.toBytes(), k().toBytes(), i64(1n), u64(15_000_000n));
  const tx = fakeTx({ keys: [payer, payee] });
  tx.meta!.logMessages = [`Program ${PROGRAM_ID.toBase58()} invoke [1]`, `Program data: ${Buffer.from(ev).toString("base64")}`, `Program ${PROGRAM_ID.toBase58()} success`];
  const own = describeTransaction(tx, "sig", payer, [])[0]!;
  const other = describeTransaction(tx, "sig", payee, [])[0]!;
  assert.ok(own.type === "agent" && byAgent(own as TransferItem));
  assert.ok(other.type === "received" && receivedFromAgent(other) && other.agent?.equals(agentKey) && other.counterparty?.equals(payer));
  assert.equal(buildReceipt(own as TransferItem, ctx(payer)).agentSide, "payer");
  assert.equal(buildReceipt(other as TransferItem, ctx(payee)).agentSide, "payee");
});

const ctx = (wallet: PublicKey, book: NameBook = EMPTY_BOOK, lang: "en" | "pt" = "en") => ({
  wallet: wallet.toBase58(),
  ownKey: null,
  book,
  decimals: new Map([[mint.toBase58(), 6]]),
  lang,
  you: "You",
  unknown: "?",
  agentOf: (lang === "en" ? en : pt).activity.agentOf,
  timeZone: "UTC",
});

test("ChargePaid with path AGENT: payer side 'sent' via agent, receiving side 'received' via agent; a direct payment has no agent side", () => {
  const payer = k();
  const shop = k();
  const paid = (path: number) =>
    cat(DISC.chargePaid, k().toBytes(), shop.toBytes(), k().toBytes(), mint.toBytes(), u64(7n), new Uint8Array(32), payer.toBytes(), k().toBytes(), k().toBytes(), Uint8Array.of(path), i64(1n), i64(2n));
  const tx = (path: number) => withEvent(fakeTx({ keys: [payer, shop] }), paid(path));
  const sent = describeTransaction(tx(2), "s", payer, [])[0] as TransferItem;
  const got = describeTransaction(tx(2), "s", shop, [])[0] as TransferItem;
  assert.equal(buildReceipt(sent, ctx(payer)).agentSide, "payer");
  assert.equal(buildReceipt(got, ctx(shop)).agentSide, "payee");
  assert.equal(buildReceipt(describeTransaction(tx(0), "s", shop, [])[0] as TransferItem, ctx(shop)).agentSide, null);
  assert.equal(buildReceipt(describeTransaction(tx(1), "s", payer, [])[0] as TransferItem, ctx(payer)).agentSide, null);
});

test("the receiving side is titled with the payer's payment key, else its short address, in both languages", () => {
  const payer = k();
  const me = k();
  const payerAddr = payer.toBase58();
  const short = `${payerAddr.slice(0, 4)}…${payerAddr.slice(-4)}`;
  const withKey: NameBook = { contacts: [], paymentKeys: new Map([[payerAddr, "maria.silva"]]) };
  assert.equal(agentPayerTitle(payerAddr, withKey, en.activity.agentOf), "@maria.silva's agent");
  assert.equal(agentPayerTitle(payerAddr, withKey, pt.activity.agentOf), "Agente da @maria.silva");
  assert.equal(agentPayerTitle(payerAddr, EMPTY_BOOK, en.activity.agentOf), `${short}'s agent`);
  assert.equal(agentPayerTitle(payerAddr, EMPTY_BOOK, pt.activity.agentOf), `Agente de ${short}`);
  const item = { signature: "s", time: 1_800_000_000, ok: true, type: "received", mint, amount: 1_000_000n, counterparty: payer, reference: null, agent: k() } as TransferItem;
  const nicknamed: NameBook = { contacts: [{ id: "1", name: "Maria", kind: "alias", target: "maria.silva", address: payerAddr } as never], paymentKeys: new Map([[payerAddr, "maria.silva"]]) };
  const r = buildReceipt(item, ctx(me, nicknamed));
  assert.equal(r.counterpartyName, "@maria.silva's agent", "the title is the agent of the payment key, whatever the nickname");
  assert.equal(r.from.name, "Maria", "the From party keeps the owner's own label");
  assert.equal(buildReceipt(item, ctx(me, withKey, "pt")).counterpartyName, "Agente da @maria.silva");
  // The payer's own receipt keeps the counterparty as it is today.
  const own = { ...item, type: "agent", agent: k() } as TransferItem;
  assert.equal(buildReceipt({ ...own, counterparty: payer } as TransferItem, ctx(me, withKey)).counterpartyName, "@maria.silva");
  assert.equal(en.receipt.byAgent, "Paid by your agent");
  assert.equal(pt.receipt.byAgent, "Pago pelo seu agente");
  assert.equal(en.activity.paidByAgent, "Paid by your agent");
  assert.equal(pt.activity.paidByAgent, "Pago pelo seu agente");
});

// ---- the PNG: the layout carries the orb and the right label on each side

test("the receipt PNG draws the orb on both sides: 'Paid by your agent' for the payer, the '@alias's agent' title and 'Paid by an AI agent' for the payee", async () => {
  const { layoutReceipt } = await import("../src/lib/receipt-image.ts");
  const { TESTNET_MARK } = await import("../src/lib/receipt.ts");
  const payer = k();
  const me = k();
  const book: NameBook = { contacts: [], paymentKeys: new Map([[payer.toBase58(), "maria.silva"]]) };
  const row = (type: "received" | "agent") =>
    ({ signature: "s".repeat(88), time: 1_800_000_000, ok: true, type, mint, amount: 1_000_000n, counterparty: payer, reference: k(), agent: k() }) as TransferItem;
  for (const lang of ["en", "pt"] as const) {
    const d = lang === "en" ? en : pt;
    const texts = (side: "received" | "agent") => {
      const layout = layoutReceipt(buildReceipt(row(side), ctx(me, book, lang)), { ...d.receipt, testnetMark: TESTNET_MARK });
      return { texts: layout.ops.flatMap((o) => (o.op === "text" ? [o.text] : [])), orbs: layout.ops.filter((o) => o.op === "orb").length };
    };
    const payee = texts("received");
    assert.equal(payee.orbs, 1, `${lang}: the orb on the receiving side`);
    assert.ok(payee.texts.includes(d.activity.agentOf("@maria.silva")), `${lang}: the title`);
    assert.ok(payee.texts.includes(d.receipt.byAgentOther) && !payee.texts.includes(d.receipt.byAgent));
    const own = texts("agent");
    assert.equal(own.orbs, 1, `${lang}: the orb on the paying side`);
    assert.ok(own.texts.includes(d.receipt.byAgent) && !own.texts.includes(d.receipt.byAgentOther));
    assert.ok(own.texts.includes("@maria.silva"), "the counterparty as today");
    // The date is whole, in the app's language, never cut.
    const when = buildReceipt(row("agent"), ctx(me, book, lang)).when;
    assert.ok(own.texts.includes(when) && !when.includes("…"));
  }
});

test("Account history reads the wallet's own signatures in pages the RPC proxy accepts, and keeps only account events, newest first", async () => {
  const { fetchAccountHistory } = await import("../src/lib/activity.ts");
  const wallet = k();
  const ownerAction = (kind: (typeof ACTION_KINDS)[number]) => withEvent(fakeTx({ keys: [wallet] }), OWNER_ACTION(wallet, kind));
  const transfer = withEvent(fakeTx({ keys: [wallet] }), cat(DISC.ownerTransfer, wallet.toBytes(), mint.toBytes(), k().toBytes(), u64(1n), k().toBytes()));
  const txs: Record<string, ReturnType<typeof fakeTx>> = { s0: ownerAction("setPolicy"), s1: transfer, s2: ownerAction("addPasskey") };
  const names = Object.keys(txs);
  const asked: { limit: number; before?: string }[] = [];
  const src = {
    async getSignaturesForAddress(_a: PublicKey, o: { limit: number; before?: string }) {
      assert.ok(o.limit <= 25, "the app's RPC proxy refuses a limit above 25");
      asked.push(o);
      const rest = o.before ? names.slice(names.indexOf(o.before) + 1) : names;
      return rest.slice(0, o.limit).map((signature) => ({ signature, err: null }));
    },
    async getTransaction(signature: string) {
      return txs[signature]!;
    },
  };
  const rows = await fetchAccountHistory(wallet, 50, src as never);
  assert.deepEqual(rows.map((r) => r.type === "action" && r.kind), ["setPolicy", "addPasskey"], "a transfer is not an account event; newest first");
  assert.equal(asked[0]!.limit, 25);
});
