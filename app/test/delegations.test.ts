// Token delegations (spec §4, D3) and the device history reader rule (spec §7): pure parts and
// the readers against a fake chain.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import { DISC, SIZE, decodeDeviceHistory, deviceAt, type DeviceHistoryEntry } from "../src/lib/accounts.ts";
import { base58Encode, concat } from "../src/lib/bytes.ts";
import { delegationStatus, fetchDelegations, type DelegationReader } from "../src/lib/delegations.ts";
import { decodeCosign, encodeCosign } from "../src/lib/cosign.ts";
import {
  DEVNET_CHAIN_TAG,
  MAX_DELEGATION_SEC,
  PROGRAM_ID,
  delegationPda,
  encodeAction,
  requiredApprovals,
  settlementAuthorities,
  settlementAuthority,
  type WalletAction,
} from "../src/lib/niara.ts";
import { TOKEN_PROGRAM_ID } from "../src/lib/config.ts";

const EXCHANGE = new PublicKey("84kn8YgJXxTVSRkBuNXLtxmeHDUiBMSSVzfgqzGmuu8U");
const wallet = Keypair.generate().publicKey;
const mint = Keypair.generate().publicKey;
const token = Keypair.generate().publicKey;
const relayer = Keypair.generate().publicKey;
const NOW = 1_800_000_000;

const u32 = (n: number) => Uint8Array.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24]);
const i64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigInt64(0, n, true);
  return b;
};

function delegationData(p: { delegate?: PublicKey; expiresAt: number; owner?: PublicKey }) {
  return concat(
    DISC.delegation,
    Uint8Array.of(1),
    (p.owner ?? wallet).toBytes(),
    token.toBytes(),
    mint.toBytes(),
    (p.delegate ?? EXCHANGE).toBytes(),
    i64(500n),
    i64(BigInt(p.expiresAt)),
    i64(BigInt(NOW - 100)),
    relayer.toBytes(),
    Uint8Array.of(254),
  );
}

/** Token account base layout with an optional delegate. */
function tokenData(delegate: PublicKey | null, delegated: bigint) {
  return concat(
    mint.toBytes(),
    wallet.toBytes(),
    i64(1_000n),
    u32(delegate ? 1 : 0),
    (delegate ?? PublicKey.default).toBytes(),
    Uint8Array.of(1),
    new Uint8Array(12),
    i64(delegated),
    new Uint8Array(36),
  );
}

test("the allowlist is per cluster and matches the program's (devnet: the Exchange vault authority)", () => {
  assert.deepEqual(
    settlementAuthorities(DEVNET_CHAIN_TAG).map((a) => a.address.toBase58()),
    [EXCHANGE.toBase58()],
  );
  assert.equal(settlementAuthorities("solana:mainnet").length, 0);
  assert.equal(settlementAuthority(DEVNET_CHAIN_TAG, EXCHANGE)?.service, "exchange");
  assert.equal(settlementAuthority(DEVNET_CHAIN_TAG, Keypair.generate().publicKey), null);
  assert.equal(MAX_DELEGATION_SEC, 30 * 86_400, "DL2 proposal, the program's MAX_DELEGATION_SECS");
});

test("approveDelegation: variant 16, protected (threshold), round-trips through a cosign link", () => {
  const a: WalletAction = { kind: "approveDelegation", tokenAccount: token, delegate: EXCHANGE, amount: 5_000_000n, decimals: 6, expiresAt: BigInt(NOW + 86_400) };
  const bytes = encodeAction(a);
  assert.equal(bytes[0], 16);
  assert.equal(bytes.length, 1 + 32 + 32 + 8 + 1 + 8);
  // DL3 proposal: a delegation is never paid from the daily allowance; granting always needs the threshold.
  const policy = { passkeys: 2, approvalThreshold: 2, dayIndex: 0n, solDailyAllowance: 0n, solSpentToday: 0n, allowances: [{ mint, amount: 10n ** 12n, spentToday: 0n }] };
  assert.equal(requiredApprovals(policy, a), 2);
  assert.equal(requiredApprovals(policy, { kind: "revoke", tokenAccount: token }), 1);
  const link = encodeCosign({ wallet, action: a, nonce: 1n, expiresAt: BigInt(NOW + 300), accounts: { mint, tokenProgram: TOKEN_PROGRAM_ID }, approvals: [], note: "" });
  const back = decodeCosign(link);
  assert.deepEqual(encodeAction(back.action), bytes);
  assert.ok(back.accounts.mint?.equals(mint));
});

