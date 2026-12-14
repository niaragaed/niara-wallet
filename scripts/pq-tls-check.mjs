#!/usr/bin/env node
// pq-tls-check.mjs (W7f task D): does this Node.js reach the app's store and RPC over TLS 1.3 with the
// hybrid post-quantum key exchange X25519MLKEM768?
//
// For the hosts of KV_REST_API_URL (or UPSTASH_REDIS_REST_URL) and SOLANA_RPC_URL, plus any host given
// as an argument ("host" or "label=host", W7g: e.g. to compare RPC providers without any key), it
// opens three TLS 1.3 connections to port 443:
//   pq-only   offers ONLY X25519MLKEM768. Success proves both sides: this Node/OpenSSL can offer the
//             group and the server accepts it (a server that does not would answer with a
//             HelloRetryRequest for a group we did not offer, and the handshake fails).
//   default   Node's default groups, as the app's fetch() uses them: which group the server picked.
//   classical offers ONLY X25519: the control, so a pq-only failure is not mistaken for "host down".
//
// It prints hostnames only: never a path, query, token or key (an RPC URL may still carry an API key in
// its path until the move to Helius). SOLANA_RPC_URL is read with the server's own rule
// (app/src/lib/server/rpc-config.ts, W7h): one with a query string or userinfo is refused, reported as
// "rpc=refused-url" and never contacted; so is one with a SOLANA_RPC_API_KEY whose host is not one the key
// may go to (W7i task A). The key itself is only checked, never sent or printed: it never sends an HTTP
// request, so no credential leaves this process. It always exits 0
// (it runs inside the Vercel build, which it must never fail); the verdict is in the output.
//
// The line to look for in a build log:
//   [pq-tls-check] RESULT node=<version> openssl=<version> <label>=<host>:<verdict> ...
// where <verdict> is "pq-accepted", "pq-refused" (classical works, the hybrid does not),
// "client-cannot-offer" (this OpenSSL lacks the group) or "unreachable"; and, for rpc only, "refused-url"
// (SOLANA_RPC_URL carries credentials, or SOLANA_RPC_API_KEY is set for a host it may not go to: the build
// fails right after, scripts/check-rpc-config.ts).
import tls from "node:tls";
import { RpcConfigError, parseRpcConfig } from "../app/src/lib/server/rpc-config.ts";

const PORT = 443;
const TIMEOUT_MS = 5000;
const PQ_GROUP = "X25519MLKEM768";

/** The hostname of a URL-valued environment variable, or null. Never returns any other part of it. */
function hostOf(value) {
  if (!value) return null;
  try {
    const u = new URL(value);
    return u.protocol === "https:" || u.protocol === "rediss:" ? u.hostname : null;
  } catch {
    return null;
  }
}

/**
 * An extra target from the command line (W7g): "host" or "label=host", e.g. "helius-devnet=devnet.helius-rpc.com".
 * Only bare hostnames are accepted (letters, digits, dots, dashes): a URL is refused, so an API key that
 * travels in a URL's path or query can never be passed in, let alone printed. Returns [label, host] or null.
 */
