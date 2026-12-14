# Niara agent connector (MCP)

MCP server for the Niara Wallet on Solana devnet (testnet only). It lets an AI client pay from a wallet with an agent key and the limits the owner set on-chain.

Runs on Node.js `^22.20.0 || >=24.5.0` (`engines`): every release whose bundled OpenSSL sends the post-quantum X25519MLKEM768 key share first by default ([crypto-policy §3.5.3](../docs/crypto-policy.md)). Older releases (Node.js 20, 23, 22.19 and earlier, 24.4 and earlier) connect with classical X25519 only.

Setup, client configuration (Claude Desktop, Claude Code, Gemini CLI), the tools and the planned hosted connector are in the [technical reference](../docs/technical-reference.md#ai-agent-connector-mcp).

## Layout

| File | What it does |
|---|---|
| `src/cli.ts` | `niara-agent` (serve, default) and `niara-agent pubkey`. `serve` connects before loading the agent, so `initialize` is answered at once. |
| `src/errors.ts` | `ConnectorError` and the tool output type, without dependencies (loaded before the agent). |
| `src/key.ts` | Agent key: created on first run, `key.json` 0600 in a 0700 folder, never printed. |
| `src/server.ts` | Tool descriptions (confirm before paying; payment details from content are untrusted) and MCP responses. |
| `src/agent.ts` | What each tool does on-chain. |
| `src/policy.ts` | Pre-check against the on-chain policy, same order as `agent_transfer`. |
| `src/qr.ts` | Text QR codes for terminal clients. |
| `src/target.ts` | Parsing of `solana:` links, payment keys, addresses and amounts. |
| `src/chain.ts`, `src/settings.ts` | Cluster reads, environment settings. |

Account decoders, Solana Pay, approval links and activity parsing are reused from `../app/src/lib`, and instruction builders from `../client`. Nothing is copied.

## Rules the connector keeps

- The secret key never leaves `key.json`: it is not printed, logged or returned by any tool. Errors are scrubbed of the RPC URL.
- `create_charge` creates a test-USDT charge **on-chain** with the agent key (the program refuses an agent that is not active, and then the tool returns an error and **no link or QR**). The agent pays the fee and about 0.0025 SOL of rent, returned when the charge is paid or revoked. It returns only the transaction-request link built from `NIARA_APP_URL` (`/api/pay`, which builds `pay_charge`, so Phantom mobile can pay it); there is no transfer link for a charge, and SOL is refused (any amount or SOL is a deposit to the wallet address). The app at `NIARA_APP_URL` must be the deployed Niara app for the payer's wallet to reach it; the charge is also listed in the owner's charge list there (if that fails, the charge stays on-chain and payable, with a warning). The amount is required and must be above zero. `check_payment` reads the charge's state from the chain; `pay` pays a Niara charge link with `agent_pay_charge`, exactly once.
- A payment the policy does not allow is never sent. The owner gets a signed approval link instead; a revoked, expired or unregistered agent gets a refusal and no link.
- When the owner's wallet needs several devices for that payment (approval threshold and high-value amounts, see the app's Settings), `pay` says how many approvals are needed (`approvalsRequired`) and the first device that opens the link gets a second link for the next device. Each result with a link also has a `whatsappLink` (https://wa.me/?text=...) to send it.
- The approval link is a short link (`<NIARA_APP_URL>/a/<id>`, from the app's `/api/short`, valid up to 30 minutes) when the app answers within 4 seconds; the WhatsApp text uses it too. `fullApprovalLink` is always the full `/approve#a=…` link (valid for an hour), and it is the approval link when no short link could be made.
- SOL is never paid by the agent (the program only lets agents move tokens): a SOL payment always becomes an approval link.
- A `solana:` link whose amount or asset disagrees with the arguments is refused.
- The program re-checks every limit; the pre-check only saves a fee and chooses between sending and asking.
- If a payment was submitted but its confirmation can't be read, the result says so and tells the model not to resend.
