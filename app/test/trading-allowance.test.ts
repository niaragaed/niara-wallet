// E4b task B: the trading allowance over ApproveDelegation (lib/trading-allowance.ts) and its copy.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import type { WalletDelegation } from "../src/lib/delegations.ts";
import { en } from "../src/lib/i18n/en.ts";
import { pt } from "../src/lib/i18n/pt.ts";
import { DEVNET_CHAIN_TAG, MAX_DELEGATION_SEC, encodeAction, requiredApprovals, type ApprovalPolicy } from "../src/lib/niara.ts";
import {
  ALLOWANCE_DEFAULT_DAYS,
  ALLOWANCE_MAX_DAYS,
  EXPIRY_MARGIN_SEC,
  RENEW_WINDOW_SEC,
  allowanceExpiresAt,
  allowancesToRenew,
  exchangeDelegate,
  needsRenewal,
  parseAllowanceDays,
  tradingAllowances,
} from "../src/lib/trading-allowance.ts";

const EXCHANGE_VAULT = "84kn8YgJXxTVSRkBuNXLtxmeHDUiBMSSVzfgqzGmuu8U";
const NOW = 1_800_000_000;

test("the delegate is the cluster's compiled Exchange vault authority; no other cluster has one", () => {
  assert.equal(exchangeDelegate(DEVNET_CHAIN_TAG)?.address.toBase58(), EXCHANGE_VAULT);
  assert.equal(exchangeDelegate(DEVNET_CHAIN_TAG)?.service, "exchange");
  assert.equal(exchangeDelegate("solana:mainnet"), null);
});

test("expiry: 7 days by default, 30 at most (DL2), always inside the program's bound", () => {
  assert.equal(ALLOWANCE_DEFAULT_DAYS, 7);
  assert.equal(ALLOWANCE_MAX_DAYS, 30);
  assert.equal(ALLOWANCE_MAX_DAYS * 86_400, MAX_DELEGATION_SEC);
  assert.equal(parseAllowanceDays("7"), 7);
  assert.equal(parseAllowanceDays(" 30 "), 30);
  assert.equal(parseAllowanceDays("1"), 1);
  for (const bad of ["0", "31", "", "7.5", "-1", "1e1", "abc", "007"]) assert.equal(parseAllowanceDays(bad), null, bad);
  assert.equal(allowanceExpiresAt(NOW, 7), BigInt(NOW + 7 * 86_400 - EXPIRY_MARGIN_SEC));
  // The program requires now < expires_at <= now + 30 days when the transaction lands.
  const max = allowanceExpiresAt(NOW, 30);
  assert.ok(max > BigInt(NOW) && max <= BigInt(NOW + MAX_DELEGATION_SEC));
});

test("renewal is offered from 48 hours before the expiry, and after it", () => {
  assert.equal(RENEW_WINDOW_SEC, 48 * 3600);
  assert.equal(needsRenewal(NOW + 49 * 3600, NOW), false);
  assert.equal(needsRenewal(NOW + 48 * 3600, NOW), true);
  assert.equal(needsRenewal(NOW + 60, NOW), true);
  assert.equal(needsRenewal(NOW - 60, NOW), true);
});

function delegation(delegate: string, mint: PublicKey, expiresAt: number, status: WalletDelegation["status"]): WalletDelegation {
  const k = () => Keypair.generate().publicKey;
  return {
    address: k(),
    record: { version: 1, wallet: k(), tokenAccount: k(), mint, delegate: new PublicKey(delegate), amount: 10_000_000n, expiresAt, approvedAt: NOW - 86_400, rentPayer: k(), bump: 255 },
    authority: null,
    status,
    left: status === "active" ? 10_000_000n : 0n,
    tokenProgram: k(),
  };
}

test("the list and the renewal banner keep only the Exchange's allowances still set on-chain", () => {
  const vault = new PublicKey(EXCHANGE_VAULT);
  const other = Keypair.generate().publicKey.toBase58();
  const [m1, m2, m3, m4] = [0, 1, 2, 3].map(() => Keypair.generate().publicKey) as [PublicKey, PublicKey, PublicKey, PublicKey];
  const far = delegation(EXCHANGE_VAULT, m1, NOW + 10 * 86_400, "active");
  const soon = delegation(EXCHANGE_VAULT, m2, NOW + 3600, "active");
  const expired = delegation(EXCHANGE_VAULT, m3, NOW - 3600, "expired");
  const ended = delegation(EXCHANGE_VAULT, m4, NOW - 3600, "ended");
  const notExchange = delegation(other, m1, NOW + 3600, "active");
  const list = [far, soon, expired, ended, notExchange];
  assert.deepEqual(tradingAllowances(list, vault), [expired, ended, soon, far], "soonest expiry first, Exchange only");
  assert.deepEqual(allowancesToRenew(list, vault, NOW), [expired, soon]);
});

test("the warning: the founder's PT text word for word, and its EN translation; DL3 stated in both", () => {
  assert.equal(
    pt.allowance.warning,
    "a Exchange pode liquidar qualquer quantia até o valor concedido, a qualquer preço, até o programa conferir cada ordem assinada",
  );
  assert.equal(en.allowance.warning, "the Exchange can settle any amount up to the amount granted, at any price, until the program checks each signed order");
  assert.match(pt.allowance.outsideLimits, /fora do seu limite diário/);
  assert.match(en.allowance.outsideLimits, /outside your daily allowance/);
  assert.equal(pt.allowance.title, "Allowance de negociação");
  assert.equal(en.allowance.title, "Trading allowance");
  // The confirmation before the passkey signs repeats the warning.
  assert.match(en.allowance.confirm("US$ 8.00 USDT", "x"), /US\$ 8\.00 USDT.*any amount up to the amount granted, at any price/);
  assert.match(pt.allowance.confirm("US$ 8,00 USDT", "x"), /US\$ 8,00 USDT.*qualquer quantia até o valor concedido, a qualquer preço/);
});

test("granting an allowance needs the wallet's threshold; revoking it needs one device", () => {
  const policy: ApprovalPolicy = { passkeys: 2, approvalThreshold: 2, dayIndex: 0n, solDailyAllowance: 0n, solSpentToday: 0n, allowances: [] };
  const grant = {
    kind: "approveDelegation" as const,
    tokenAccount: Keypair.generate().publicKey,
    delegate: new PublicKey(EXCHANGE_VAULT),
    amount: 8_000_000n,
    decimals: 6,
    expiresAt: allowanceExpiresAt(NOW, ALLOWANCE_DEFAULT_DAYS),
  };
  assert.ok(encodeAction(grant).length > 0);
  assert.equal(requiredApprovals(policy, grant, NOW), 2);
  assert.equal(requiredApprovals(policy, { kind: "revoke", tokenAccount: grant.tokenAccount }, NOW), 1);
});
