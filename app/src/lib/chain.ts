// Browser-side chain reads (through the same-origin /api/rpc proxy) and the relayer client.
import {
  Connection,
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
  type TransactionInstruction,
} from "@solana/web3.js";
import { chargeCurrencies, readMintMeta, type Currency, type CurrencyCode } from "./currencies.ts";
import { retryingFetch } from "./rpc/backoff.ts";
import { dedupingFetch } from "./rpc/dedupe-fetch.ts";
import { createMemo } from "./rpc/memo.ts";
import { notifyWalletChanged } from "./rpc/refresh.ts";
import {
  DISC,
  SIZE,
  isWalletSize,
  decodeAgentPolicy,
  decodeAlias,
  decodeWallet,
  type AgentPolicyAccount,
  type AliasAccount,
  type WalletAccount,
} from "./accounts.ts";
import { Reader, base58Encode, equalBytes } from "./bytes.ts";
import { associatedTokenAddress, decodeTokenAccount } from "./spl.ts";
import { PROGRAM_ID, aliasPda, configPda, normalizeHandle } from "./niara.ts";
import type { ConfigRelyingParty } from "./config.ts";
import { toWire, type RelayResponse } from "./wire.ts";

/** Same-origin proxy to the server's private RPC. The browser never talks to an RPC node directly. */
export const RPC_PROXY_PATH = "/api/rpc";

let conn: Connection | null = null;
export function connection(): Connection {
  // web3.js needs an absolute URL. No WebSocket is ever opened: confirmation polls (see confirm()).
  conn ??= new Connection(`${window.location.origin}${RPC_PROXY_PATH}`, {
    commitment: "confirmed",
    disableRetryOnRateLimit: true,
    fetch: dedupingFetch(retryingFetch(fetch.bind(globalThis))),
  });
  return conn;
}

/** Offset of `unix_timestamp` in the Clock sysvar: after slot, epoch_start_timestamp, epoch and leader_schedule_epoch (8 bytes each). */
const CLOCK_UNIX_TIMESTAMP_OFFSET = 32;

/** The Clock sysvar's `unix_timestamp`, in seconds. */
export function clockUnixTimestamp(data: Uint8Array): number {
  if (data.length < CLOCK_UNIX_TIMESTAMP_OFFSET + 8) throw new Error("not a Clock sysvar");
  return Number(new DataView(data.buffer, data.byteOffset, data.byteLength).getBigInt64(CLOCK_UNIX_TIMESTAMP_OFFSET, true));
}

/** The chain's time, in seconds (the Clock sysvar): the clock the program checks an expiry against. */
export async function chainNowSec(): Promise<number> {
  const info = await connection().getAccountInfo(SYSVAR_CLOCK_PUBKEY, "confirmed");
  if (!info) throw new Error("the chain clock could not be read");
  return clockUnixTimestamp(info.data);
}

/**
 * Where to count an expiry from when the program bounds it from above (a charges session: at most
 * 12 hours; a delegation: at most 30 days, both by the CHAIN's clock): the earlier of the chain's
 * time and this device's. The two can be far apart: a device set fast, or a cluster whose slots run
 * slow (its clock then trails real time, by up to many minutes). Counting from the chain keeps the
 * program's bound (the transaction lands after this read, at a later or equal chain time); never
 * counting past this device's time keeps the off-chain checks that the device's own writes fall
 * inside the session (charge-verify.ts withinDelegation).
 */
export function expiryBaseSec(chainSec: number, deviceSec: number): number {
  return Math.min(chainSec, deviceSec);
}

/** Brief caches for the reads the home page repeats (balances, alias lookups). */
const BALANCES_TTL_MS = 5_000;
const ALIAS_TTL_MS = 30_000;
const memo = createMemo();
/** Forget cached balances and aliases: after a transaction, or when the user asks to refresh. */
export function invalidateChainCache(): void {
  memo.clear();
}

/**
 * The wallet account. Owner actions read it at "processed" (owner.ts): the newest nonce the node
 * has, so an action of another device that has just landed is already counted.
 */
