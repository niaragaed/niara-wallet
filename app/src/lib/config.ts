// Public, build-time configuration. Everything here may reach the browser.
// TESTNET ONLY: the app talks to Solana devnet and nothing else.
import { PublicKey } from "@solana/web3.js";

// The charge currencies (mints, names, limits) live in currencies.ts, the one allowlist per cluster.
// Decimals and token programs are read from the mint accounts, never written here.

export const SOL_DECIMALS = 9;

export const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const TOKEN_2022_PROGRAM_ID = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
export const ATA_PROGRAM_ID = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
export const COMPUTE_BUDGET_PROGRAM_ID = new PublicKey("ComputeBudget111111111111111111111111111111");

/** Genesis hash of Solana devnet: the relayer and faucet refuse any other cluster. */
export const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";

export function explorerTx(signature: string): string {
  return `https://explorer.solana.com/tx/${signature}?cluster=devnet`;
}

export function explorerAddress(address: string): string {
  return `https://explorer.solana.com/address/${address}?cluster=devnet`;
}

/**
 * WebAuthn relying party for the current host when the program config cannot be read: the rpId of
 * every wallet created so far. The program only accepts the pairs in its config:
 * (localhost, http://localhost:3000) and (niaraglobal.com, https://wallet.niaraglobal.com).
 */
export function rpIdForHost(hostname: string): string | null {
  if (hostname === "localhost") return "localhost";
  if (hostname === "niaraglobal.com" || hostname.endsWith(".niaraglobal.com")) return "niaraglobal.com";
  return null;
}

// T1 (docs/unified-account-design.md §5.1, approved): new wallets use rpId "wallet.niaraglobal.com"
// (usable only on that host), existing wallets keep "niaraglobal.com" everywhere (login, /sign, the
// charges session: each device's rpId is kept in its session). The app gives the new rpId to a new
// passkey only once the program config accepts it for the page's origin, so a wallet is never
// created with a passkey the program would refuse.
// The deployed program (until the W5 upgrade) keeps ONE rpId per origin, so the devnet config cannot
// yet accept both rpIds on https://wallet.niaraglobal.com. W5 makes pairs unique on (rpId, origin)
// (program-v2-spec §15.8); scripts/t1-config-update.ts then adds the T1 pair.
export const LEGACY_RP_ID = "niaraglobal.com";
export const WALLET_RP_ID = "wallet.niaraglobal.com";

/** The rpIds a page on `hostname` may ask for (WebAuthn: its host or a registrable suffix), T1's first. */
export function candidateRpIds(hostname: string): string[] {
  if (hostname === "localhost") return ["localhost"];
  if (hostname === WALLET_RP_ID || hostname.endsWith(`.${WALLET_RP_ID}`)) return [WALLET_RP_ID, LEGACY_RP_ID];
  if (hostname === LEGACY_RP_ID || hostname.endsWith(".niaraglobal.com")) return [LEGACY_RP_ID];
  return [];
}

/** One (sha256(rpId), origin) pair of the program config. */
export interface ConfigRelyingParty {
  rpIdHash: Uint8Array;
  origin: string;
}

/**
 * The rpIds the program config accepts on `origin`, T1's first. `pairs` null (the config could not
 * be read): the rpId every existing wallet uses. `hash` is SHA-256 (injected for tests).
 */
export async function acceptedRpIds(origin: string, pairs: readonly ConfigRelyingParty[] | null, hash: (b: Uint8Array) => Promise<Uint8Array>): Promise<string[]> {
  let host: string;
  try {
    host = new URL(origin).hostname;
  } catch {
    return [];
  }
  if (!pairs) {
    const legacy = rpIdForHost(host);
    return legacy ? [legacy] : [];
  }
  const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  const accepted = new Set(pairs.filter((p) => p.origin === origin).map((p) => hex(p.rpIdHash)));
  const out: string[] = [];
  for (const id of candidateRpIds(host)) if (accepted.has(hex(await hash(new TextEncoder().encode(id))))) out.push(id);
  return out;
}

/**
 * The rpId of a device joining an existing wallet: the one its join link names (the inviting
 * device's) if accepted here; a link without one comes from a wallet made before T1, so the legacy
 * rpId; otherwise the first accepted.
 */
export function rpIdForJoin(linkRpId: string | null, accepted: readonly string[]): string | null {
  if (linkRpId) return accepted.includes(linkRpId) ? linkRpId : null;
  return accepted.includes(LEGACY_RP_ID) ? LEGACY_RP_ID : (accepted[0] ?? null);
}

/** Origins the deployed config accepts (exact match). */
export const CONFIGURED_ORIGINS = ["http://localhost:3000", "https://wallet.niaraglobal.com"] as const;
