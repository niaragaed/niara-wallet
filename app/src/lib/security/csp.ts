// Content-Security-Policy, built per request by src/proxy.ts with a fresh nonce.
// connect-src is 'self' plus the exchange engine's origin when NEXT_PUBLIC_ENGINE_URL is set (the
// passkey re-check after a device removal, lib/engine.ts). The browser reads the chain through the
// same-origin /api/rpc proxy, so no RPC origin (HTTPS or WebSocket) is listed.
import { engineConnectOrigins } from "../engine.ts";

/** Extra connect-src origins: the engine's, if configured. */
export function connectOrigins(): string[] {
  return engineConnectOrigins();
}

/**
 * The charge page /c/<reference> only: WalletConnect (Reown AppKit), per Reown's partial CSP
 * (docs.reown.com/advanced/security/content-security-policy). Every other page keeps 'self'.
 * Trezor Connect 10 opens a popup (suite.trezor.io), which this page's CSP does not govern.
 */
export const WALLETCONNECT_CSP = {
  connect: [
    "https://rpc.walletconnect.com", "https://rpc.walletconnect.org",
    "https://relay.walletconnect.com", "https://relay.walletconnect.org",
    "wss://relay.walletconnect.com", "wss://relay.walletconnect.org",
    "https://pulse.walletconnect.com", "https://pulse.walletconnect.org",
    "https://api.web3modal.com", "https://api.web3modal.org",
    "https://keys.walletconnect.com", "https://keys.walletconnect.org",
    "https://notify.walletconnect.com", "https://notify.walletconnect.org",
    "https://echo.walletconnect.com", "https://echo.walletconnect.org",
    "https://push.walletconnect.com", "https://push.walletconnect.org",
  ],
  img: [
    "https://walletconnect.org", "https://walletconnect.com",
    "https://secure.walletconnect.com", "https://secure.walletconnect.org",
    "https://api.web3modal.com", "https://api.web3modal.org",
  ],
  frame: ["https://verify.walletconnect.com", "https://verify.walletconnect.org", "https://secure.walletconnect.com", "https://secure.walletconnect.org"],
  font: ["https://fonts.reown.com", "https://fonts.gstatic.com"],
  style: ["https://fonts.googleapis.com"],
} as const;

export function buildCsp({
  nonce,
  dev,
  connect,
  upgradeInsecure = !dev,
  walletConnect = false,
}: {
  nonce: string;
  dev: boolean;
  connect: readonly string[];
  /** Add the WalletConnect origins (the charge page only). */
  walletConnect?: boolean;
  /** Off for http://localhost (production build run locally). */
  upgradeInsecure?: boolean;
}): string {
  const wc = (k: keyof typeof WALLETCONNECT_CSP): readonly string[] => (walletConnect ? WALLETCONNECT_CSP[k] : []);
  const directives: string[][] = [
    ["default-src", "'self'"],
    ["script-src", "'self'", `'nonce-${nonce}'`, "'strict-dynamic'", ...(dev ? ["'unsafe-eval'"] : [])],
    ["style-src", "'self'", "'unsafe-inline'", ...wc("style")],
    // QR codes are rendered as data: SVG; the camera preview uses blob:/mediastream.
    ["img-src", "'self'", "data:", "blob:", ...wc("img")],
    ["media-src", "'self'", "blob:", "mediastream:"],
    ["font-src", "'self'", ...wc("font")],
    ["connect-src", "'self'", ...connect, ...wc("connect")],
    ["worker-src", "'self'", "blob:"],
    ["manifest-src", "'self'"],
    walletConnect ? ["frame-src", ...WALLETCONNECT_CSP.frame] : ["frame-src", "'none'"],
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
