// Server-only configuration. Never import this from a client component.
import "server-only";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { DEVNET_GENESIS_HASH } from "../config.ts";
import { parseSecretKey } from "./secret-key.ts";
import { DISC, isWalletSize } from "../accounts.ts";
import { equalBytes } from "../bytes.ts";
import { PROGRAM_ID } from "../niara.ts";
import { retryingFetch } from "../rpc/backoff.ts";
import { createDevnetCheck } from "./cluster.ts";
import { parseRpcConfig, rpcFetch, type RpcConfig } from "./rpc-config.ts";

export { PUBLIC_DEVNET_RPC } from "./rpc-config.ts";

/**
 * The one RPC endpoint of the server: relayer (and its owner-order follow-up), faucet, /api/pay,
 * charge verification and the /api/rpc proxy. SOLANA_RPC_URL holds the endpoint only and
 * SOLANA_RPC_API_KEY the provider's key, sent as the X-Api-Key header (rpc-config.ts, W7h) or, with
 * SOLANA_RPC_KEY_MODE=query, as the api-key query parameter that rpcFetch alone adds (W7i): all
 * server-only, never NEXT_PUBLIC_*. The key is accepted only for the provider's hosts (W7i). A URL that carries a query string or userinfo is refused
 * (RpcConfigError), so nothing reaches any RPC. The public devnet endpoint is only the fallback when
 * SOLANA_RPC_URL is missing, and it rate-limits per method: set a private endpoint in production.
 * Read on every call (cheap), so it always reflects the environment.
 */
export function serverRpcConfig(): RpcConfig {
  return parseRpcConfig(process.env);
}

/** The endpoint alone (no credential in it, see serverRpcConfig). */
export function serverRpcUrl(): string {
  return serverRpcConfig().url;
}

let connection: Connection | null = null;
export function serverConnection(): Connection {
  connection ??= createServerConnection(serverRpcConfig(), fetch);
  return connection;
}

/**
 * A web3.js Connection to `config`'s endpoint whose every request carries its headers (the API key in
 * header mode) and goes through rpcFetch (the api-key query parameter in query mode, and no key in any
 * error or body that comes back: web3.js copies the upstream's text into its error messages). Its
 * rpcEndpoint is the bare SOLANA_RPC_URL. Our own 429/5xx retry (backoff + jitter) replaces web3.js's
 * fixed-step one. The server never subscribes (no WebSocket: confirmations poll), so the key has no
 * other way out.
 */
export function createServerConnection(config: RpcConfig, fetchImpl: typeof fetch): Connection {
  return new Connection(config.url, {
    commitment: "confirmed",
    disableRetryOnRateLimit: true,
    httpHeaders: { ...config.headers },
    fetch: retryingFetch(rpcFetch(config, fetchImpl)),
  });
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
    const host = serverRpcConfig().host;
    return host === "127.0.0.1" || host === "localhost";
  } catch {
    return false;
  }
}

const devnetCheck = createDevnetCheck({
  getGenesisHash: () => serverConnection().getGenesisHash(),
  expected: DEVNET_GENESIS_HASH,
  localAllowed: localValidatorAllowed,
  log: (m) => console.error(m),
});

/** Refuses to run against anything but devnet: throws NotDevnetError (checked once per server instance). */
export const ensureDevnet = devnetCheck.ensure;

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

/**
 * The client's address, as far as this deployment can trust it. On Vercel (VERCEL=1, set at build and
 * runtime): x-forwarded-for only, which Vercel overwrites with the address it saw and does not take
 * from outside, "to prevent IP spoofing" (https://vercel.com/docs/headers/request-headers). A client's
 * own x-real-ip is never read there. Off Vercel (next dev, the local-validator e2e, not public):
 * x-real-ip, then x-forwarded-for, so an e2e can give each simulated device its own address.
 */
export function clientIp(headers: Headers, onVercel = process.env.VERCEL === "1"): string {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (onVercel) return forwarded || "unknown";
  return headers.get("x-real-ip")?.trim() || forwarded || "unknown";
}
