// Reads from the cluster, with an explicit Connection (the app's own chain.ts is browser-bound).
// Account decoders, sizes and program ids come from the app and the client library, not copies.
import { PublicKey, type Connection } from "@solana/web3.js";
import { PROGRAM_ID, aliasPda, normalizeHandle } from "../../client/src/index.ts";
import {
  DISC,
  SIZE,
  decodeAgentPolicy,
  decodeAlias,
  decodeWallet,
  type AgentPolicyAccount,
  type AliasAccount,
  type WalletAccount,
} from "../../app/src/lib/accounts.ts";
import { base58Encode } from "../../app/src/lib/bytes.ts";
import { DEVNET_GENESIS_HASH } from "../../app/src/lib/config.ts";
import { agentPda } from "../../client/src/index.ts";
import { associatedTokenAddress, decodeMint, decodeTokenAccount, isTokenProgram } from "../../app/src/lib/spl.ts";
import type { Settings } from "./settings.ts";

/** Refuses anything that is not Solana devnet (or, for tests, the local validator when allowed). */
export async function assertDevnet(c: Connection, s: Settings): Promise<void> {
  const genesis = await c.getGenesisHash();
  if (genesis === DEVNET_GENESIS_HASH) return;
  if (s.allowLocalValidator) return;
  throw new Error("This connector only works on Solana devnet (testnet): the RPC is another cluster. Check NIARA_RPC_URL.");
}

export async function fetchAgentPolicy(c: Connection, wallet: PublicKey, agent: PublicKey): Promise<AgentPolicyAccount | null> {
  const info = await c.getAccountInfo(agentPda(wallet, agent));
  if (!info || !info.owner.equals(PROGRAM_ID)) return null;
  try {
    return decodeAgentPolicy(info.data);
  } catch {
    return null;
  }
}

/** Wallets on which this agent key has a policy (revoked ones included). */
export async function walletsOfAgent(c: Connection, agent: PublicKey): Promise<PublicKey[]> {
  const accs = await c.getProgramAccounts(PROGRAM_ID, {
    filters: [
      { dataSize: SIZE.agentPolicy },
      { memcmp: { offset: 0, bytes: base58Encode(DISC.agentPolicy) } },
      { memcmp: { offset: 40, bytes: agent.toBase58() } },
    ],
  });
  return accs.map((a) => decodeAgentPolicy(a.account.data).wallet);
}

export async function resolveAliasWallet(c: Connection, handle: string): Promise<AliasAccount | null> {
  const info = await c.getAccountInfo(await aliasPda(normalizeHandle(handle)));
  if (!info || !info.owner.equals(PROGRAM_ID)) return null;
  return decodeAlias(info.data);
}

/** Payment keys pointing at `wallet`. */
export async function aliasesOf(c: Connection, wallet: PublicKey): Promise<AliasAccount[]> {
  const accs = await c.getProgramAccounts(PROGRAM_ID, {
    filters: [
      { dataSize: SIZE.alias },
      { memcmp: { offset: 0, bytes: base58Encode(DISC.alias) } },
      { memcmp: { offset: 8, bytes: wallet.toBase58() } },
    ],
  });
  return accs.map((a) => decodeAlias(a.account.data)).sort((a, b) => a.handle.localeCompare(b.handle));
}

/** The owner's wallet account (either layout), or null. */
export async function fetchWalletAccount(c: Connection, wallet: PublicKey): Promise<WalletAccount | null> {
  const info = await c.getAccountInfo(wallet);
  if (!info || !info.owner.equals(PROGRAM_ID)) return null;
  try {
    return decodeWallet(info.data);
  } catch {
    return null;
  }
}

export async function isNiaraWallet(c: Connection, key: PublicKey): Promise<boolean> {
  const info = await c.getAccountInfo(key);
  if (!info || !info.owner.equals(PROGRAM_ID)) return false;
  try {
    decodeWallet(info.data);
    return true;
  } catch {
    return false;
  }
}

export interface MintMeta {
  mint: PublicKey;
  decimals: number;
  tokenProgram: PublicKey;
}

export async function fetchMintMeta(c: Connection, mint: PublicKey): Promise<MintMeta> {
  const info = await c.getAccountInfo(mint);
  if (!info || !isTokenProgram(info.owner)) throw new Error(`${mint.toBase58()} is not a token mint on this cluster`);
  return { mint, decimals: decodeMint(info.data).decimals, tokenProgram: info.owner };
}

/** Balance in base units; 0 when the owner has no token account yet. */
export async function tokenBalance(c: Connection, owner: PublicKey, meta: MintMeta): Promise<{ account: PublicKey; amount: bigint; exists: boolean }> {
  const account = associatedTokenAddress(owner, meta.mint, meta.tokenProgram);
  const info = await c.getAccountInfo(account);
  if (!info) return { account, amount: 0n, exists: false };
  return { account, amount: decodeTokenAccount(info.data).amount, exists: true };
}
