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
// Plan B (W7i task B), off by default: SOLANA_RPC_KEY_MODE=query, for the case where Helius devnet
// refuses the header (its pages disagree). The server itself then appends ?api-key=<key> to the
// request URL, for the allowlisted hosts only (task A applies to every mode); SOLANA_RPC_URL itself
// still never holds a query. The keyed request URL is read only by rpcFetch, the one fetch every
// server RPC request goes through (the shared Connection and the /api/rpc proxy): it is kept in this
// module's private WeakMap, never a property of the config, never returned or logged, and rpcFetch
// removes the key from every error it throws and every response body and status text it passes on
// (the upstream's text reaches web3.js error messages and, through the proxy, the browser).
// redactRpcKey is applied again on the way out of the client-error route.
//
// Pure and free of "server-only" so the build check can import it. Nothing here ever returns, logs
// or puts in an error message the URL's path, the URL itself or the key.

export const PUBLIC_DEVNET_RPC = "https://api.devnet.solana.com";
export const RPC_API_KEY_HEADER = "X-Api-Key";
/** The query parameter of SOLANA_RPC_KEY_MODE=query (Helius: ?api-key=). */
export const RPC_API_KEY_QUERY = "api-key";
/** What replaces the key wherever it would appear. */
export const REDACTED = "[redacted]";
/** Shorter than any provider key (Helius: a 36-character UUID), and long enough that removing it from a log line removes only the key. */
const MIN_KEY_LENGTH = 16;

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

/** How the key travels: none (no key), the X-Api-Key header (default) or the api-key query parameter (plan B). */
export type RpcKeyMode = "none" | "header" | "query";

export interface RpcConfig {
  /** The endpoint, as configured (or the public devnet fallback). Holds no query, userinfo or fragment. */
  readonly url: string;
  /** Its hostname, safe to print. */
  readonly host: string;
  /** Headers every request to the endpoint carries: the API key in header mode. */
  readonly headers: Readonly<Record<string, string>>;
  /** How the key travels. Safe to print. */
  readonly keyMode: RpcKeyMode;
  /** `text` with the key, in every form it can take in a URL, a header or JSON, replaced by [redacted]. */
  readonly redact: (text: string) => string;
}

/** process.env, or just the three variables. */
export interface RpcEnv {
  readonly [name: string]: string | undefined;
  SOLANA_RPC_URL?: string;
  SOLANA_RPC_API_KEY?: string;
  SOLANA_RPC_KEY_MODE?: string;
}

/** The URL a request is actually sent to, known only to this module (rpcFetch): never on the config object. */
const requestUrls = new WeakMap<RpcConfig, string>();

/** `text` with every occurrence of `secret` (raw, percent-encoded, form-encoded, JSON-escaped) replaced by [redacted]. */
export function redactSecret(text: string, secret: string): string {
  if (!secret) return text;
  const forms = new Set([secret, encodeURIComponent(secret), new URLSearchParams({ k: secret }).toString().slice(2), JSON.stringify(secret).slice(1, -1)]);
  let out = text;
  for (const form of forms) out = out.split(form).join(REDACTED);
  return out;
}

/** `text` without the server's RPC key, read straight from `env` (works even when the configuration is refused). */
export function redactRpcKey(text: string, env: RpcEnv): string {
  return redactSecret(text, env.SOLANA_RPC_API_KEY?.trim() ?? "");
}