export function parseHostArg(arg) {
  const m = /^(?:([a-z0-9][a-z0-9_-]{0,39})=)?([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)$/i.exec(String(arg));
  return m ? [m[1] ?? "host", m[2].toLowerCase()] : null;
}

const REFUSED = Symbol("refused");

/**
 * SOLANA_RPC_URL's host under the server's rule (the whole RPC configuration, key included): null when
 * unset or not https, REFUSED when the server would refuse it. Prints the rule only, never a value.
 */
export function rpcHost(env = process.env) {
  if (!env.SOLANA_RPC_URL?.trim()) return null;
  try {
    const { url, host } = parseRpcConfig(env);
    return url.startsWith("https:") ? host : null;
  } catch (e) {
    if (!(e instanceof RpcConfigError)) throw e;
    console.log(`[pq-tls-check] rpc: refused, not contacted: ${e.message}`);
    return REFUSED;
  }
}
export { REFUSED };

/** A short, safe description of a TLS error: its code and OpenSSL reason, nothing from the URL. */
function why(e) {
  const code = e?.code ?? "error";
  const reason = typeof e?.reason === "string" ? e.reason : typeof e?.message === "string" ? e.message.split("\n")[0].slice(0, 120) : "";
  return `${code}${reason ? ` (${reason})` : ""}`;
}

/** One TLS 1.3 handshake offering `groups` (undefined: Node's defaults). Resolves; never rejects. */
function handshake(host, groups) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (r, socket) => {
      if (done) return;
      done = true;
      socket?.destroy();
      resolve(r);
    };
    let socket;
    try {
      socket = tls.connect({
        host,
        port: PORT,
        servername: host,
        minVersion: "TLSv1.3",
        maxVersion: "TLSv1.3",
        ...(groups ? { ecdhCurve: groups } : {}),
        ALPNProtocols: ["http/1.1"],
      });
    } catch (e) {
      // OpenSSL refuses a group it does not know before any packet is sent.
      return finish({ ok: false, client: true, error: why(e) });
    }
    socket.setTimeout(TIMEOUT_MS, () => finish({ ok: false, error: "timeout" }, socket));
    socket.once("secureConnect", () => {
      const key = typeof socket.getEphemeralKeyInfo === "function" ? socket.getEphemeralKeyInfo() : null;
      finish({ ok: true, protocol: socket.getProtocol(), cipher: socket.getCipher()?.name ?? "?", group: key?.name ?? null, authorized: socket.authorized }, socket);
    });
    socket.once("error", (e) => finish({ ok: false, client: /unsupported|unknown group|no suitable|curve/i.test(String(e?.message)), error: why(e) }, socket));
  });
}

function verdict(pq, classical) {
  if (pq.ok) return "pq-accepted";
  if (pq.client) return "client-cannot-offer";
  if (classical.ok) return "pq-refused";
  return "unreachable";
}

// Node's getEphemeralKeyInfo() names classical (EC)DH groups only; for the hybrid it returns nothing.
const describe = (r) =>
  r.ok
    ? `ok ${r.protocol} ${r.cipher} group=${r.group ?? "unnamed (Node names classical groups only)"}${r.authorized ? "" : " (certificate NOT verified)"}`
    : `failed: ${r.error}`;

async function main() {
  const targets = [];
  const kv = hostOf(process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL);
  targets.push(["kv", kv], ["rpc", rpcHost()]);
  for (const arg of process.argv.slice(2)) {
    const t = parseHostArg(arg);
    if (t) targets.push(t);
    else console.log(`[pq-tls-check] ignored an argument that is not a bare hostname or label=hostname`);
  }

  console.log(`[pq-tls-check] node=${process.versions.node} openssl=${process.versions.openssl} vercel=${process.env.VERCEL ? `yes (${process.env.VERCEL_ENV ?? "?"}, region ${process.env.VERCEL_REGION ?? "?"})` : "no"}`);
  const summary = [];
  for (const [label, host] of targets) {
    if (host === REFUSED) {
      summary.push(`${label}=refused-url`);
      continue;
    }
    if (!host) {
      console.log(`[pq-tls-check] ${label}: not set (or not an https URL), skipped`);
      summary.push(`${label}=unset`);
      continue;
    }
    const pq = await handshake(host, PQ_GROUP);
    const def = await handshake(host, undefined);
    const classical = await handshake(host, "X25519");
    console.log(`[pq-tls-check] ${label} ${host}: pq-only(${PQ_GROUP}) ${describe(pq)}`);
    console.log(`[pq-tls-check] ${label} ${host}: default groups ${describe(def)}`);
    console.log(`[pq-tls-check] ${label} ${host}: classical-only(X25519) ${describe(classical)}`);
    summary.push(`${label}=${host}:${verdict(pq, classical)}`);
  }
  console.log(`[pq-tls-check] RESULT node=${process.versions.node} openssl=${process.versions.openssl} ${summary.join(" ")}`);
}

// Run only as a script, so a unit test can import parseHostArg without opening connections.
if (process.argv[1]?.endsWith("pq-tls-check.mjs")) main().catch((e) => console.log(`[pq-tls-check] RESULT check-error ${why(e)}`)).finally(() => process.exit(0));
