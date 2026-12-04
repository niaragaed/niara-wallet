// Token delegations to Niara settlement authorities (spec §4, D3): the wallet's delegation
// records on-chain, what each one still allows, and the permissionless expiry crank.
//
// A delegate spends through the token program directly: the wallet's daily allowance and agent
// limits do not apply to it. The program only accepts the settlement authorities compiled into it
// (client SETTLEMENT_AUTHORITIES), an amount, and an expiry at most 30 days away; granting needs
// the wallet's approval threshold, revoking one device. SPL delegation has no expiry of its own,
// so after `expiresAt` anyone may call expire_delegation, which revokes the delegate and closes
// the record (its rent back to whoever paid it).
import type { PublicKey } from "@solana/web3.js";
import { DISC, SIZE } from "./accounts.ts";
import { base58Encode } from "./bytes.ts";
import { PROGRAM_ID, decodeDelegationAccount, settlementAuthority, type DelegationAccount, type SettlementAuthority } from "./niara.ts";
import { decodeTokenAccount } from "./spl.ts";

/** The part of web3.js `Connection` this needs (tests pass a fake). */
export interface DelegationReader {
  getProgramAccounts(
    program: PublicKey,
    config: { filters: ({ dataSize: number } | { memcmp: { offset: number; bytes: string } })[] },
  ): Promise<readonly { pubkey: PublicKey; account: { data: Uint8Array } }[]>;
  getAccountInfo(key: PublicKey): Promise<{ owner: PublicKey; data: Uint8Array } | null>;
}

/**
 * - active: the delegate may spend up to `left` until `expiresAt`;
 * - expired: the expiry passed but the delegate is still set on-chain until someone runs the crank;
 * - ended: the delegation is already gone (spent in full, replaced, or the token account closed);
 *   only the record is left, and the crank closes it.
 */
export type DelegationStatus = "active" | "expired" | "ended";

export interface WalletDelegation {
  address: PublicKey;
  record: DelegationAccount;
  /** The allowlisted authority, or null if the program's list changed since it was granted. */
  authority: SettlementAuthority | null;
  status: DelegationStatus;
  /** What the delegate can still take (the token account's delegated amount), 0 when not active. */
  left: bigint;
  /** The token account's owning program (for the revoke and the crank). */
  tokenProgram: PublicKey | null;
}

/** Offset of `wallet` in a Delegation account: discriminator (8) + version (1). */
const WALLET_OFFSET = 9;

export function delegationStatus(
  record: Pick<DelegationAccount, "delegate" | "expiresAt">,
  token: { delegate: PublicKey | null; delegatedAmount: bigint } | null,
  nowSec: number,
): { status: DelegationStatus; left: bigint } {
  const delegated = !!token && !!token.delegate && token.delegate.equals(record.delegate) && token.delegatedAmount > 0n;
  if (!delegated) return { status: "ended", left: 0n };
  if (nowSec > record.expiresAt) return { status: "expired", left: 0n };
  return { status: "active", left: token!.delegatedAmount };
}

/** Every delegation record of `wallet`, with its live state. */
export async function fetchDelegations(chain: DelegationReader, wallet: PublicKey, chainTag: string, nowSec: number): Promise<WalletDelegation[]> {
  const accs = await chain.getProgramAccounts(PROGRAM_ID, {
    filters: [
      { dataSize: SIZE.delegation },
      { memcmp: { offset: 0, bytes: base58Encode(DISC.delegation) } },
      { memcmp: { offset: WALLET_OFFSET, bytes: wallet.toBase58() } },
    ],
  });
  const out: WalletDelegation[] = [];
  for (const a of accs) {
    let record: DelegationAccount;
    try {
      record = decodeDelegationAccount(a.account.data);
    } catch {
      continue;
    }
    if (!record.wallet.equals(wallet)) continue;
    const info = await chain.getAccountInfo(record.tokenAccount);
    let token: { delegate: PublicKey | null; delegatedAmount: bigint } | null = null;
    try {
      token = info ? decodeTokenAccount(info.data) : null;
    } catch {
      token = null;
    }
    const { status, left } = delegationStatus(record, token, nowSec);
    out.push({
      address: a.pubkey,
      record,
      authority: settlementAuthority(chainTag, record.delegate),
      status,
      left,
      tokenProgram: info ? info.owner : null,
    });
  }
  return out.sort((x, y) => x.record.expiresAt - y.record.expiresAt);
}
