import { execFileSync } from "node:child_process";
import path from "node:path";
import type { NextConfig } from "next";

// The app imports the program client from ../client (one source of truth for
// the signed payload and instruction layouts). Turbopack's root is therefore the
// repository root, and @solana/web3.js is aliased to this app's copy so the
// client and the app share a single PublicKey class (on Vercel only app/ has
// node_modules).
const repoRoot = path.join(__dirname, "..");

// The build id of client error reports (src/lib/client-error.ts, W7g): the deployment's commit on
// Vercel, the checkout's commit locally, else "local". 12 hex characters, public by nature.
function buildId(): string {
  const explicit = process.env.NEXT_PUBLIC_NIARA_BUILD?.trim();
  if (explicit) return explicit;
  const sha = process.env.VERCEL_GIT_COMMIT_SHA?.trim();
  if (sha) return sha.slice(0, 12);
  try {
    return execFileSync("git", ["rev-parse", "--short=12", "HEAD"], { cwd: __dirname, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || "local";
  } catch {
    return "local";
  }
}

// Static security headers for every response. The Content-Security-Policy needs
// a per-request nonce, so it is set in src/proxy.ts.
const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  {
    key: "Permissions-Policy",
    value: [
      // The Pay screen scans QR codes with the camera; passkeys need WebAuthn.
      "camera=(self)",
      "publickey-credentials-get=(self)",
      "publickey-credentials-create=(self)",
      "microphone=()",
      "geolocation=()",
      "payment=()",
      "usb=()",
      "serial=()",
      "hid=()",
      "bluetooth=()",
      "midi=()",
      "magnetometer=()",
      "gyroscope=()",
      "accelerometer=()",
      "browsing-topics=()",
    ].join(", "),
  },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  env: { NEXT_PUBLIC_NIARA_BUILD: buildId() },
  outputFileTracingRoot: repoRoot,
  turbopack: {
    root: repoRoot,
    resolveAlias: {
      "@solana/web3.js": "./node_modules/@solana/web3.js",
    },
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // /sign is opened by https://niaraglobal.com with window.open and answers it with
      // postMessage, so it must keep its opener: Cross-Origin-Opener-Policy unsafe-none (the
      // default, stated here so nobody "hardens" it to same-origin, which would sever the opener).
      // MDN, Cross-Origin-Opener-Policy, "Opening with Window.open()": "If the new document has COOP
      // set to `unsafe-none` and the opener document has COOP set to either
      // `same-origin-allow-popups` or `noopener-allow-popups` => open the new document in the same
      // BCG", and with unsafe-none on both sides the opener is kept as well.
      // https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Cross-Origin-Opener-Policy
      // Framing stays refused (X-Frame-Options above, frame-ancestors 'none' in the CSP).
      { source: "/sign", headers: [{ key: "Cross-Origin-Opener-Policy", value: "unsafe-none" }] },
    ];
  },
};

export default nextConfig;
