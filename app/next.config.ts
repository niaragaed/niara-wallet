import path from "node:path";
import type { NextConfig } from "next";

// The app imports the program client from ../client (one source of truth for
// the signed payload and instruction layouts). Turbopack's root is therefore the
// repository root, and @solana/web3.js is aliased to this app's copy so the
// client and the app share a single PublicKey class (on Vercel only app/ has
// node_modules).
const repoRoot = path.join(__dirname, "..");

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
  outputFileTracingRoot: repoRoot,
  turbopack: {
    root: repoRoot,
    resolveAlias: {
      "@solana/web3.js": "./node_modules/@solana/web3.js",
    },
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
