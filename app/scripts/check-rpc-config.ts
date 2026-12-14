// Build-time check of the server's RPC settings (W7h task A), run by `npm run build` before
// `next build`: a SOLANA_RPC_URL with a query string or userinfo, or an unusable SOLANA_RPC_API_KEY,
// fails the build, so such a deployment is never produced (and the live one stays). The same rule
// runs again at every cold start (src/instrumentation.ts). Prints the RPC host only, never the URL's
// path or the key.
//
//   node scripts/check-rpc-config.ts
import { RpcConfigError, parseRpcConfig } from "../src/lib/server/rpc-config.ts";

try {
  const config = parseRpcConfig(process.env);
  const key = config.headers["X-Api-Key"] ? "X-Api-Key header" : "no key header";
  console.log(`[rpc-config] ok host=${config.host} ${key}`);
} catch (e) {
  if (!(e instanceof RpcConfigError)) throw e;
  console.error(`[rpc-config] refused: ${e.message}`);
  process.exit(1);
}
