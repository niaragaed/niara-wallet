import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, type PublicKey } from "@solana/web3.js";
import type { AgentPolicyAccount } from "../../app/src/lib/accounts.ts";
import { checkAgentPayment } from "../src/policy.ts";

const key = () => Keypair.generate().publicKey;
const MINT = key();
const OTHER_MINT = key();
const ALICE = key();
const BOB = key();
const NOW = 1_800_000_000; // a UTC day boundary is not involved unless a test says so
const DAY = BigInt(Math.floor(NOW / 86_400));

function policy(over: Partial<AgentPolicyAccount> = {}, mint: Partial<AgentPolicyAccount["mints"][number]> = {}): AgentPolicyAccount {
  return {
    wallet: key(),
    agent: key(),
    expiresAt: BigInt(NOW + 86_400),
    revoked: false,
    dayIndex: DAY,
    mints: [{ mint: MINT, maxPerPayment: 10_000_000n, dailyCap: 25_000_000n, spentToday: 0n, ...mint }],
    recipients: [],
    ...over,
  };
}
const pay = (policyArg: AgentPolicyAccount | null, amount: bigint, extra: { mint?: PublicKey; recipient?: PublicKey; nowSec?: number } = {}) =>
  checkAgentPayment({ policy: policyArg, nowSec: extra.nowSec ?? NOW, mint: extra.mint ?? MINT, recipient: extra.recipient ?? ALICE, amount });

test("within limits is allowed, and reports what is left of the day", () => {
  const d = pay(policy({}, { spentToday: 5_000_000n }), 8_000_000n);
  assert.deepEqual(d, { verdict: "allowed", remainingTodayAfter: 12_000_000n });
});

test("exactly the per-payment max and exactly the daily cap are allowed", () => {
  assert.equal(pay(policy(), 10_000_000n).verdict, "allowed");
  assert.equal(pay(policy({}, { maxPerPayment: 30_000_000n, spentToday: 5_000_000n }), 20_000_000n).verdict, "allowed");
});

test("over the per-payment max needs approval", () => {
  const d = pay(policy(), 10_000_001n);
  assert.ok(d.verdict === "needs-approval" && d.reasons.join() === "over-per-payment");
});

test("over the daily cap needs approval, counting what was spent today", () => {
  const d = pay(policy({}, { spentToday: 20_000_000n }), 6_000_000n);
  assert.ok(d.verdict === "needs-approval" && d.reasons.join() === "over-daily-cap");
});

test("the daily counter of a previous UTC day does not count", () => {
  const stale = policy({ dayIndex: DAY - 1n }, { spentToday: 25_000_000n });
  assert.equal(pay(stale, 10_000_000n).verdict, "allowed");
});

test("a mint the policy does not list needs approval", () => {
  const d = pay(policy(), 1n, { mint: OTHER_MINT });
  assert.ok(d.verdict === "needs-approval" && d.reasons.join() === "mint-not-allowed");
});

test("an allowlist excludes other recipients; an empty one allows anyone", () => {
  const listed = policy({ recipients: [ALICE] });
  assert.equal(pay(listed, 1n, { recipient: ALICE }).verdict, "allowed");
  const d = pay(listed, 1n, { recipient: BOB });
  assert.ok(d.verdict === "needs-approval" && d.reasons.join() === "recipient-not-allowed");
  assert.equal(pay(policy(), 1n, { recipient: BOB }).verdict, "allowed");
});

test("every violated limit is reported", () => {
  const d = pay(policy({ recipients: [ALICE] }, { spentToday: 20_000_000n }), 30_000_000n, { recipient: BOB });
  assert.ok(d.verdict === "needs-approval");
  assert.deepEqual(d.reasons, ["recipient-not-allowed", "over-per-payment", "over-daily-cap"]);
});

test("revoked, expired, unknown agents and zero amounts are refused, never sent for approval", () => {
  const refused = (d: ReturnType<typeof pay>) => (d.verdict === "refused" ? d.reason : d.verdict);
  assert.equal(refused(pay(policy({ revoked: true }), 1n)), "revoked");
  assert.equal(refused(pay(policy({ expiresAt: BigInt(NOW - 1) }), 1n)), "expired");
  assert.equal(refused(pay(null, 1n)), "no-policy");
  assert.equal(refused(pay(policy(), 0n)), "zero-amount");
  // Revoked wins over an over-limit amount: no approval link for a revoked agent.
  assert.equal(refused(pay(policy({ revoked: true }), 999_000_000n)), "revoked");
});

test("expiry is inclusive like the program (now <= expiresAt)", () => {
  assert.equal(pay(policy({ expiresAt: BigInt(NOW) }), 1n).verdict, "allowed");
  assert.equal(pay(policy({ expiresAt: BigInt(NOW - 1) }), 1n).verdict, "refused");
});

test("a huge amount does not overflow the checks", () => {
  const d = pay(policy(), (1n << 64n) - 1n);
  assert.equal(d.verdict, "needs-approval");
});