test("delegation status: active while delegated and before expiry, expired after, ended once gone", () => {
  const rec = { delegate: EXCHANGE, expiresAt: NOW + 10 };
  assert.deepEqual(delegationStatus(rec, { delegate: EXCHANGE, delegatedAmount: 7n }, NOW), { status: "active", left: 7n });
  assert.deepEqual(delegationStatus(rec, { delegate: EXCHANGE, delegatedAmount: 7n }, NOW + 10), { status: "active", left: 7n });
  assert.deepEqual(delegationStatus(rec, { delegate: EXCHANGE, delegatedAmount: 7n }, NOW + 11), { status: "expired", left: 0n });
  assert.equal(delegationStatus(rec, { delegate: EXCHANGE, delegatedAmount: 0n }, NOW).status, "ended");
  assert.equal(delegationStatus(rec, { delegate: Keypair.generate().publicKey, delegatedAmount: 7n }, NOW).status, "ended");
  assert.equal(delegationStatus(rec, { delegate: null, delegatedAmount: 0n }, NOW).status, "ended");
  assert.equal(delegationStatus(rec, null, NOW).status, "ended");
});

test("fetchDelegations: filtered getProgramAccounts, live token state, other wallets' records skipped", async () => {
  const mine = delegationPda(wallet, mint, EXCHANGE);
  const seen: unknown[] = [];
  const reader: DelegationReader = {
    async getProgramAccounts(program, config) {
      assert.ok(program.equals(PROGRAM_ID));
      seen.push(config.filters);
      return [
        { pubkey: mine, account: { data: delegationData({ expiresAt: NOW + 3600 }) } },
        { pubkey: Keypair.generate().publicKey, account: { data: delegationData({ expiresAt: NOW, owner: Keypair.generate().publicKey }) } },
        { pubkey: Keypair.generate().publicKey, account: { data: new Uint8Array(SIZE.delegation) } },
      ];
    },
    async getAccountInfo(key) {
      return key.equals(token) ? { owner: TOKEN_PROGRAM_ID, data: tokenData(EXCHANGE, 400n) } : null;
    },
  };
  const list = await fetchDelegations(reader, wallet, DEVNET_CHAIN_TAG, NOW);
  assert.deepEqual(seen[0], [
    { dataSize: SIZE.delegation },
    { memcmp: { offset: 0, bytes: base58Encode(DISC.delegation) } },
    { memcmp: { offset: 9, bytes: wallet.toBase58() } },
  ]);
  assert.equal(list.length, 1);
  assert.ok(list[0]!.address.equals(mine));
  assert.equal(list[0]!.status, "active");
  assert.equal(list[0]!.left, 400n);
  assert.equal(list[0]!.authority?.service, "exchange");
  assert.ok(list[0]!.tokenProgram?.equals(TOKEN_PROGRAM_ID));
  assert.ok(list[0]!.record.rentPayer.equals(relayer));
  assert.equal(SIZE.delegation, delegationData({ expiresAt: 0 }).length);
});

// ------------------------------------------------------------------ device history

const A = Uint8Array.from([2, ...new Uint8Array(32).fill(1)]);
const B = Uint8Array.from([3, ...new Uint8Array(32).fill(2)]);
const e = (pubkey: Uint8Array, addedAt: number, removedAt: number): DeviceHistoryEntry => ({ pubkey, addedAt, removedAt });

test("deviceAt: the reader rule of spec §7", () => {
  // No history: only the current keys count.
  assert.equal(deviceAt([A], null, A, NOW), null);
  assert.equal(deviceAt([A], null, B, NOW), "unknown");
  // A on the wallet before the history existed (addedAt 0), B added at NOW and removed at NOW + 100.
  const h = [e(A, 0, 0), e(B, NOW, NOW + 100)];
  assert.equal(deviceAt([A], h, A, 1), null);
  assert.equal(deviceAt([A], h, B, NOW), null);
  assert.equal(deviceAt([A], h, B, NOW + 99), null);
  assert.equal(deviceAt([A], h, B, NOW + 100), "removed", "a record claiming a time at or after removed_at");
  assert.equal(deviceAt([A], h, B, NOW + 10_000), "removed");
  assert.equal(deviceAt([A], h, B, NOW - 1), "not-yet-added");
  // Removed, then added again: covered by either entry, refused in the gap.
  const again = [...h, e(B, NOW + 500, 0)];
  assert.equal(deviceAt([A, B], again, B, NOW + 50), null);
  assert.equal(deviceAt([A, B], again, B, NOW + 600), null);
  assert.equal(deviceAt([A, B], again, B, NOW + 300), "removed");
  // A key on the wallet that the history does not list was there before it (time unknown).
  assert.equal(deviceAt([A, B], [e(A, 0, 0)], B, 1), null);
});

test("decodeDeviceHistory reads the program's layout", () => {
  const entry = (k: Uint8Array, a: number, r: number) => concat(k, i64(BigInt(a)), i64(BigInt(r)));
  const data = concat(DISC.deviceHistory, Uint8Array.of(1), wallet.toBytes(), Uint8Array.of(253), u32(2), entry(A, 0, 0), entry(B, NOW, NOW + 5));
  assert.equal(data.length, 8 + 1 + 32 + 1 + 4 + 2 * 49);
  const h = decodeDeviceHistory(data);
  assert.ok(h.wallet.equals(wallet));
  assert.deepEqual(h.devices, [e(A, 0, 0), e(B, NOW, NOW + 5)]);
  assert.throws(() => decodeDeviceHistory(concat(DISC.wallet, data.subarray(8))));
});
