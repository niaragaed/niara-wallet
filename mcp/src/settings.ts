// Runtime settings, all from environment variables (set in the MCP client's server config).
//
//   NIARA_RPC_URL                 Solana devnet RPC (default: the public devnet endpoint)
//   NIARA_WALLET                  wallet address or payment key the agent acts for (recommended); without it
//                                 the wallet is found on-chain on the first tool call, when the agent key is
//                                 registered on exactly one wallet
//   NIARA_APP_URL                 where approval links point (default https://wallet.niaraglobal.com)
//   NIARA_AGENT_HOME              folder of key.json (default ~/.niara-agent)
//   NIARA_ALLOW_LOCAL_VALIDATOR   "1": accept a local validator (127.0.0.1) instead of devnet; for tests
import { USDT_MINT } from "../../app/src/lib/config.ts";

export const DEFAULT_RPC_URL = "https://api.devnet.solana.com";
export const DEFAULT_APP_URL = "https://wallet.niaraglobal.com";

export interface Settings {
  rpcUrl: string;
  appUrl: string;
  /** Raw NIARA_WALLET value (address or alias), if set. */
  wallet: string | undefined;
  allowLocalValidator: boolean;
  usdtMint: typeof USDT_MINT;
}

const trimmed = (v: string | undefined) => (v && v.trim() !== "" ? v.trim() : undefined);

export function isLocalUrl(url: string): boolean {
  try {
    return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

export function loadSettings(env: NodeJS.ProcessEnv = process.env): Settings {
  const rpcUrl = trimmed(env.NIARA_RPC_URL) ?? DEFAULT_RPC_URL;
  const appUrl = (trimmed(env.NIARA_APP_URL) ?? DEFAULT_APP_URL).replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(appUrl);
  } catch {
    throw new Error(`NIARA_APP_URL is not a URL: ${appUrl}`);
  }
  // Approval links carry the agent's signed request; only send people to https (or local development).
  if (parsed.protocol !== "https:" && !isLocalUrl(appUrl)) throw new Error("NIARA_APP_URL must be https (or localhost)");
  const allowLocalValidator = env.NIARA_ALLOW_LOCAL_VALIDATOR === "1";
  if (allowLocalValidator && !isLocalUrl(rpcUrl)) {
    throw new Error("NIARA_ALLOW_LOCAL_VALIDATOR=1 only works with an RPC on 127.0.0.1 or localhost");
  }
  return { rpcUrl, appUrl, wallet: trimmed(env.NIARA_WALLET), allowLocalValidator, usdtMint: USDT_MINT };
}
