import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { ApprovalError, decodeProposal, encodeProposal, type Proposal } from "../src/lib/approval.ts";
import { fromBase64Url, toBase64Url } from "../src/lib/bytes.ts";
import { defaultCurrency } from "../src/lib/currencies.ts";
const USDT_MINT = defaultCurrency().mint;

const agent = Keypair.generate();
const wallet = Keypair.generate().publicKey;
const now = 1_795_800_000;

const proposal: Proposal = {
  wallet,
  agent: agent.publicKey,
  action: { kind: "transferToken", mint: USDT_MINT, recipient: Keypair.generate().publicKey, amount: 25_000_000n, decimals: 6, reference: null },
  expiresAt: BigInt(now + 3600),
  note: "Monthly hosting bill",
};

test("round trip: the agent signs, the page verifies", () => {
  const a = encodeProposal(proposal, agent.secretKey);
  const p = decodeProposal(a, now);
  assert.ok(p.agent.equals(agent.publicKey));
  assert.ok(p.wallet.equals(wallet));
  assert.equal(p.note, proposal.note);
  assert.equal(p.action.kind, "transferToken");
  if (p.action.kind === "transferToken") assert.equal(p.action.amount, 25_000_000n);
});

test("tampering with any field breaks the agent signature", () => {
  const a = encodeProposal(proposal, agent.secretKey);
  const json = JSON.parse(new TextDecoder().decode(fromBase64Url(a)));
  for (const mutate of [
    (j: typeof json) => (j.action.amount = "99000000"),
    (j: typeof json) => (j.action.recipient = Keypair.generate().publicKey.toBase58()),
    (j: typeof json) => (j.note = "something else"),
    (j: typeof json) => (j.expiresAt = String(now + 999_999)),
    (j: typeof json) => (j.agent = Keypair.generate().publicKey.toBase58()),
  ]) {
    const copy = structuredClone(json);
    mutate(copy);
    const tampered = toBase64Url(new TextEncoder().encode(JSON.stringify(copy)));
    assert.throws(() => decodeProposal(tampered, now), ApprovalError);
  }
});

test("expired links and foreign agent changes are refused", () => {
  assert.throws(() => decodeProposal(encodeProposal(proposal, agent.secretKey), now + 7200), /expired/);
  const other = Keypair.generate().publicKey;
  assert.throws(
    () =>
      encodeProposal(
        { ...proposal, action: { kind: "updateAgentLimits", agent: other, limits: { mints: [], recipients: [], expiresAt: 0n } } },
        agent.secretKey,
      ),
    /own limits/,
  );
  assert.throws(() => encodeProposal(proposal, Keypair.generate().secretKey), /does not match/);
});

test("only payments and the agent's own limits can be requested", () => {
  const json = {
    v: 1,
    wallet: wallet.toBase58(),
    agent: agent.publicKey.toBase58(),
    action: { kind: "addPasskey", passkey: "x" },
    expiresAt: String(now + 60),
    sig: "AA",
  };
  const a = toBase64Url(new TextEncoder().encode(JSON.stringify(json)));
  assert.throws(() => decodeProposal(a, now), /cannot be requested/);
  assert.throws(() => decodeProposal("not-base64!", now), ApprovalError);
});
