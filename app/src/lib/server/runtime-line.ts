// W7h task C: the one runtime line of a cold start (logged by src/instrumentation.ts). Node.js bundles
// its own OpenSSL, so the build log's `[pq-tls-check] RESULT node=… openssl=…` holds for the functions
// only if they run the same pair: this line, in the runtime logs, shows the pair a function instance
// actually runs. Exactly two fields, both public version strings; nothing about the request, the host
// or the environment. Node.js only (kept out of instrumentation.ts, which is bundled for Edge too).

export function runtimeLine(versions: { node?: string; openssl?: string } = process.versions): string {
  return `[runtime] ${JSON.stringify({ node: versions.node ?? "unknown", openssl: versions.openssl ?? "unknown" })}`;
}
