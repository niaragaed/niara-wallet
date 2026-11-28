// Content-Security-Policy, built per request by src/proxy.ts with a fresh nonce.
// connect-src lists only what the app calls: its own API routes and the public
// devnet RPC (HTTPS, plus WebSocket for transaction confirmation).
import { PUBLIC_RPC_URL } from "../config.ts";

export function originOf(url: string): string | null {
  try {
    const u = new URL(url);
    return ["https:", "http:", "wss:", "ws:"].includes(u.protocol) ? u.origin : null;
  } catch {
    return null;
  }
}

/** The WebSocket origin @solana/web3.js derives from an HTTP(S) RPC URL. */
export function wsOriginOf(url: string): string | null {
  if (!originOf(url)) return null;
  const u = new URL(url);
  if (u.protocol === "ws:" || u.protocol === "wss:") return u.origin;
  const scheme = u.protocol === "https:" ? "wss:" : "ws:";
  return `${scheme}//${u.hostname}${u.port ? `:${Number(u.port) + 1}` : ""}`;
}

export function connectOrigins(): string[] {
  return [originOf(PUBLIC_RPC_URL), wsOriginOf(PUBLIC_RPC_URL)].filter((o): o is string => o !== null);
}

export function buildCsp({
  nonce,
  dev,
  connect,
  upgradeInsecure = !dev,
}: {
  nonce: string;
  dev: boolean;
  connect: readonly string[];
  /** Off for http://localhost (production build run locally). */
  upgradeInsecure?: boolean;
}): string {
  const directives: string[][] = [
    ["default-src", "'self'"],
    ["script-src", "'self'", `'nonce-${nonce}'`, "'strict-dynamic'", ...(dev ? ["'unsafe-eval'"] : [])],
    ["style-src", "'self'", "'unsafe-inline'"],
    // QR codes are rendered as data: SVG; the camera preview uses blob:/mediastream.
    ["img-src", "'self'", "data:", "blob:"],
    ["media-src", "'self'", "blob:", "mediastream:"],
    ["font-src", "'self'"],
    ["connect-src", "'self'", ...connect],
    ["worker-src", "'self'", "blob:"],
    ["manifest-src", "'self'"],
    ["frame-src", "'none'"],
    ["object-src", "'none'"],
    ["base-uri", "'self'"],
    ["form-action", "'self'"],
    // A wallet must never be framed (clickjacking).
    ["frame-ancestors", "'none'"],
  ];
  const parts = directives.map((d) => d.join(" "));
  if (upgradeInsecure) parts.push("upgrade-insecure-requests");
  return parts.join("; ");
}
