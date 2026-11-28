// Decoders for niara_wallet accounts and events (Anchor layout: 8-byte
// discriminator, then Borsh). Discriminators are pinned and checked against the
// IDL in test/accounts.test.ts.
import { PublicKey } from "@solana/web3.js";
import { Reader, equalBytes, fromHex } from "./bytes.ts";

export const DISC = {
  wallet: fromHex("18593b8b519ae85f"),
  agentPolicy: fromHex("94c1da811560c34d"),
  alias: fromHex("af173122714fe5cc"),
  config: fromHex("9b0caae01efacc82"),
  ownerTransfer: fromHex("0779f730404d1ed2"),
  agentTransfer: fromHex("c303708634250ae9"),
  walletCreated: fromHex("9fbdb11ec09de5b3"),
  ownerActionExecuted: fromHex("699a2bc9043f3e31"),
  ixCreateWallet: fromHex("52ac8012a1cf583f"),
  ixExecute: fromHex("82ddf29a0dc1bd1d"),
  /** Anchor's EVENT_IX_TAG_LE: prefix of event-CPI instruction data. */
  eventIxTag: fromHex("e445a52e51cb9a1d"),
} as const;

/** Account sizes (8 + InitSpace): fixed, so they work as getProgramAccounts filters. */
export const SIZE = { wallet: 313, agentPolicy: 578, alias: 109 } as const;

function expectDisc(data: Uint8Array, disc: Uint8Array, name: string): Reader {
  if (data.length < 8 || !equalBytes(data.subarray(0, 8), disc)) throw new Error(`not a ${name} account`);
  const r = new Reader(data);
  r.bytes(8);
  return r;
}

const pk = (r: Reader) => new PublicKey(r.bytes(32));

export interface WalletAccount {
  id: Uint8Array;
  passkeys: { pubkey: Uint8Array; credentialIdHash: Uint8Array }[];
  nonce: bigint;
}

export function decodeWallet(data: Uint8Array): WalletAccount {
  const r = expectDisc(data, DISC.wallet, "Wallet");
  const id = Uint8Array.from(r.bytes(32));
  const passkeys = r.vec((r) => ({ pubkey: Uint8Array.from(r.bytes(33)), credentialIdHash: Uint8Array.from(r.bytes(32)) }));
  return { id, passkeys, nonce: r.u64() };
}

export interface AgentPolicyAccount {
  wallet: PublicKey;
  agent: PublicKey;
  expiresAt: bigint;
  revoked: boolean;
  dayIndex: bigint;
  mints: { mint: PublicKey; maxPerPayment: bigint; dailyCap: bigint; spentToday: bigint }[];
  recipients: PublicKey[];
}

export function decodeAgentPolicy(data: Uint8Array): AgentPolicyAccount {
  const r = expectDisc(data, DISC.agentPolicy, "AgentPolicy");
  return {
    wallet: pk(r),
    agent: pk(r),
    expiresAt: r.i64(),
    revoked: r.bool(),
    dayIndex: r.i64(),
    mints: r.vec((r) => ({ mint: pk(r), maxPerPayment: r.u64(), dailyCap: r.u64(), spentToday: r.u64() })),
    recipients: r.vec(pk),
  };
}

/** What an agent can still spend today for one mint (the counter resets each UTC day). */
export function spentToday(p: AgentPolicyAccount, mintIndex: number, nowSec: number): bigint {
  const today = BigInt(Math.floor(nowSec / 86_400));
  return p.dayIndex === today ? p.mints[mintIndex]!.spentToday : 0n;
}

export interface AliasAccount {
  wallet: PublicKey;
  handle: string;
  rentPayer: PublicKey;
}

export function decodeAlias(data: Uint8Array): AliasAccount {
  const r = expectDisc(data, DISC.alias, "Alias");
  return { wallet: pk(r), handle: r.string(), rentPayer: pk(r) };
}

// ------------------------------------------------------------------ events

export type ProgramEvent =
  | {
      name: "OwnerTransfer";
      wallet: PublicKey;
      mint: PublicKey | null;
      amount: bigint;
      recipient: PublicKey;
      reference: PublicKey | null;
    }
  | {
      name: "AgentTransfer";
      wallet: PublicKey;
      agent: PublicKey;
      mint: PublicKey;
      amount: bigint;
      recipient: PublicKey;
      reference: PublicKey;
      dayIndex: bigint;
      spentToday: bigint;
    }
  | { name: "WalletCreated"; wallet: PublicKey; passkey: Uint8Array }
  | { name: "OwnerActionExecuted"; wallet: PublicKey; nonce: bigint; kind: number };

const optPk = (r: Reader) => (r.u8() === 1 ? pk(r) : null);

/** Decodes `disc || borsh(event)`; null for events the app does not show. */
export function decodeEvent(data: Uint8Array): ProgramEvent | null {
  if (data.length < 8) return null;
  const d = data.subarray(0, 8);
  const r = new Reader(data);
  r.bytes(8);
  try {
    if (equalBytes(d, DISC.ownerTransfer)) {
      return { name: "OwnerTransfer", wallet: pk(r), mint: optPk(r), amount: r.u64(), recipient: pk(r), reference: optPk(r) };
    }
    if (equalBytes(d, DISC.agentTransfer)) {
      return {
        name: "AgentTransfer",
        wallet: pk(r),
        agent: pk(r),
        mint: pk(r),
        amount: r.u64(),
        recipient: pk(r),
        reference: pk(r),
        dayIndex: r.i64(),
        spentToday: r.u64(),
      };
    }
    if (equalBytes(d, DISC.walletCreated)) return { name: "WalletCreated", wallet: pk(r), passkey: Uint8Array.from(r.bytes(33)) };
    if (equalBytes(d, DISC.ownerActionExecuted)) {
      return { name: "OwnerActionExecuted", wallet: pk(r), nonce: r.u64(), kind: r.u8() };
    }
  } catch {
    return null;
  }
  return null;
}

/** WalletAction variant index -> name (programs/niara_wallet/src/actions.rs order). */
export const ACTION_KINDS = [
  "transferSol",
  "transferToken",
  "approve",
  "revoke",
  "addPasskey",
  "removePasskey",
  "addAgent",
  "updateAgentLimits",
  "revokeAgent",
  "registerAlias",
  "releaseAlias",
] as const;
export type ActionKindName = (typeof ACTION_KINDS)[number];

/** Owner actions where the fee payer (the relayer) pays rent for a new account. */
export const RENT_PAYING_KINDS: readonly number[] = [ACTION_KINDS.indexOf("addAgent"), ACTION_KINDS.indexOf("registerAlias")];
