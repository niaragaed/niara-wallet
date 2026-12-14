// Runs once per server instance, before it serves its first request (Next.js calls register() at
// every cold start of a function instance). A throw here fails the instance's preparation, so it
// answers no request at all. This file is bundled for the Edge runtime too: Node.js-only code is
// imported inside the "nodejs" branch.

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // W7h task C: one [runtime] {"node":…,"openssl":…} line per instance (lib/server/runtime-line.ts).
  const { runtimeLine } = await import("./lib/server/runtime-line.ts");
  console.log(runtimeLine());
  // W7h task A: refuse to start with a SOLANA_RPC_URL that carries credentials (query string or
  // userinfo) or with an unusable SOLANA_RPC_API_KEY. The error names the rule, never the value.
  const { parseRpcConfig } = await import("./lib/server/rpc-config.ts");
  parseRpcConfig(process.env);
}
