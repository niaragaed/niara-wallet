#!/usr/bin/env node
// niara-agent: the Niara Wallet connector for AI agents.
//
//   niara-agent            run the MCP server on stdio (what an MCP client launches)
//   niara-agent pubkey     print the agent's public key, so the owner can add it in the app
//   niara-agent help
// key.ts (and @solana/web3.js) load only where needed: `serve` must answer the client at once.

export const USAGE = `niara-agent: use a Niara Wallet from an AI agent, with limits the owner set.

  niara-agent           run the MCP server (stdio)
  niara-agent pubkey    print the agent's public key
  niara-agent help      this text

The agent key lives in ~/.niara-agent/key.json (override the folder with NIARA_AGENT_HOME).
It is created on first run and never printed. Only the public key is shown.
The agent pays its own network fees: fund the public key with about 0.02 devnet SOL.
Testnet only: Solana devnet, test tokens with no value.`;

const log = (message: string) => console.error(`niara-agent: ${message}`);

async function serve(): Promise<number> {
  // Answer the client's initialize at once: only the MCP SDK and the tool descriptions load before
  // connecting. The agent (settings, key file, @solana/web3.js, the app libraries) loads after the
  // handshake, and the wallet is looked up on the first tool call, so nothing here touches the network.
  const started = Date.now();
  const [{ StdioServerTransport }, { createServer }] = await Promise.all([
    import("@modelcontextprotocol/sdk/server/stdio.js"),
    import("./server.ts"),
  ]);
  let loading: Promise<import("./agent.ts").NiaraAgent> | null = null;
  const loadAgent = () =>
    (loading ??= (async () => {
      const [{ Connection }, { NiaraAgent }, { loadSettings }, { ConnectorError }, { loadOrCreateAgentKey }] = await Promise.all([
        import("@solana/web3.js"),
        import("./agent.ts"),
        import("./settings.ts"),
        import("./errors.ts"),
        import("./key.ts"),
      ]);
      let settings;
      try {
        settings = loadSettings();
      } catch (e) {
        // A setting the user must fix: say so in the tool result too.
        throw new ConnectorError(`niara-agent settings: ${e instanceof Error ? e.message : String(e)}`);
      }
      // stdout belongs to the MCP protocol: every message of ours goes to stderr.
      const { keypair, created, file } = loadOrCreateAgentKey();
      if (created) {
        log(`created a new agent key at ${file}`);
        log(`public key ${keypair.publicKey.toBase58()}: the owner adds it in the app, and it needs about 0.02 devnet SOL for fees`);
      }
      // Host only: an RPC URL may carry an API key in its path or query.
      log(
        `agent ${keypair.publicKey.toBase58()} loaded in ${Date.now() - started} ms (rpc ${new URL(settings.rpcUrl).host}, wallet ${settings.wallet ?? "found on the first tool call"})`,
      );
      return new NiaraAgent({ settings, keypair, connection: new Connection(settings.rpcUrl, "confirmed"), log });
    })().catch((e: unknown) => {
      loading = null;
      log(`could not load the agent: ${e instanceof Error ? e.message : String(e)}`);
      throw e;
    }));

  const server = createServer(loadAgent, { secrets: [process.env.NIARA_RPC_URL?.trim() ?? ""] });
  // Warm up once the client is initialized (local work only); errors surface on the first tool call.
  server.server.oninitialized = () => void loadAgent().catch(() => {});
  await server.connect(new StdioServerTransport());
  log(`ready in ${Date.now() - started} ms; the wallet is looked up on the first tool call`);
  // Keep running until the client closes stdin.
  return new Promise<number>((resolve) => process.stdin.on("close", () => resolve(0)));
}

async function main(argv: string[]): Promise<number> {
  const cmd = argv[0] ?? "serve";
  switch (cmd) {
    case "pubkey": {
      const { loadOrCreateAgentKey } = await import("./key.ts");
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
