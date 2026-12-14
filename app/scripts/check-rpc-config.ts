// Build-time check of the server's RPC settings (W7h task A), run by `npm run build` before
// `next build`: a SOLANA_RPC_URL with a query string or userinfo, an unusable SOLANA_RPC_API_KEY, a
// key for a host it may not go to (W7i task A) or an unknown SOLANA_RPC_KEY_MODE (W7i task B) fails
// the build, so such a deployment is never produced (and the live one stays). The same rule runs again
// at every cold start (src/instrumentation.ts). Prints the RPC host and how the key travels only,
// never the URL's path or the key.
//
//   node scripts/check-rpc-config.ts
import { RpcConfigError, parseRpcConfig } from "../src/lib/server/rpc-config.ts";

try {
  const config = parseRpcConfig(process.env);
  const key = { header: "X-Api-Key header", query: "api-key query parameter (added by the server)", none: "no key header" }[config.keyMode];
  console.log(`[rpc-config] ok host=${config.host} ${key}`);
  if (config.keyMode === "none" && process.env.SOLANA_RPC_KEY_MODE?.trim()) {
    console.log("[rpc-config] note: SOLANA_RPC_KEY_MODE is set but SOLANA_RPC_API_KEY is not: ignored (delete it too)");
  }
} catch (e) {
  if (!(e instanceof RpcConfigError)) throw e;
  console.error(`[rpc-config] refused: ${e.message}`);
  process.exit(1);
}