export async function fetchWallet(wallet: PublicKey, commitment: "processed" | "confirmed" = "confirmed", minContextSlot?: number): Promise<WalletAccount | null> {
  let info;
  for (let i = 1; ; i++) {
    try {
      info = await connection().getAccountInfo(wallet, minContextSlot === undefined ? commitment : { commitment, minContextSlot });
      break;
    } catch (e) {
      // A node behind the slot the relayer read at (-32016): ask again shortly, a few times.
      const behind = (e as { code?: unknown }).code === -32016 || /minimum context slot/i.test(e instanceof Error ? e.message : "");
      if (!behind || i >= 12) throw e;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  if (!info || !info.owner.equals(PROGRAM_ID)) return null;
  try {
    return decodeWallet(info.data);
  } catch {
    return null;
  }
}

let config: Promise<{ chainTag: string; origins: string[]; relyingParties: ConfigRelyingParty[] }> | null = null;
/** The program's config: the chain tag every owner challenge commits to, and the relying parties (in on-chain order). */
export function configInfo(): Promise<{ chainTag: string; origins: string[]; relyingParties: ConfigRelyingParty[] }> {
  config ??= connection()
    .getAccountInfo(configPda())
    .then((info) => {
      if (!info || !info.owner.equals(PROGRAM_ID) || !equalBytes(info.data.subarray(0, 8), DISC.config)) throw new Error("config not found");
      const r = new Reader(info.data);
      r.bytes(8 + 32); // discriminator, admin
      const chainTag = r.string();
      const relyingParties = r.vec((r) => {
        const rpIdHash = Uint8Array.from(r.bytes(32));
        return { rpIdHash, origin: r.string() };
      });
      return { chainTag, origins: relyingParties.map((p) => p.origin), relyingParties };
    })
    .catch((e) => {
      config = null;
      throw e;
    });
  return config;
}

/** The config's relying party origins, in on-chain order (compact clientDataJSON uses their index). */
export async function configOrigins(): Promise<string[]> {
  return (await configInfo()).origins;
}

export interface TokenMeta {
  mint: PublicKey;
  decimals: number;
  tokenProgram: PublicKey;
}

const mintCache = new Map<string, TokenMeta>();
export async function fetchMint(mint: PublicKey): Promise<TokenMeta> {
  const cached = mintCache.get(mint.toBase58());
  if (cached) return cached;
  // Decimals and the token program (the mint account's owner) come from the chain, never assumed.
  const meta = await readMintMeta(connection(), mint);
  mintCache.set(mint.toBase58(), meta);
  return meta;
}

/** One allowlisted charge currency's balance in a wallet. */
export interface TokenBalance {
  currency: Currency;
  meta: TokenMeta;
  /** The wallet's associated token account for this mint (and its token program). */
  account: PublicKey;
  /** null: the account does not exist yet. */
  amount: bigint | null;
}

export interface Balances {
  lamports: bigint;
  /** Lamports the wallet must keep to stay rent-exempt. */
  rentReserve: bigint;
  /** Every allowlisted currency (currencies.ts), in display order: USDT and USDC first. */
  tokens: TokenBalance[];
}

/** The balance of `code` in `b`, or undefined when that currency is not allowlisted here. */
export function balanceOf(b: Balances, code: Currency["code"]): TokenBalance | undefined {
  return b.tokens.find((x) => x.currency.code === code);
}

/** `fresh`: bypass the short cache (re-reads right after a confirmation, and the incoming-payment poll). */
export function fetchBalances(wallet: PublicKey, fresh = false): Promise<Balances> {
  if (fresh) return readBalances(wallet);
  return memo.run(`balances:${wallet.toBase58()}`, BALANCES_TTL_MS, () => readBalances(wallet));
}

async function readBalances(wallet: PublicKey): Promise<Balances> {
  const currencies = chargeCurrencies();
  const metas = await Promise.all(currencies.map((cur) => fetchMint(cur.mint)));
  const accounts = metas.map((m) => associatedTokenAddress(wallet, m.mint, m.tokenProgram));
  const c = connection();
  const infos = await c.getMultipleAccountsInfo([wallet, ...accounts]);
  const [w, ...ts] = infos;
  // The rent of the wallet's size today: when an owner action grows it (an older layout), the relayer
  // adds the extra rent, so the spendable SOL does not change.
  const reserve = await c.getMinimumBalanceForRentExemption(w?.data.length ?? SIZE.wallet);
  return {
    lamports: BigInt(w?.lamports ?? 0),
    rentReserve: BigInt(reserve),
    tokens: currencies.map((currency, i) => {
      const t = ts[i];
      return { currency, meta: metas[i]!, account: accounts[i]!, amount: t ? decodeTokenAccount(t.data).amount : null };
    }),
  };
}

export async function resolveAlias(handle: string): Promise<AliasAccount | null> {
  const h = normalizeHandle(handle);
  return memo.run(`alias:${h}`, ALIAS_TTL_MS, () => readAlias(h));
}

async function readAlias(handle: string): Promise<AliasAccount | null> {
  const info = await connection().getAccountInfo(await aliasPda(normalizeHandle(handle)));
  if (!info || !info.owner.equals(PROGRAM_ID)) return null;
  return decodeAlias(info.data);
}

/** Aliases that point to `wallet` (getProgramAccounts with filters). */
export function aliasesOf(wallet: PublicKey): Promise<AliasAccount[]> {
  return memo.run(`aliases-of:${wallet.toBase58()}`, ALIAS_TTL_MS, () => readAliasesOf(wallet));
}

async function readAliasesOf(wallet: PublicKey): Promise<AliasAccount[]> {
  const accs = await connection().getProgramAccounts(PROGRAM_ID, {
    filters: [
      { dataSize: SIZE.alias },
      { memcmp: { offset: 0, bytes: base58Encode(DISC.alias) } },
      { memcmp: { offset: 8, bytes: wallet.toBase58() } },
    ],
  });
  return accs.map((a) => decodeAlias(a.account.data)).sort((a, b) => a.handle.localeCompare(b.handle));
}

export interface AgentEntry {
  address: PublicKey;
  policy: AgentPolicyAccount;
}

export async function agentsOf(wallet: PublicKey): Promise<AgentEntry[]> {
  const accs = await connection().getProgramAccounts(PROGRAM_ID, {
    filters: [
      { dataSize: SIZE.agentPolicy },
      { memcmp: { offset: 0, bytes: base58Encode(DISC.agentPolicy) } },
      { memcmp: { offset: 8, bytes: wallet.toBase58() } },
    ],
  });
  return accs.map((a) => ({ address: a.pubkey, policy: decodeAgentPolicy(a.account.data) }));
}

/** True if `key` is a niara_wallet Wallet account. */
export async function isNiaraWallet(key: PublicKey): Promise<boolean> {
  const info = await connection().getAccountInfo(key);
  return !!info && info.owner.equals(PROGRAM_ID) && isWalletSize(info.data.length) && equalBytes(info.data.subarray(0, 8), DISC.wallet);
}

// ------------------------------------------------------------------ relayer

/** What the relayer's stale-nonce answer gives the refused device for its retry (owner-order.ts). */
export interface StaleRetry {
  /** The wallet's nonce once the winning action settled. */
  nonce: bigint;
  /** The slot of that read: the retry reads the wallet no older than it. */
  slot: number;
  /** The wallet's next owner action, reserved for this device's retry until `turnUntil` (ms). */
  turn?: string;
  turnUntil?: number;
}

export class RelayError extends Error {
  readonly code: string;
  readonly logs?: string[];
  readonly retry?: StaleRetry;
  constructor(code: string, message: string, logs?: string[], retry?: StaleRetry) {
    super(message);
    this.code = code;
    this.logs = logs;
    this.retry = retry;
  }
}

/** The retry fields of a stale-nonce answer, or undefined when it has none (an older server). */
export function staleRetry(out: Extract<RelayResponse, { ok: false }>, nowMs = Date.now()): StaleRetry | undefined {
  if (out.code !== STALE_NONCE || typeof out.nonce !== "string" || !/^\d{1,20}$/.test(out.nonce) || !Number.isSafeInteger(out.slot)) return undefined;
  const retry: StaleRetry = { nonce: BigInt(out.nonce), slot: out.slot! };
  if (typeof out.turn === "string" && typeof out.turnSec === "number" && out.turnSec > 0) {
    // A little before the relayer lets the turn go, so a late retry queues instead of counting on it.
    retry.turn = out.turn;
    retry.turnUntil = nowMs + Math.max(0, out.turnSec - 3) * 1000;
  }
  return retry;
}

let relayerKey: Promise<PublicKey> | null = null;
export function relayerPubkey(): Promise<PublicKey> {
  relayerKey ??= fetch("/api/relay", { cache: "no-store" })
    .then((r) => r.json())
    .then((j: { relayer: string | null }) => {
      if (!j.relayer) throw new RelayError("not-configured", "The relayer is not configured on this server");
      return new PublicKey(j.relayer);
    })
    .catch((e) => {
      relayerKey = null;
      throw e;
    });
  return relayerKey;
}

/** niara_wallet's BadNonce (client/idl/niara_wallet.json; a unit test checks it against the IDL). */
export const BAD_NONCE_CODE = 6024;

/**
 * The relayer's error for an owner action whose nonce another action already used ("stale-nonce",
 * refused before sending), or the same failure on-chain. Either way that transaction moved nothing.
 */
export const STALE_NONCE = "stale-nonce";

/** A failed transaction's RelayError: BadNonce (the wallet nonce was used first) gets its own code. */
export function failedOnChain(err: unknown): RelayError {
  const inner = (err as { InstructionError?: [number, unknown] } | null)?.InstructionError?.[1];
  if ((inner as { Custom?: number } | undefined)?.Custom === BAD_NONCE_CODE) {
    return new RelayError(STALE_NONCE, "Another action of this wallet used its nonce first; this transaction moved nothing");
  }
  return new RelayError("failed", "The transaction failed on-chain");
}

/** Waits for "confirmed" by polling getSignatureStatuses through the proxy (no WebSocket). */
async function confirm(r: Extract<RelayResponse, { ok: true }>): Promise<string> {
  const c = connection();
  for (let i = 0; ; i++) {
    const { value } = await c.getSignatureStatuses([r.signature]);
    const st = value[0];
    if (st?.err) throw failedOnChain(st.err);
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return r.signature;
    // Every few polls: has the blockhash expired (the transaction can no longer land)?
    if (i % 5 === 4 && (await c.getBlockHeight()) > r.lastValidBlockHeight) {
      const last = (await c.getSignatureStatuses([r.signature], { searchTransactionHistory: true })).value[0];
      if (last?.err) throw failedOnChain(last.err);
      if (last && last.confirmationStatus !== "processed") return r.signature;
      throw new RelayError("expired", "The transaction expired before it was confirmed; try again");
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
}

async function post(url: string, body: unknown): Promise<string> {
  let res: Response;
  try {
    res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    throw new RelayError("network", "Could not reach the server");
  }
  const out = (await res.json().catch(() => null)) as RelayResponse | null;
  if (!out) throw new RelayError("bad-response", `Server error (HTTP ${res.status})`);
  if (!out.ok) throw new RelayError(out.code, out.error, out.logs, staleRetry(out));
  const signature = await confirm(out);
  invalidateChainCache();
  // Confirmed: screens that show balances and activity refetch now (rpc/refresh.ts).
  notifyWalletChanged(signature);
  return signature;
}

/**
 * Sends instructions through the relayer (which pays the fee) and waits for confirmation. `turn`:
 * the retry turn a stale-nonce answer reserved for this device (owner.ts sends it with the retry).
 */
export function relay(instructions: TransactionInstruction[], turn?: string): Promise<string> {
  return post("/api/relay", { instructions: instructions.map(toWire), ...(turn ? { turn } : {}) });
}

/** 100 units of one devnet test token of the charge allowlist (`code`: USDT, USDC, EURC or BRS). */
export function requestFaucet(wallet: PublicKey, code: CurrencyCode): Promise<string> {
  return post("/api/faucet", { wallet: wallet.toBase58(), currency: code });
}
