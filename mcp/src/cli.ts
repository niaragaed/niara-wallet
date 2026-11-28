#!/usr/bin/env node
// niara-agent: the Niara Wallet connector for AI agents.
//
//   niara-agent            run the MCP server on stdio (what an MCP client launches)
//   niara-agent pubkey     print the agent's public key, so the owner can add it in the app
//   niara-agent help
import { loadOrCreateAgentKey } from "./key.ts";

export const USAGE = `niara-agent: use a Niara Wallet from an AI agent, with limits the owner set.

  niara-agent           run the MCP server (stdio)
  niara-agent pubkey    print the agent's public key
  niara-agent help      this text

The agent key lives in ~/.niara-agent/key.json (override the folder with NIARA_AGENT_HOME).
It is created on first run and never printed. Only the public key is shown.
The agent pays its own network fees: fund the public key with about 0.02 devnet SOL.
Testnet only: Solana devnet, test tokens with no value.`;

async function serve(): Promise<number> {
  // Loaded only here: `pubkey` and `help` stay instant and need no network.
  const [{ Connection }, { StdioServerTransport }, { NiaraAgent }, { createServer }, { loadSettings }] = await Promise.all([
    import("@solana/web3.js"),
    import("@modelcontextprotocol/sdk/server/stdio.js"),
    import("./agent.ts"),
    import("./server.ts"),
    import("./settings.ts"),
  ]);
  const settings = loadSettings();
  // stdout belongs to the MCP protocol: every message of ours goes to stderr.
  const { keypair, created, file } = loadOrCreateAgentKey();
  if (created) {
    console.error(`niara-agent: created a new agent key at ${file}`);
    console.error(`niara-agent: public key ${keypair.publicKey.toBase58()}: the owner adds it in the app, and it needs about 0.02 devnet SOL for fees`);
  }
  const agent = new NiaraAgent({ settings, keypair, connection: new Connection(settings.rpcUrl, "confirmed") });
  await createServer(agent).connect(new StdioServerTransport());
  // Host only: an RPC URL may carry an API key in its path or query.
  console.error(`niara-agent: ready (agent ${keypair.publicKey.toBase58()}, rpc ${new URL(settings.rpcUrl).host})`);
  // Keep running until the client closes stdin.
  return new Promise<number>((resolve) => process.stdin.on("close", () => resolve(0)));
}

async function main(argv: string[]): Promise<number> {
  const cmd = argv[0] ?? "serve";
  switch (cmd) {
    case "pubkey": {
      const { keypair, created, file } = loadOrCreateAgentKey();
      console.log(keypair.publicKey.toBase58());
      if (created) console.error(`niara-agent: created a new agent key at ${file}`);
      console.error(
        "niara-agent: add this key as an agent in the Niara Wallet app (Agents), and send it about 0.02 devnet SOL for fees.",
      );
      return 0;
    }
    case "serve":
      return serve();
    case "help":
    case "--help":
    case "-h":
      console.log(USAGE);
      return 0;
    default:
      console.error(`niara-agent: unknown command "${cmd}"\n\n${USAGE}`);
      return 2;
  }
}

process.exitCode = await main(process.argv.slice(2));
