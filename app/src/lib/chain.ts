// Browser-side reads from devnet (public RPC) and the relayer client.
import {
  Connection,
  PublicKey,
  type TransactionInstruction,
} from "@solana/web3.js";
import { PUBLIC_RPC_URL, USDT_MINT } from "./config.ts";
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
import { associatedTokenAddress, decodeMint, decodeTokenAccount, isTokenProgram } from "./spl.ts";
import { PROGRAM_ID, aliasPda, configPda, normalizeHandle } from "./niara.ts";
import { toWire, type RelayResponse } from "./wire.ts";

let conn: Connection | null = null;
export function connection(): Connection {
  conn ??= new Connection(PUBLIC_RPC_URL, "confirmed");
  return conn;
}

export async function fetchWallet(wallet: PublicKey): Promise<WalletAccount | null> {
  const info = await connection().getAccountInfo(wallet);
  if (!info || !info.owner.equals(PROGRAM_ID)) return null;
  try {
    return decodeWallet(info.data);
  } catch {
    return null;
  }
}

let origins: Promise<string[]> | null = null;
/** The config's relying party origins, in on-chain order (compact clientDataJSON uses their index). */
export function configOrigins(): Promise<string[]> {
  origins ??= connection()
    .getAccountInfo(configPda())
    .then((info) => {
      if (!info || !info.owner.equals(PROGRAM_ID) || !equalBytes(info.data.subarray(0, 8), DISC.config)) throw new Error("config not found");
      const r = new Reader(info.data);
      r.bytes(8 + 32); // discriminator, admin
      r.string(); // chain tag
      return r.vec((r) => {
        r.bytes(32);
        return r.string();
      });
    })
    .catch((e) => {
      origins = null;
      throw e;
    });
  return origins;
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
  const info = await connection().getAccountInfo(mint);
  if (!info || !isTokenProgram(info.owner)) throw new Error("token mint not found on devnet");
  const meta = { mint, decimals: decodeMint(info.data).decimals, tokenProgram: info.owner };
  mintCache.set(mint.toBase58(), meta);
  return meta;
}

export async function usdtMeta(): Promise<TokenMeta> {
  return fetchMint(USDT_MINT);
}

export interface Balances {
  lamports: bigint;
  /** Lamports the wallet must keep to stay rent-exempt. */
  rentReserve: bigint;
  usdt: bigint | null;
  usdtAccount: PublicKey;
}

export async function fetchBalances(wallet: PublicKey): Promise<Balances> {
  const usdt = await usdtMeta();
  const usdtAccount = associatedTokenAddress(wallet, usdt.mint, usdt.tokenProgram);
  const c = connection();
  const [infos, reserve] = await Promise.all([
    c.getMultipleAccountsInfo([wallet, usdtAccount]),
    c.getMinimumBalanceForRentExemption(SIZE.wallet),
  ]);
  const [w, t] = infos;
  return {
    lamports: BigInt(w?.lamports ?? 0),
    rentReserve: BigInt(reserve),
    usdt: t ? decodeTokenAccount(t.data).amount : null,
    usdtAccount,
  };
}

export async function resolveAlias(handle: string): Promise<AliasAccount | null> {
  const info = await connection().getAccountInfo(await aliasPda(normalizeHandle(handle)));
  if (!info || !info.owner.equals(PROGRAM_ID)) return null;
  return decodeAlias(info.data);
}

/** Aliases that point to `wallet` (getProgramAccounts with filters). */
export async function aliasesOf(wallet: PublicKey): Promise<AliasAccount[]> {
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

export class RelayError extends Error {
  readonly code: string;
  readonly logs?: string[];
  constructor(code: string, message: string, logs?: string[]) {
    super(message);
    this.code = code;
    this.logs = logs;
  }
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

async function confirm(r: Extract<RelayResponse, { ok: true }>): Promise<string> {
  const res = await connection().confirmTransaction(
    { signature: r.signature, blockhash: r.blockhash, lastValidBlockHeight: r.lastValidBlockHeight },
    "confirmed",
  );
  if (res.value.err) throw new RelayError("failed", "The transaction failed on-chain");
  return r.signature;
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
  if (!out.ok) throw new RelayError(out.code, out.error, out.logs);
  return confirm(out);
}

/** Sends instructions through the relayer (which pays the fee) and waits for confirmation. */
export function relay(instructions: TransactionInstruction[]): Promise<string> {
  return post("/api/relay", { instructions: instructions.map(toWire) });
}

export function requestFaucet(wallet: PublicKey): Promise<string> {
  return post("/api/faucet", { wallet: wallet.toBase58() });
}
