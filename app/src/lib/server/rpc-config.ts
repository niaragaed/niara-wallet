// The server's Solana RPC endpoint and its credential (W7h task A).
//
// SOLANA_RPC_URL is the endpoint only; the provider's API key, when there is one, is
// SOLANA_RPC_API_KEY and travels in the X-Api-Key request header (Helius: "Send your API key in
// the `X-Api-Key` header. This is the recommended method for HTTP requests",
// https://www.helius.dev/docs/api-reference/authentication). A URL is logged, cached and copied far
// more often than a header, so a credential must never travel in one again: a SOLANA_RPC_URL with
// userinfo (user:pass@), a query string (?api-key=...) or a fragment is refused, and so the server
// refuses to start (instrumentation.ts at every cold start, scripts/check-rpc-config.ts before every
// build) and every RPC call fails closed.
//
// Transition (until the founder moves to Helius, docs/crypto-policy.md §3.5.2): the current Alchemy
// URL carries its key in the path (/v2/<key>), which is accepted, so production keeps working
// unchanged until the switch. After it, SOLANA_RPC_URL is https://devnet.helius-rpc.com, a bare
// host with no secret in it at all.
//
// The key goes only to its provider (W7i task A): a SOLANA_RPC_API_KEY is accepted only with a
// SOLANA_RPC_URL whose host is in RPC_KEY_HOSTS (Helius devnet and mainnet), exactly, over https, on the
// default port. Any other host (a rollback to the Alchemy URL that forgot to delete the key, a lookalike
// such as devnet.helius-rpc.com.evil.tld) is refused at build, at cold start and on every call, so the
// key is never sent to anyone else.
//
// Pure and free of "server-only" so the build check can import it. Nothing here ever returns, logs
// or puts in an error message the URL's path, the URL itself or the key.

export const PUBLIC_DEVNET_RPC = "https://api.devnet.solana.com";
export const RPC_API_KEY_HEADER = "X-Api-Key";

/**
 * The only hosts SOLANA_RPC_API_KEY may be sent to (W7i task A), compared with the URL's parsed
 * hostname exactly: no suffix or subdomain match. A new provider is added here, in code, never
 * through the environment.
 */
export const RPC_KEY_HOSTS: ReadonlySet<string> = new Set(["devnet.helius-rpc.com", "mainnet.helius-rpc.com"]);

/** A refused configuration. The message names the variable and the rule, never its value. */
export class RpcConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RpcConfigError";
  }
}

export interface RpcConfig {
  /** The endpoint, as configured (or the public devnet fallback). Holds no query, userinfo or fragment. */
  url: string;
  /** Its hostname, safe to print. */
  host: string;
  /** Headers every request to the endpoint carries: the API key, when one is set. */
  headers: Readonly<Record<string, string>>;
}

/** process.env, or just the two variables. */
export interface RpcEnv {
  readonly [name: string]: string | undefined;
  SOLANA_RPC_URL?: string;
  SOLANA_RPC_API_KEY?: string;
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** "scheme://authority" with an "@" in the authority: userinfo, even an empty one ("https://@host"). */
const USERINFO = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i;

/** Visible ASCII only: a header value that cannot inject a line or carry a space or control character. */
const HEADER_TOKEN = /^[\x21-\x7e]{1,256}$/;

/**
 * Validates SOLANA_RPC_URL and SOLANA_RPC_API_KEY. Throws RpcConfigError, whose message never
 * contains either value. Missing URL: the public devnet endpoint, which takes no key.
 */
export function parseRpcConfig(env: RpcEnv): RpcConfig {
  const raw = env.SOLANA_RPC_URL?.trim() ?? "";
  const key = env.SOLANA_RPC_API_KEY?.trim() ?? "";

  if (key && !HEADER_TOKEN.test(key)) {
    throw new RpcConfigError("SOLANA_RPC_API_KEY must be one token of visible ASCII characters (no spaces or line breaks)");
  }
  if (!raw) {
    // Never send a private key to the shared public endpoint.
    if (key) throw new RpcConfigError("SOLANA_RPC_API_KEY is set but SOLANA_RPC_URL is not: set the provider's endpoint too");
    return { url: PUBLIC_DEVNET_RPC, host: new URL(PUBLIC_DEVNET_RPC).hostname, headers: {} };
  }

  // Checked on the raw text first: an empty "?" or "@" disappears once parsed, and a URL that does
  // not parse must still be refused for what it carries.
  if (USERINFO.test(raw)) {
    throw new RpcConfigError("SOLANA_RPC_URL must not contain credentials (user:password@): put the key in SOLANA_RPC_API_KEY");
  }
  if (raw.includes("?")) {
    throw new RpcConfigError("SOLANA_RPC_URL must not contain a query string (such as ?api-key=): put the key in SOLANA_RPC_API_KEY");
  }
  if (raw.includes("#")) throw new RpcConfigError("SOLANA_RPC_URL must not contain a fragment (#)");

  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new RpcConfigError("SOLANA_RPC_URL is not a valid URL");
  }
  if (u.username || u.password || u.search || u.hash) {
    throw new RpcConfigError("SOLANA_RPC_URL must not contain credentials, a query string or a fragment");
  }
  // https everywhere; plain http only to this machine (the local-validator end-to-end tests), so the
  // key can never cross a network in clear.
  if (!(u.protocol === "https:" || (u.protocol === "http:" && LOOPBACK.has(u.hostname)))) {
    throw new RpcConfigError("SOLANA_RPC_URL must be an https:// URL (http:// only for a local validator on this machine)");
  }
  // The key goes only to its provider. URL parsing has already lowercased the hostname and turned
  // a Unicode lookalike into punycode (xn--...), so an exact match is enough. The message lists the
  // allowed hosts (constants of this file), never the configured one.
  if (key && (!RPC_KEY_HOSTS.has(u.hostname) || u.port !== "" || u.protocol !== "https:")) {
    throw new RpcConfigError(
      `SOLANA_RPC_API_KEY may only be sent to https://${[...RPC_KEY_HOSTS].join(" or https://")} (default port), and SOLANA_RPC_URL points elsewhere: when SOLANA_RPC_URL is another provider's, delete SOLANA_RPC_API_KEY`,
    );
  }

  return { url: raw, host: u.hostname, headers: key ? { [RPC_API_KEY_HEADER]: key } : {} };
}

/** The upstream request of the /api/rpc proxy: one JSON-RPC body to `config`'s endpoint, with its key header. */
export function rpcPostInit(config: RpcConfig, body: string, timeoutMs = 20_000): RequestInit {
  return {
    method: "POST",
    headers: { ...config.headers, "Content-Type": "application/json" },
    body,
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  };
}
