// Server-only configuration. Never import this from a client component.
import "server-only";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { DEVNET_GENESIS_HASH } from "../config.ts";
import { parseSecretKey } from "./secret-key.ts";
import { DISC, isWalletSize } from "../accounts.ts";
import { equalBytes } from "../bytes.ts";
import { PROGRAM_ID } from "../niara.ts";
import { retryingFetch } from "../rpc/backoff.ts";

export const PUBLIC_DEVNET_RPC = "https://api.devnet.solana.com";

/**
 * The one RPC URL of the server: relayer, faucet, /api/pay and the /api/rpc
 * proxy. SOLANA_RPC_URL is server-only (it may hold an API key: a secret, never
 * NEXT_PUBLIC_*). The public devnet endpoint is only the fallback when it is
 * missing, and it rate-limits per method: set a private URL in production.
 */
export function serverRpcUrl(): string {
  const v = process.env.SOLANA_RPC_URL?.trim();
  return v ? v : PUBLIC_DEVNET_RPC;
}

let connection: Connection | null = null;
export function serverConnection(): Connection {
  // Our own 429/5xx retry (backoff + jitter) replaces web3.js's fixed-step one.
  connection ??= new Connection(serverRpcUrl(), {
    commitment: "confirmed",
    disableRetryOnRateLimit: true,
    fetch: retryingFetch(fetch),
  });
  return connection;
}

const keys = new Map<string, Keypair>();
export function secretKeypair(name: "RELAYER_SECRET_KEY" | "FAUCET_SECRET_KEY"): Keypair | null {
  const cached = keys.get(name);
  if (cached) return cached;
  const raw = process.env[name];
  if (!raw || raw.trim() === "") return null;
  const kp = Keypair.fromSecretKey(parseSecretKey(raw));
  keys.set(name, kp);
  return kp;
}

/**
 * End-to-end tests only: a local solana-test-validator (its genesis differs on
 * every reset). Needs both NIARA_ALLOW_LOCAL_VALIDATOR=1 and an RPC on
 * 127.0.0.1/localhost, so it can never point at a public cluster.
 */
export function localValidatorAllowed(): boolean {
  if (process.env.NIARA_ALLOW_LOCAL_VALIDATOR !== "1") return false;
  try {
    const host = new URL(serverRpcUrl()).hostname;
    return host === "127.0.0.1" || host === "localhost";
  } catch {
    return false;
  }
}

let devnetChecked: Promise<void> | null = null;
/** Refuses to run against anything but devnet (checked once per server instance). */
export function ensureDevnet(): Promise<void> {
  devnetChecked ??= serverConnection()
    .getGenesisHash()
    .then((h) => {
      if (h !== DEVNET_GENESIS_HASH && !localValidatorAllowed()) throw new Error(`RPC is not Solana devnet (genesis ${h})`);
    })
    .catch((e) => {
      devnetChecked = null;
      throw e;
    });
  return devnetChecked;
}

/** True if `key` is an existing niara_wallet Wallet account. */
export async function isNiaraWallet(key: PublicKey): Promise<boolean> {
  const info = await serverConnection().getAccountInfo(key);
  return (
    info !== null &&
    info.owner.equals(PROGRAM_ID) &&
    isWalletSize(info.data.length) &&
    equalBytes(info.data.subarray(0, 8), DISC.wallet)
  );
}

/** Client IP as seen by Vercel (first x-forwarded-for hop). */
export function clientIp(headers: Headers): string {
  return headers.get("x-real-ip") ?? headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
}
