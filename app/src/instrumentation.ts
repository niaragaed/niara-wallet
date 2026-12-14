// Runs once per server instance, before it serves its first request (Next.js calls register() at
// every cold start of a function instance). A throw here fails the instance's preparation, so it
// answers no request at all.

/**
 * W7h task C: the one runtime line of a cold start. Node.js bundles its own OpenSSL, so the build
 * log's `[pq-tls-check] RESULT node=… openssl=…` holds for the functions only if they run the same
 * pair: this line, in the runtime logs, shows the pair a function instance actually runs. Exactly two
 * fields, both public version strings; nothing about the request, the host or the environment.
 */
export function runtimeLine(versions: { node?: string; openssl?: string } = process.versions): string {
  return `[runtime] ${JSON.stringify({ node: versions.node ?? "unknown", openssl: versions.openssl ?? "unknown" })}`;
}

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  console.log(runtimeLine());
  // W7h task A: refuse to start with a SOLANA_RPC_URL that carries credentials (query string or
  // userinfo) or with an unusable SOLANA_RPC_API_KEY. The error names the rule, never the value.
  const { parseRpcConfig } = await import("./lib/server/rpc-config.ts");
  parseRpcConfig(process.env);
}
