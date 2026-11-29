// Content-Security-Policy, built per request by src/proxy.ts with a fresh nonce.
// connect-src is 'self' only: the browser reads the chain through the
// same-origin /api/rpc proxy, so no RPC origin (HTTPS or WebSocket) is listed.

/** Extra connect-src origins: none. */
export function connectOrigins(): string[] {
  return [];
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
