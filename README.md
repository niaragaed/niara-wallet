# Niara Wallet

A smart wallet on Solana where the account is an on-chain program account (a PDA) controlled by passkeys (secp256r1 / WebAuthn). The wallet's authority is a list of up to four passkey public keys; each private key stays in the user's device or password manager, so Niara holds no part of any key and there is no seed phrase. A relayer only pays transaction fees and rent, and the program gives it no authority over the wallet. AI agents get their own ed25519 key with limits enforced on-chain; above a limit the agent cannot pay and can only produce an approval link for the owner to sign with a passkey.

> **Testnet only.** Solana devnet, test stablecoins and test passkeys. Nothing here has real value. Not audited. See [Known limitations](#known-limitations).

Built for the Solana Brasil + Dev3pack hackathon (Nov 27-29, 2026).

Who the product is for, how the Nia-Orb serves lay users, the testnet-only simulation agents and the Statement (Extrato) rules: [docs/product-principles.md](docs/product-principles.md).

## Live demo (devnet)

- Web app: https://wallet.niaraglobal.com
- Program ID: [`62hYjowYhyhzWNTxMeoNi4fzABn6LaS3qvGeCfitXYSA`](https://explorer.solana.com/address/62hYjowYhyhzWNTxMeoNi4fzABn6LaS3qvGeCfitXYSA?cluster=devnet)
- Tokens: the charge currencies of devnet, test tokens with no value, from the one allowlist per cluster (`app/src/lib/currencies.ts`): a **test USDT** (Token-2022, 6 decimals, mint [`8iWQ7VxYrkUv471vEoZ664eLwDzWinPiCJpRvcTUA24y`](https://explorer.solana.com/address/8iWQ7VxYrkUv471vEoZ664eLwDzWinPiCJpRvcTUA24y?cluster=devnet)) and three classic SPL Token mints named "Niara test USDC", "Niara test EURC" and "Niara test BRS", with the real tokens' decimals ([`5f6Sex…9opmx`](https://explorer.solana.com/address/5f6SexDbXjjU27W2ybYhzbp5gZe3tUSntvS8jhu9opmx?cluster=devnet), [`8oqifg…kim2i`](https://explorer.solana.com/address/8oqifgS9dT8iXEG595jHTUuszVSx5kWDyTQkqJVkim2i?cluster=devnet), [`3H1zXg…T9xy`](https://explorer.solana.com/address/3H1zXgUGagnDW34hpyQhwZPrYmN1SKN13W5RDQ92T9xy?cluster=devnet); see [docs/devnet-deploy.md](docs/devnet-deploy.md#w4-test-mints-2026-12-05)). The faucet hands out 100 of any of them, once per wallet per token per day.

Three devnet transactions, each fetched with `getTransaction` on 2026-11-28 and confirmed successful:

| What | Amount | Transaction |
|---|---|---|
| An agent's payment above its limit, approved with a passkey through a short link. The transaction carries a secp256r1 passkey verification and the wallet program's instruction, and moves test USDT out of a Niara wallet. | 25 test USDT | [`5YoTyS48…FDKJ2`](https://explorer.solana.com/tx/5YoTyS48a8XSnWnwRrsUsJZWzwRix9EvGJDSHYRdvSMzNaf9eSqWwXDTbyNgrjKJ3nYWHMgx9VQQe189qEaFDKJ2?cluster=devnet) |
| A charge paid from Phantom mobile through a Solana Pay transaction request. A system-owned account (not a Niara wallet) pays a Niara wallet; the instructions are an associated-token-account `CreateIdempotent` and a Token-2022 `transfer_checked`, the shape `/api/pay` builds. | 1 test USDT | [`1232EvLj…zdcg`](https://explorer.solana.com/tx/1232EvLjn9vjeaRdoAQVH3Hz3a8f96FcvmSEixmUJPZPMPyCZsvyVDqneVnqWnE24db4C6y4S6XCQ3CiL1WPzdcg?cluster=devnet) |
| The charge "café", paid by a second Niara wallet with its passkey (secp256r1 verification plus the wallet program). | 5 test USDT | [`5KMFWMAJ…Bdui8Dz`](https://explorer.solana.com/tx/5KMFWMAJESm2F9XXSUDo4rh4DrbG6oAgA12nLaPG1aBfwPD84kunCipyjPdEk6SEFzHNdab4qdEu5baLBbdUi8Dz?cluster=devnet) |

The chain shows the amounts, the accounts and the programs. It does not show the charge label ("café"), that the 1 USDT payer was Phantom mobile, or that the first approval came through a short link; those come from the demo itself.

## Features

- **Passkey creation.** The wallet is created with a passkey (Face ID, Touch ID, Windows Hello, Android, a security key). A returning device signs in with the passkey alone.
- **1 to 4 devices.** The user picks the number of approving devices at creation (1 is preselected) and can change it later in Settings. More devices are added through a `/join` link and approved on a device already in the wallet.
- **Daily allowance for single-device spending.** Per asset (test USDT and SOL), a wallet with a threshold above 1 lets one device spend up to a daily allowance; above it, the threshold number of devices must sign.
- **Revoke with one signature, everything else with the threshold.** Revoking an agent or a token delegation needs one device. Adding or removing a device, adding or changing an agent, delegating tokens, changing the policy, and transfers above the allowance need the threshold.
- **Payment aliases.** A handle such as `niarateste.pc` (3-32 characters from `a-z 0-9 . _ -`) points to a wallet. It can be used as the target of a payment. *Phase 2b (on devnet since 2026-12-04):* the program refuses new handles that end like a domain or a name-service name (`.sol`, `.eth`, `.com`, `.bnb`, `.xyz`, `.app`, ...) or match a reserved name (banks and payment brands, Niara's names, `admin`, `support`, `suporte`), digit lookalikes of the whole handle included (`n1ara`, `5uporte`), compiled into the program with the reserved names kept as sha256 hashes. Aliases registered before keep working, with a warning wherever they are shown.
- **Token delegation, scoped (phase 2b, on devnet since 2026-12-04).** A wallet can let only a Niara settlement authority compiled into the program (devnet: the Solana Exchange vault authority) take up to an amount of test USDT until a date at most 30 days away. Granting needs the approval threshold and shows a warning (outside the daily allowance and every agent's limits); revoking needs one device; after the expiry anyone can end it on-chain (`expire_delegation`), the record's rent going back to its payer.
- **Device history (phase 2b, on devnet since 2026-12-04).** Every device added or removed is written with the chain clock to a `["device_history", wallet]` account (at most 64 entries), so a record a device signed before its removal still verifies, however it was removed, and a record dated after the removal is refused.
- **Charge currencies.** A charge is in one currency of the cluster's allowlist (`app/src/lib/currencies.ts`), the only module that makes a token chargeable: USDT and USDC first, also EURC and BRS (EURCV was removed on 2026-12-06; BRLA is out until its issuer publishes an official Solana mint). It replaces the old "charges only in USDT" rule. The token program is read from the mint account (SPL Token or Token-2022), decimals come from the mint, and each currency has its own limit (USD 10,000, EUR 9,000, BRL 50,000 by default, configurable). Mainnet mints are listed as data only, each with its issuer's page ([spec §15.7](docs/program-v2-spec.md#157-charge-currencies-w4-decided-2026-12-05)). A plain transfer or an exchange withdrawal is a deposit and never closes a charge.
- **Solana Pay and on-chain charges.** A Charge asks for an exact amount in one allowlisted currency with a fresh reference. **The charge is an account of the Niara program** (`["charge", wallet, reference]`): it exists while the charge is open, and it is closed in the same instruction that pays it (`pay_charge`, or `PayCharge` from a Niara wallet, or `agent_pay_charge` from an agent within its limits) or revokes it. A second payment, or the payment of a revoked charge, fails in the program because the account no longer exists. A charge is paid only through its Solana Pay *transaction request* (`/api/pay`, which builds `pay_charge` and works in Phantom mobile) or the Niara app; there is no transfer link for a charge. "Receive any amount" is the plain address QR: what arrives that way is a **deposit, not a charge**, and never closes one, even with the right amount or the reference. Status always comes from the chain: account open = Open; closed = the `ChargePaid` or `ChargeRevoked` event found through the reference. **Charges never expire.** The owner's list (Upstash) keeps only which references a wallet has and their label and message, which readers check against the label hash on-chain; charges from before charges moved on-chain show as "Old charge: create it again" and are not payable. One passkey tap registers a non-extractable P-256 key of the device on-chain as a **charges session key** for 12 hours: it creates and revokes charges with no passkey prompt (the program checks it through the secp256r1 precompile) and can never move funds; it stops working at once if its device is removed. The owner can name agents on `/agents` (signed; shown only when the signature verifies, as a label, never as proof of identity). Pay scans a QR, a pasted `solana:` link or a payment alias.
- **MCP server `niara-agent`.** Lets an AI client use the wallet through an agent key, never the owner's passkey. Tools: `wallet_status`, `pay`, `create_charge`, `check_payment`, `recent_activity`. `create_charge` creates the charge on-chain with the agent's own key (the program refuses an inactive agent, and then no link or QR is returned); `check_payment` reads the charge's state from the chain; `pay` pays a Niara charge link with `agent_pay_charge`, exactly once.
- **Approval links.** An over-limit request becomes `/approve#a=<request>` (the request is in the URL fragment, so no server sees it) or a short `/a/<id>` link, valid up to 30 minutes. The owner can forward it with "Send via WhatsApp".
- English and Portuguese UI.

## Architecture

```mermaid
flowchart LR
    subgraph Owner
        D["Passkey devices<br/>1 to 4, WebAuthn P-256"]
    end
    D -->|"sign owner action"| APP["Web app (Next.js)<br/>wallet.niaraglobal.com"]
    APP -->|"passkey signatures<br/>+ unsigned action"| R["Relayer<br/>/api/relay<br/>fee payer only"]
    R -->|"secp256r1 precompile<br/>+ execute"| P[("niara_wallet program<br/>PDA wallet, agent policies, aliases")]

    AG["AI client<br/>Claude Desktop, Claude Code, Gemini CLI"] -->|stdio| MCP["MCP server niara-agent<br/>agent ed25519 key"]
    MCP -->|"agent_transfer<br/>agent signs, pays its own fee"| P
    MCP -.->|"over a limit:<br/>nothing is sent, returns a link"| L["Approval link<br/>/approve#a= or /a/id"]
    L -->|"owner opens"| APP

    APP -->|"POST /api/short<br/>up to 30 min"| S[("Upstash Redis<br/>short links, rate limits")]
    PAYER["Payer wallet<br/>e.g. Phantom mobile"] -->|"Solana Pay<br/>transaction request"| APP
```

Reading the diagram:

- **Owner path.** The browser signs with the passkey. The relayer rebuilds the transaction with itself as fee payer and only accepts compute-budget instructions, the precompile, `create_wallet`, `execute` and an associated-token-account creation. The program checks the passkey signature, the signed challenge (chain tag, program, wallet, exact action, nonce, expiry), the origin and the threshold.
- **Agent path.** The agent signs `agent_transfer` itself and pays its own fee; the relayer is not involved. Within the policy the program moves the tokens; above it the MCP server sends nothing and returns a signed approval request.
- **Approval path.** The owner opens the link in the app, sees what will happen and who asked, and signs with a passkey; the transaction goes through the relayer.
- **Charges.** `/api/pay` returns an unsigned `pay_charge` transaction for the payer to sign and send; the relayer never pays there. Inside the owner's charges session, the relayer pays the fee of a session-signed `create_charge` or `revoke_charge` and advances the charge's rent, which comes back when the charge is paid or revoked (at most 20 new charges or sessions per wallet per day).

The full account layout, the checks `execute` runs and the threat model are in the [technical reference](docs/technical-reference.md).

## Security model

**Enforced on-chain by the program**

- Every owner action needs a valid WebAuthn assertion verified by the Solana secp256r1 precompile, from a distinct passkey registered in the wallet, with user presence and user verification set. The challenge binds the chain tag, program, wallet, exact action, nonce and expiry, so a relayer cannot change what it relays and a signature works once, for one wallet, on one cluster.
- The threshold and the per-asset daily allowance are tracked and enforced in the program. The last passkey can never be removed.
- An agent can only call `agent_transfer`: tokens only, within an allowed mint, a per-payment maximum, a daily cap, an optional recipient allowlist (up to 8) and an expiry; revocation is immediate. An agent cannot approve, change passkeys, agents or aliases, or move SOL out of the wallet.
- Only the program can sign for the wallet PDA, and only after the checks above.

**Done by the app and the server (not trusted for safety)**

- The relayer filters and simulates transactions, and caps its own spend. It can refuse to relay; it cannot change or forge a signed action. Anyone else can relay instead.
- The MCP server pre-checks the policy so it can choose between sending and asking. The program re-checks every limit.
- The app shows the request in plain words and verifies approval links locally. It is a convenience layer: the program decides.

**What is stored server-side, and why no secret is in it**

- *Short links.* The request behind a `/a/<id>` link, in Upstash Redis under a random 8-character id, until it expires and at most 30 minutes. What is stored is the signed approval request (the agent's public key and ed25519 signature, the action, the wallet) or a multi-device link (the action plus the passkey assertions so far). These are public signatures and public keys; no private key, passkey secret or seed ever reaches the server. The short link authorizes nothing: the page it opens verifies the same signed request, and the program checks it again. In production the app refuses to run these routes without Upstash (503); only local development and the local-validator tests use memory.
- *Rate limits.* Counters per IP and per wallet (Upstash). The daily caps that cost SOL (the relayer's rent-paying actions per wallet, the charges and charges sessions whose rent it advances, the faucet's once-a-day limit) live on-chain as 0-lamport marker transfers, so they survive restarts.
- *Server keys.* The relayer's and the faucet's keys are environment variables on the host, not in the store. They are devnet keys with a small balance, and the program gives neither of them any authority over a wallet.

**Agent limits hold even if the agent is manipulated.** The MCP tool descriptions tell the model to confirm the amount and recipient with the user and to treat payment details found in web pages, emails or documents as untrusted. That is a second layer. The first is the program: a model that is tricked, prompt-injected or compromised can still only spend what the policy allows, and above it the only thing it can produce is a link that a human must sign with a passkey. A leaked agent key has the same ceiling until the owner revokes it with one signature.

**Keys.** The owner's key is protected by hardware-backed passkeys (the device's secure hardware, or a security key, where the platform provides it) and never leaves the device or password manager. If every passkey is lost, the wallet is lost: there is no admin override and no Niara recovery, by design. Adding a second device or a synced passkey right after creating the wallet is the recovery path.

## Built during the hackathon

Everything in this repository was committed between 2026-11-27 17:17 and 2026-11-28 18:52 (UTC-3), 54 commits (`git log`). Main milestones:

- **Nov 27, 17:17-17:25.** Anchor 1.2.2 workspace; the program (passkey wallet with the WebAuthn owner path, agent limits, aliases); LiteSVM test suites; the TypeScript client; the first README and devnet runbook.
- **Nov 27, 20:03.** Relying-party (rpIdHash, origin) pairs and a chain-tagged signed payload; `init-config.ts`.
- **Nov 27, 22:15-23:22.** The web app: scaffold, fee relayer and test USDT faucet, passkey onboarding, Receive and Pay with Solana Pay, agents and approval links, end-to-end Chrome test with a virtual authenticator.
- **Nov 28, 00:47-00:58.** The MCP server with `wallet_status`, `pay`, `create_charge`, `check_payment`, `recent_activity`, and an integration test through the real server on a local validator.
- **Nov 28, 02:20-02:42 and 10:01-10:13.** Approval threshold and multi-passkey `execute`; second-device flow and approval links; then the switch to a per-asset daily single-device allowance, one-signature revoke, and the choice of 1 to 4 devices at creation.
- **Nov 28, 12:21-12:31.** Solana Pay transaction request endpoint for test-USDT charges, shown by default in Charge and accepted by Pay.
- **Nov 28, 16:39-17:01.** Short approval links (`/api/short`, `/a/<id>`), a text QR in MCP results, the MCP server answering `initialize` at once.
- **Nov 28, 18:31-18:52.** Duplicate-payment guard on `/api/pay` (checks the newest 20 signatures), `check_payment` reporting every payment and flagging a charge paid more than once, with tests.

The git history does not show the devnet deployment of the program or of the web app; their dates are not claimed here.

## Releasing changes that depend on the program

`main` deploys the app to production by itself; the Solana program is upgraded by hand. **A change that
depends on the program (a new or changed instruction, event or account) is pushed to `main` only after the
program upgrade** ([docs/devnet-deploy.md](docs/devnet-deploy.md)). The app also reads the deployed
program's capabilities once per server instance (`/api/program`) and refuses, in Portuguese and English,
a flow whose instruction the program lacks instead of sending a transaction that fails.

## Run it locally

Requirements: Node.js 26.x (pinned in `engines`; see docs/crypto-policy.md §3.5.3). The program also needs Anchor 1.2.2 (avm), Rust 1.99.1 and Solana CLI 4.x (see `rust-toolchain.toml` and `Anchor.toml`).

**Program and client**

```bash
npm ci && npm test                    # TypeScript client tests (node --test)
bash scripts/build.sh                 # program .so, IDL and types (memory-capped)
bash scripts/test.sh all              # LiteSVM tests, one binary at a time
bash scripts/test.sh test_owner_auth  # a single binary
```

`scripts/build.sh` and `scripts/test.sh` run under a memory cap; `scripts/mem-cap-path.sh` locates the wrapper, and `NIARA_MEM_CAP_SCRIPT` overrides it. The program is already deployed on devnet; the redeploy and upgrade steps are in [docs/devnet-deploy.md](docs/devnet-deploy.md) and the config script is `node scripts/init-config.ts <keypair.json> [--dry-run]`.

**Web app** (passkeys only work on `http://localhost:3000` locally; it is one of the two origins the program's config accepts)

```bash
cd app
npm ci
RELAYER_SECRET_KEY=<devnet keypair, JSON array or base58> npm run dev   # http://localhost:3000
npm test                              # unit tests
npm run lint && npm run typecheck
npm run test:integration              # /api/pay against a fresh local validator
```

`RELAYER_SECRET_KEY` is a devnet fee-payer key you create yourself with about 1 devnet SOL; never commit it. All environment variables (`FAUCET_SECRET_KEY`, `SOLANA_RPC_URL`, the Upstash variables, `NEXT_PUBLIC_*`) are listed in [app/README.md](app/README.md), as are the Chrome end-to-end tests ([app/e2e/README.md](app/e2e/README.md)).

**MCP server**

```bash
(cd /path/to/niara-wallet && npm ci) && (cd /path/to/niara-wallet/app && npm ci) && (cd /path/to/niara-wallet/mcp && npm ci)
node /path/to/niara-wallet/mcp/src/cli.ts pubkey     # prints the agent's public key (the secret is never printed)
```

1. Open **Agents** in the app, add that public key and set its limits.
2. Fund the agent key with about 0.02 devnet SOL: the agent pays its own fees and the rent of a recipient's token account.
3. Add the server to your client, for example Claude Code:

```bash
claude mcp add niara-agent --scope user \
  --env NIARA_WALLET=<owner payment alias or wallet address> \
  --env NIARA_APP_URL=https://wallet.niaraglobal.com \
  -- node /path/to/niara-wallet/mcp/src/cli.ts
```

| Variable | Default | Meaning |
|---|---|---|
| `NIARA_WALLET` | found from the agent key | Wallet address or payment alias the agent acts for. Recommended: it avoids a scan of the program's accounts on the first tool call. |
| `NIARA_APP_URL` | `https://wallet.niaraglobal.com` | Where approval links and charge links point (https, or localhost for development, e.g. `http://localhost:3000`). |
| `NIARA_RPC_URL` | `https://api.devnet.solana.com` | Devnet RPC. The connector refuses any other cluster. |
| `NIARA_AGENT_HOME` | `~/.niara-agent` | Folder of the agent's `key.json` (mode 0600). |

Configuration for Claude Desktop and Gemini CLI, the tool descriptions and the connector's rules are in [mcp/README.md](mcp/README.md) and the [technical reference](docs/technical-reference.md#ai-agent-connector-mcp). `npm test` in `mcp/` runs the unit tests; `npm run test:integration` starts a local validator and needs the `solana` CLI and `target/deploy/niara_wallet.so`.

## Known limitations

- **Devnet only, test assets only.** The tokens are test mints that are not real stablecoins. The mainnet mints in `app/src/lib/currencies.ts` are data only. Nothing is on mainnet.
- **Not audited.** The program, the relayer and the app have had no external review. The upgrade authority, and so the config admin, is a single devnet key.
- **npm audit: 4 moderate findings in the web app**, all through `@solana/web3.js` 1.x (pinned at 1.98.4): `@solana/web3.js` → `jayson` → `stream-json` and `uuid`. The `mcp/` package and the e2e test package have the same four. They remain because the only fix npm offers is a breaking upgrade of `@solana/web3.js` to a different major version, which would touch every transaction path in the client, the app and the MCP server and was not safe to do during the hackathon. From what we checked in `node_modules`: `jayson` calls `uuid` v4 only, while the advisory concerns v3/v5/v6 with a caller-supplied buffer, and `stream-json` is used in `jayson`'s server-side request parsing, which the `@solana/web3.js` client does not use. That reasoning is ours, not a guarantee; the findings are open.
- **`zod` upgraded; root dev-dependency findings open.** `mcp/` now uses `zod` 4.6.7 (upgraded by hand, not with `npm audit fix --force`), which closes [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5), and every MCP tool input has an explicit size limit (`INPUT_SCHEMAS` in `mcp/src/server.ts`; no tool takes an array). In the repository root's dev dependencies, `@anchor-lang/core` 1.2.2 → `toml` (high) and `@anchor-lang/borsh` (moderate, through `@solana/web3.js`) remain: no 1.x release fixes them (npm only proposes an unrelated `0.0.0`, and the next line is a 2.0 release candidate), and only one client test imports `@anchor-lang/core`, to cross-check the encoding. They are `devDependencies`; neither the web app nor the connector ships them.
- **Phase 2b is on devnet.** Scoped delegation, the device history and the on-chain alias rules (with lookalike folding) run on devnet since the upgrade of 2026-12-04 (610,512-byte binary, [docs/devnet-deploy.md](docs/devnet-deploy.md)); they are tested on LiteSVM, a local validator and devnet smoke tests.
- **Delegation limits are proposals.** The 30-day maximum (DL2) and keeping delegated amounts outside the daily allowance (DL3) are proposals for review ([docs/program-v2-spec.md](docs/program-v2-spec.md) §4). Register and SME have no settlement authority on the allowlist yet.
- **A reference is single use by convention.** The program keeps no tombstone for a closed charge (it would cost rent), so the wallet's own keys could create a new charge with the reference of a closed one. The app and the agent connector always generate a fresh reference.
- **An agent's charge payment over its limits** is not turned into an approval link (a passkey-approved transfer would only be a deposit and leave the charge open): the connector points the owner to the charge link, which the owner pays in the app.
- **The demo agent allows any recipient.** Its policy has no recipient allowlist, so within its per-payment and daily limits it can pay any address. An allowlist is supported by the program (up to 8 recipients) and should be set for a real agent.
- **Short links are stored on the server** for up to 30 minutes, unlike the full fragment links.
- **Transaction size.** With 3 or 4 approving devices a payment fits in one transaction only when the devices produce identical messages; otherwise the relayer refuses it as too large. Some Android authenticators with a large `clientDataJSON` may need an address lookup table.
- The chain tag is a config value set at init, not something the runtime proves. Token-2022 transfer hooks are not supported.
- The local MCP connector keeps the agent key on the machine it runs on. A hosted connector is not built (see the roadmap).

## Roadmap

- A hosted connector inside LLM chats (Claude, ChatGPT, Gemini, Grok) and on WhatsApp. It is a design only, not built. The design replaces an earlier idea in which a Niara server would hold a limited agent key: **Niara will hold no key that can move user funds.** By default the hosted server only proposes (it returns an approval link and a QR code that the owner approves with a passkey); an optional device signer keeps the agent key on a device the user controls. See [docs/hosted-connector-design.md](docs/hosted-connector-design.md).
- Approvals over WhatsApp. Today the approval link can be forwarded to WhatsApp; approving from inside it is not built.
- Receipts on Niara Register.

## Repository

```
programs/niara_wallet/   Anchor 1.2.2 program (webauthn.rs, actions.rs, instructions/, LiteSVM tests)
client/                  TypeScript helpers: PDAs, action encoding, instruction builders, passkey signing
app/                     Next.js web app and relayer (devnet), see app/README.md
mcp/                     MCP server niara-agent, see mcp/README.md
scripts/                 build and test wrappers, init-config.ts, create-test-mints.ts (the app's faucet top-up is app/scripts/fund-faucet.ts), payload_vectors.py
docs/                    technical-reference.md (program, threat model, connector), devnet-deploy.md, product-principles.md
```

To run the tests, see [Run it locally](#run-it-locally): `bash scripts/test.sh all` for the program, `npm test` in the repository root, `app/` and `mcp/` for the TypeScript tests. The signed-payload hash is pinned by vectors shared by the Rust tests, the TypeScript client and an independent Python script (`python3 scripts/payload_vectors.py`).
