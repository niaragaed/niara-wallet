// Phase 1, item 5: /approve shows what the passkey signs, decoded from the exact bytes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import { buildApprovalView, canonicalAction, checkDecimals, mintsOf } from "../src/lib/approval-view.ts";
import { approveBlock, type RefState } from "../src/lib/approval-gate.ts";
import type { Proposal } from "../src/lib/approval.ts";
import { DEVNET_CHAIN_TAG, PROGRAM_ID, executePayloadHash, type WalletAction } from "../src/lib/niara.ts";

const wallet = Keypair.generate().publicKey;
const agent = Keypair.generate().publicKey;
const USDT = new PublicKey("8iWQ7VxYrkUv471vEoZ664eLwDzWinPiCJpRvcTUA24y");
const OTHER = Keypair.generate().publicKey;
const plan = { wallet, chainTag: DEVNET_CHAIN_TAG, nonce: 7n, expiresAt: 1_800_000_300n };
const proposal = (action: Proposal["action"]): Proposal => ({ wallet, agent, action, expiresAt: 1_800_003_600n, note: "invoice 42" });
const pay: Proposal["action"] = { kind: "transferToken", mint: USDT, recipient: Keypair.generate().publicKey, amount: 25_000_000n, decimals: 6, reference: Keypair.generate().publicKey };

test("the page's lines come from the decoded bytes, and the challenge is the one the passkey signs", async () => {
  const v = await buildApprovalView(proposal(pay), plan);
  assert.equal(v.matches, true);
  assert.equal(canonicalAction(v.action!), canonicalAction(pay));
  assert.deepEqual(v.challenge, await executePayloadHash(DEVNET_CHAIN_TAG, wallet, pay, 7n, 1_800_000_300n));
  // Each signed parameter changes the challenge the owner is shown.
  for (const other of [{ ...plan, nonce: 8n }, { ...plan, expiresAt: 1_800_000_301n }, { ...plan, chainTag: "solana:mainnet" }]) {
    assert.notDeepEqual((await buildApprovalView(proposal(pay), other)).challenge, v.challenge);
  }
});

test("with the agent recorded as origin (execute_proposal, W7j) the challenge names it, and only the proposal's own agent", async () => {
  const v = await buildApprovalView(proposal(pay), { ...plan, origin: agent });
  assert.equal(v.matches, true);
  assert.deepEqual(v.challenge, await executePayloadHash(DEVNET_CHAIN_TAG, wallet, pay, 7n, 1_800_000_300n, PROGRAM_ID, agent));
  assert.notDeepEqual(v.challenge, (await buildApprovalView(proposal(pay), plan)).challenge, "not the plain owner challenge");
  assert.equal((await buildApprovalView(proposal(pay), { ...plan, origin: Keypair.generate().publicKey })).matches, false);
});

test("Approve stays off when the decoded action is not the proposal", async () => {
  // A field the signed bytes do not carry (it would be shown but never signed).
  const extra = { ...pay, memo: "refund" } as unknown as Proposal["action"];
  assert.equal((await buildApprovalView(proposal(extra), plan)).matches, false);
  // Signed for another wallet than the proposal names.
  assert.equal((await buildApprovalView(proposal(pay), { ...plan, wallet: Keypair.generate().publicKey })).matches, false);
  // An action an agent may never ask for, even if it decodes.
  const addPasskey = { kind: "addPasskey", passkey: { pubkey: new Uint8Array(33).fill(2), credentialIdHash: new Uint8Array(32) } } as unknown as Proposal["action"];
  assert.equal((await buildApprovalView(proposal(addPasskey), plan)).matches, false);
  const unpaid: RefState = { kind: "result", state: "unpaid" };
  const paid: RefState = { kind: "result", state: "paid", signature: "s", payments: [], invalid: [] };
  assert.equal(approveBlock({ ref: unpaid, agent: "registered", decimalsReady: true, signed: "action-mismatch" }), "action-mismatch");
  assert.equal(approveBlock({ ref: paid, agent: "registered", decimalsReady: true, signed: "action-mismatch" }), "action-mismatch", "a mismatch is said before anything else");
  assert.equal(approveBlock({ ref: unpaid, agent: "registered", decimalsReady: true, signed: null }), "loading", "nothing is offered before the bytes are decoded");
});

test("canonical form: key order and an absent optional field do not matter; any value does", () => {
  const a: WalletAction = { kind: "transferSol", recipient: OTHER, lamports: 5n, reference: null };
  const b = { reference: undefined, lamports: 5n, recipient: OTHER, kind: "transferSol" } as unknown as WalletAction;
  assert.equal(canonicalAction(a), canonicalAction(b));
  assert.notEqual(canonicalAction(a), canonicalAction({ ...a, lamports: 6n }));
});

test("signed decimals must equal the mint's on-chain decimals; every listed mint uses its own", () => {
  assert.deepEqual(checkDecimals(pay, new Map([[USDT.toBase58(), 6]])), { state: "ok" });
  assert.deepEqual(checkDecimals(pay, new Map()), { state: "loading" });
  assert.deepEqual(checkDecimals(pay, new Map([[USDT.toBase58(), 9]])), { state: "mismatch", mint: USDT.toBase58(), signed: 6, onChain: 9 });
  assert.equal(approveBlock({ ref: { kind: "result", state: "unpaid" }, agent: "registered", decimalsReady: true, signed: "decimals-mismatch" }), "decimals-mismatch");

  const limits: WalletAction = {
    kind: "updateAgentLimits",
    agent,
    limits: { mints: [{ mint: USDT, maxPerPayment: 5_000_000n, dailyCap: 20_000_000n }, { mint: OTHER, maxPerPayment: 5n * 10n ** 9n, dailyCap: 10n ** 10n }], recipients: [], expiresAt: 1_900_000_000n },
  };
  assert.deepEqual(mintsOf(limits).map((m) => m.toBase58()), [USDT.toBase58(), OTHER.toBase58()], "both mints are read, not only the first");
  assert.deepEqual(checkDecimals(limits, new Map([[USDT.toBase58(), 6]])), { state: "loading" }, "the second mint's decimals are needed too");
  assert.deepEqual(checkDecimals(limits, new Map([[USDT.toBase58(), 6], [OTHER.toBase58(), 9]])), { state: "ok" });
});