function makeConfig(url: string, host: string, key: string, keyMode: RpcKeyMode): RpcConfig {
  const c: RpcConfig = Object.freeze({
    url,
    host,
    headers: Object.freeze<Record<string, string>>(keyMode === "header" ? { [RPC_API_KEY_HEADER]: key } : {}),
    keyMode,
    redact: (text: string) => redactSecret(text, keyMode === "none" ? "" : key),
  });
  if (keyMode === "query") {
    const u = new URL(url);
    u.searchParams.set(RPC_API_KEY_QUERY, key);
    requestUrls.set(c, u.href);
  }
  return c;
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** "scheme://authority" with an "@" in the authority: userinfo, even an empty one ("https://@host"). */
const USERINFO = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i;

/** Visible ASCII only: a header value that cannot inject a line or carry a space or control character. */
const HEADER_TOKEN = /^[\x21-\x7e]{1,256}$/;

/**
 * Validates SOLANA_RPC_URL, SOLANA_RPC_API_KEY and SOLANA_RPC_KEY_MODE. Throws RpcConfigError, whose
 * message never contains any of their values. Missing URL: the public devnet endpoint, which takes no
 * key. SOLANA_RPC_KEY_MODE without a key is ignored (a rollback that forgets it still works).
 */
export function parseRpcConfig(env: RpcEnv): RpcConfig {
  const raw = env.SOLANA_RPC_URL?.trim() ?? "";
  const key = env.SOLANA_RPC_API_KEY?.trim() ?? "";
  const mode = env.SOLANA_RPC_KEY_MODE?.trim().toLowerCase() || "header";

  if (mode !== "header" && mode !== "query") {
    throw new RpcConfigError("SOLANA_RPC_KEY_MODE must be header (the default) or query");
  }
  if (key && !HEADER_TOKEN.test(key)) {
    throw new RpcConfigError("SOLANA_RPC_API_KEY must be one token of visible ASCII characters (no spaces or line breaks)");
  }
  if (key && key.length < MIN_KEY_LENGTH) {
    throw new RpcConfigError(`SOLANA_RPC_API_KEY is shorter than ${MIN_KEY_LENGTH} characters: not a provider key`);
  }
  if (!raw) {
    // Never send a private key to the shared public endpoint.
    if (key) throw new RpcConfigError("SOLANA_RPC_API_KEY is set but SOLANA_RPC_URL is not: set the provider's endpoint too");
    return makeConfig(PUBLIC_DEVNET_RPC, new URL(PUBLIC_DEVNET_RPC).hostname, "", "none");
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

  return makeConfig(raw, u.hostname, key, key ? mode : "none");
}

/** An error as one text for a log line: name, message, code, stack and its cause chain (4 deep). */
export function errorText(e: unknown, depth = 0): string {
  if (depth > 4 || e === undefined || e === null) return "";
  if (!(e instanceof Error)) return String(e);
  const code = (e as { code?: unknown }).code;
  const stack = e.stack ?? `${e.name}: ${e.message}`;
  const cause = e.cause === undefined ? "" : `\ncaused by ${errorText(e.cause, depth + 1)}`;
  return `${typeof code === "string" ? `[${code}] ` : ""}${stack.includes(e.message) ? stack : `${e.name}: ${e.message}\n${stack}`}${cause}`;
}

/**
 * A copy of `e` without the key, or `e` itself when the key appears nowhere in it (its message, its
 * stack, its cause chain), so an ordinary error keeps its type (an AbortError stays one).
 */
export function redactedError(e: unknown, redact: (text: string) => string): unknown {
  const all = errorText(e);
  if (redact(all) === all) return e;
  if (!(e instanceof Error)) return new Error(redact(String(e)));
  const out = new Error(redact(e.message));
  out.name = e.name;
  out.stack = redact(e.stack ?? `${e.name}: ${e.message}`);
  if (e.cause !== undefined) out.cause = redactedError(e.cause, redact);
  return out;
}

/** Hop-by-hop or body-describing headers that no longer hold once the body is re-read and redacted. */
const DROPPED_RESPONSE_HEADERS = ["content-length", "content-encoding", "transfer-encoding"];

/**
 * The one fetch of every server-side RPC request (the shared Connection and the /api/rpc proxy), bound
 * to `config`'s endpoint: a request to any other URL is refused. It sends to the endpoint, with the
 * key in the api-key query parameter in query mode (the header comes from `config.headers`), and when
 * a key is configured nothing it returns or throws can carry the key: errors pass through
 * redactedError, the response body and status text through config.redact, and the returned Response
 * is a new one (its url is empty, never the request URL).
 */
export function rpcFetch(config: RpcConfig, fetchImpl: typeof fetch): typeof fetch {
  const endpoint = new URL(config.url).href;
  const target = requestUrls.get(config) ?? config.url;
  return async (input, init) => {
    const asked = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    let same = false;
    try {
      same = new URL(asked).href === endpoint;
    } catch {
      // not a URL: refused below
    }
    if (!same) throw new RpcConfigError("an RPC request was addressed to another URL than SOLANA_RPC_URL");
    let res: Response;
    let body: string;
    try {
      res = await fetchImpl(target, init);
      if (config.keyMode === "none") return res;
      body = await res.text();
    } catch (e) {
      throw redactedError(e, config.redact);
    }
    const headers = new Headers(res.headers);
    for (const h of DROPPED_RESPONSE_HEADERS) headers.delete(h);
    const empty = res.status === 204 || res.status === 205 || res.status === 304;
    return new Response(empty ? null : config.redact(body), { status: res.status, statusText: config.redact(res.statusText), headers });
  };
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
