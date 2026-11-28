// Public, build-time configuration. Everything here may reach the browser.
// TESTNET ONLY: the app talks to Solana devnet and nothing else.
import { PublicKey } from "@solana/web3.js";

const env = (v: string | undefined) => (v && v.trim() !== "" ? v.trim() : undefined);

/** Browser RPC: the public devnet endpoint unless overridden with another public URL. */
export const PUBLIC_RPC_URL = env(process.env.NEXT_PUBLIC_SOLANA_RPC_URL) ?? "https://api.devnet.solana.com";

/** The Exchange's mock USDT on devnet (Token-2022, 6 decimals, no real value). */
export const USDT_MINT = new PublicKey(
  env(process.env.NEXT_PUBLIC_USDT_MINT) ?? "8iWQ7VxYrkUv471vEoZ664eLwDzWinPiCJpRvcTUA24y",
);
export const USDT_DECIMALS = 6;
export const USDT_SYMBOL = "USDT";

export const SOL_DECIMALS = 9;

/** Amount the faucet sends, in whole USDT. */
export const FAUCET_AMOUNT_USDT = 100;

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
 * WebAuthn relying party for the current host. The program only accepts the
 * pairs in its config: (localhost, http://localhost:3000) and
 * (niaraglobal.com, https://wallet.niaraglobal.com).
 */
export function rpIdForHost(hostname: string): string | null {
  if (hostname === "localhost") return "localhost";
  if (hostname === "niaraglobal.com" || hostname.endsWith(".niaraglobal.com")) return "niaraglobal.com";
  return null;
}

/** Origins the deployed config accepts (exact match). */
export const CONFIGURED_ORIGINS = ["http://localhost:3000", "https://wallet.niaraglobal.com"] as const;
