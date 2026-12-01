# Niara Wallet: technical reference

The project overview is in the [root README](../README.md). This file keeps the full program, threat-model and connector reference.

A non-custodial Solana smart wallet where **passkeys are the keys**.

- Owners sign with a passkey (WebAuthn, P-256: Face ID, Touch ID, Windows
  Hello, Android, a security key). The signature is checked on-chain by the
  Solana secp256r1 precompile.
- AI agents can pay on the owner's behalf, but only within limits the owner
  sets on-chain: per-payment maximum, daily cap, allowed mints, optional
  recipient allowlist, expiry, revocation.
- Payments feel like instant payments: stablecoin transfers with Solana Pay
  references, and human-readable aliases ("payment keys") such as
  `maria.silva`. QR flows come later in the app.
- A fee relayer can pay transaction fees and rent, so users never need SOL
  to start. It can never move funds.

> **Testnet only.** Built for the Solana Brasil + Dev3pack hackathon
> (Nov 27-29, 2026). Not audited. Use devnet, test tokens and test passkeys
> only. See [What is testnet-only](#what-is-testnet-only).

## Why no seed phrase and no key share

The wallet's authority is a list of up to 4 passkey public keys stored in the
wallet account. A passkey's private key is generated and kept by the user's
device or password manager (iCloud Keychain, Google Password Manager, 1Password,
a hardware key...) and never leaves it.

- **No seed phrase**: there is no Solana private key for the user to write
  down. The wallet is a program account (PDA); only the program can sign for
  it, and the program only does so after a valid passkey assertion.
- **No key share**: Niara does not hold any part of any key. There is no MPC,
  no server share, no recovery key held by Niara. Niara's relayer is only a
  fee payer; the program gives it no authority over the wallet.

## How it works

### Accounts

| Account | Seeds | Holds |
|---|---|---|
| `Config` | `["config"]` | admin, chain tag (e.g. `solana:devnet`, fixed at init), up to 4 (`rpIdHash`, origin) pairs. Created by the program's upgrade authority. |
| `Wallet` | `["wallet", sha256(first passkey pubkey)]` | up to 4 passkeys (33-byte compressed P-256 key + sha256 of the credential id), `nonce`, bump, approval threshold, daily single-device allowances (SOL and up to 4 mints) with today's spending. Holds SOL and owns its token accounts. |
| `AgentPolicy` | `["agent", wallet, agent_pubkey]` | limits for one agent key (below). |
| `Alias` | `["alias", sha256(lowercase handle)]` | wallet the handle points to, the handle, who paid the rent. |

The wallet address never changes, even after the first passkey is removed
(the seed is stored in the account).

### Owner path: `execute`

An owner action is a transaction with two instructions:

1. a **secp256r1 precompile** instruction
   (`Secp256r1SigVerify1111111111111111111111111`) verifying 1 to 4 passkey
   signatures, each over its own `authenticatorData || sha256(clientDataJSON)`;
2. `execute(action, nonce, expires_at, client_data)`, with one clientDataJSON
   per signature (raw, or a compact form the program rebuilds byte for byte).

`execute` reads the precompile instruction through the instructions sysvar and
checks, on-chain:

- the transaction has **exactly one** secp256r1 instruction, with 1 to 4
  signatures whose data is inline (no pointers into other instructions), and
  **exactly one** `execute`; `execute` must be top-level (no CPI);
- each signature's public key is a **different** passkey of the wallet;
- each signed message is exactly `authenticatorData || sha256(clientDataJSON)`
  for its clientDataJSON entry; every check below runs for every assertion;
- `clientDataJSON.type == "webauthn.get"`, no cross-origin;
- `clientDataJSON.challenge == base64url(sha256(payload))`, where
  `payload = "niara-wallet:execute:v2" || u32 len(chain_tag) || chain_tag || program id || wallet || u32 len(action) || borsh(action) || u64 nonce || i64 expires_at`,
  with the chain tag read from the config;
- `origin` is one of the config's pairs, and the authenticatorData `rpIdHash`
  is that same pair's hash (an origin cannot borrow another pair's rpId);
- the UP (user present) and UV (user verified) flags are set;
- `nonce == wallet.nonce` (then the nonce is incremented) and the request has
  not expired;
- the number of distinct passkeys is at least what the action needs (below).

**Approval threshold and daily allowance.**
`SetPolicy(threshold, sol_daily_allowance, allowances)` sets how many
distinct passkeys (devices) the wallet needs, 1 to the number of passkeys:

- *Protected* actions always need the threshold: `AddPasskey`,
  `RemovePasskey`, `AddAgent`, `UpdateAgentLimits`, `Approve` and `SetPolicy`.
- Transfers approved by fewer devices than the threshold may total, per
  asset and UTC day, at most that asset's *daily allowance* (lamports for
  SOL, base units for up to 4 mints; an asset without one has 0). The wallet
  tracks that spending on-chain and resets it each day. A transfer that would
  go over needs the threshold. Transfers approved by the threshold are not
  limited and do not count.
- Actions that only reduce risk (`RevokeAgent`, `Revoke`) and payment keys
  need one device.

Threshold 1 (the default for every new wallet) behaves as before: one device
does everything and allowances do not apply. `RemovePasskey` refuses to go
below the threshold. Wallets created before this version are read as
threshold 1 with no allowances and are grown to the new size on their first
owner action. Agent payments (`agent_transfer`) stay governed by the agent's
own limits, which only a threshold approval can set.

The challenge binds the cluster (chain tag), the program, the wallet, the
exact action, the nonce and the expiry, so a relayer cannot change anything it
relays, and a signature can be used once, for one wallet, on one cluster.

Planned pairs on devnet: (`localhost`, `http://localhost:3000`) for
development and (`niaraglobal.com`, `https://wallet.niaraglobal.com`) for the
web app. `scripts/init-config.ts` sets them with the `solana:devnet` tag.

### Owner actions (typed; no arbitrary CPI)

| Action | What it does |
|---|---|
| `TransferSol` | SOL from the wallet (stays rent-exempt), optional Solana Pay reference |
| `TransferToken` | `transfer_checked`, SPL Token or Token-2022, optional reference |
| `Approve` / `Revoke` | `approve_checked` / `revoke` on a wallet token account |
| `AddPasskey` / `RemovePasskey` | up to 4 passkeys; the last one can never be removed |
| `AddAgent` / `UpdateAgentLimits` / `RevokeAgent` | manage agent policies |
| `RegisterAlias` / `ReleaseAlias` | claim or free a payment key |
| `SetPolicy` | approval threshold and daily single-device allowances (protected) |

### Agent path: `agent_transfer`

An agent is a normal ed25519 keypair (the AI agent's own key). It signs
`agent_transfer(amount, recipient)` as a regular signer, passing the mint, the
wallet's source token account, the recipient's token account and a Solana Pay
reference account (read-only). The program enforces, atomically:

- the policy is not revoked and not expired;
- the mint is one of the (up to 4) allowed mints;
- `amount <= max_per_payment` for that mint;
- `spent_today + amount <= daily_cap`, where the day is `unix_ts / 86400`
  (UTC); the counters reset on the first payment of a new day;
- if the allowlist (up to 8 recipients) is not empty, the recipient is on it;
  the destination token account must be owned by that recipient.

It then transfers with `transfer_checked`, updates `spent_today` in the same
instruction, and emits an `AgentTransfer` event (wallet, agent, mint, amount,
recipient, reference, day, spent today) through Anchor's event CPI. Payments
can be found by reference with `getSignaturesForAddress(reference)`.

Agents can only transfer tokens within their policy. They cannot approve,
change passkeys, agents or aliases, or move SOL out of the wallet: those
actions exist only in `execute`, which needs a passkey. An agent only spends
SOL on its own transaction fees.

Updating an agent's limits keeps today's spending, so a limit update never
resets the daily counter.

### Aliases ("payment keys")

Handles are 3-32 characters from `[a-z0-9._-]`, lowercased before hashing
(`Maria` and `maria` are the same alias). One wallet owns each alias; only the
owner path can register or release it. Releasing refunds the rent to whoever
paid it, and the handle is free to claim again.

## Threat model

| Risk | What happens |
|---|---|
| **All passkeys lost** | The wallet is lost. There is no admin override and no Niara recovery, by design. **The recovery path is synced passkeys** (iCloud Keychain, Google Password Manager, a password manager) **and a second device or security key** added with `AddPasskey`. Add one right after creating the wallet. |
| **A device is stolen** | The thief also needs the device unlock / biometric (UV is required). Remove that device's passkey from another one with `RemovePasskey`. With a threshold of 2 or more, that device alone can only send up to the daily allowance per asset (many small transfers included: spending is counted per UTC day on-chain), and cannot add devices, add or change agents, delegate tokens or change the policy. It can still revoke agents and delegates, which only reduces risk. |
| **A device is lost and the threshold equals the device count** | Protected actions and transfers above the allowance are blocked for good (no override). The app warns about this and recommends a threshold below the device count, e.g. 2 of 3: phone, laptop and a security key. |
| **Agent key leaked** | The attacker can spend only within that agent's policy (allowed mints, per-payment max, daily cap, allowlist, expiry) until the owner sends `RevokeAgent`. Keep caps small and expiries short. |
| **Relayer is malicious** | It can refuse to relay or pay fees, nothing else. It cannot change the signed action, recipient, amount, nonce or expiry; every one is in the challenge. Anyone else can relay instead. |
| **Phishing site** | The browser only signs for the passkey's rpId, and writes the real origin into clientDataJSON. The program accepts only the configured (rpIdHash, origin) pairs, each origin with its own rpId. |
| **Replay** | Nonce per wallet, expiry per request, exactly one precompile and one `execute` per transaction, challenge bound to chain tag, program and wallet. |
| **Config admin** | The admin (upgrade authority) can replace the (rpIdHash, origin) pairs; the chain tag is fixed. That can lock users out of the web app (liveness), but cannot authorize anything: assertions still need the owner's passkey. The upgrade authority can upgrade the program, as with any upgradeable program; on devnet that is Niara. |
| **Front-run `create_wallet`** | Anyone can create the wallet for a given passkey public key. The address and passkey are fixed by that key, so the worst case is a wrong `credential_id_hash` (a client hint only; discoverable credentials work without it). |

## What is testnet-only

Everything. Specifically:

- The program is meant for **devnet** and has **not been audited**.
- The upgrade authority (and so the config admin) is a single devnet key.
- The chain tag is a config value, not something the runtime proves: a
  deployment is only as cluster-bound as the tag its upgrade authority set at
  init. Use a distinct tag per cluster (`solana:devnet`, `solana:mainnet`, ...).
- No compute-budget or address-lookup-table tuning; large `clientDataJSON`
  values (some Android authenticators) may need an ALT to fit in 1232 bytes.
- No token extension handling beyond what `transfer_checked` does (for example,
  Token-2022 transfer hooks are not supported).

## Web app

`app/` is the Next.js wallet at https://wallet.niaraglobal.com (devnet). It
covers passkey onboarding, balances and activity, Solana Pay receive/charge and
pay (QR, link or payment key), agents with on-chain limits, approval links for
over-limit requests, a fee relayer that can only pay fees and rent, and a test
USDT faucet. Environment variables, the relayer's rules and the tests are
described in [app/README.md](../app/README.md).

### Charges: no expiry, fixed amounts, signed and verified records

A charge never expires by time. It closes only when it is paid with a valid payment or when its owner revokes it. **Every registered charge has a fixed amount above zero**: the registry, `/api/charges`, the Receive form and `create_charge` refuse a missing amount or one of 0 or less. "Receive any amount" on Receive is only the wallet address (and payment key) QR: no reference, no charge record, it never closes. Pay, opening a Solana Pay link that fixes no amount (for example from another app), lets the payer type the amount and applies no "already paid" check, because such a link is not a charge.

**The paid rule** (`app/src/lib/payment-proof.ts`, used by `/api/pay`, `/approve`, `/api/short/used`, `/cosign`, Pay, Receive, the Charges screen and `check_payment`): a successful transaction among the reference's newest 20 that lists the reference **and** credits exactly the expected amount of the expected mint to the expected recipient's associated token account (for SOL, the recipient's lamports). This follows Solana Pay's `validateTransfer`. Anything else that uses the reference is reported as "reference used, payment not valid" and never as paid; it leaves the charge open and payable.

**The registry** (`app/src/lib/charges.ts`, `app/src/lib/server/charge-store.ts`) is the app's existing Upstash store (`KV_REST_API_*` or `UPSTASH_REDIS_REST_*`), with no TTL: `niara-wallet:charges:<wallet>` (a hash of reference → the record: amount in base units, mint, decimals, label, message, createdAt, createdBy, the signed creation, revokedAt and the signed revocation, deletedAt and the signed removal, and a cached final state), `niara-wallet:charge:<reference>` → wallet, and `niara-wallet:agent-names:<wallet>` (agent key → the owner's signed name). Without Upstash, one server instance's memory is used (local development and tests only).

**Writes are proved by the wallet's own keys; Niara holds none.** The signed message is `"niara-wallet:charges:v2"`, the chain tag, the wallet, the action (create, revoke, delete), the charge fields (or the reference), the signer's time `at` (unix seconds; the server accepts it within 5 minutes of its clock and stores it as createdAt, revokedAt or deletedAt) and a server-issued nonce (single use, 5 minutes, `POST /api/charges/nonce`).
- *Owner, session key* (create, and agent names): inside the owner's 12-hour session, a P-256 signature by a session key (below). No passkey prompt.
- *Owner, passkey* (create, revoke, delete, agent names): a WebAuthn assertion over sha256 of that message, verified like the program verifies one (`app/src/lib/webauthn-check.ts`) against a device public key read from the wallet's on-chain account. One device is enough, whatever the threshold: a charge moves no funds. **Revoke and remove always need a fresh passkey assertion.**
- *Agent* (create only): an ed25519 signature over the message by an agent whose on-chain policy for that wallet exists, is not revoked and has not expired.

**The session** (`app/src/lib/charge-session-key.ts`, `POST /api/charges/session`). Opening it (the Charges screen's "Open my charges", or the first charge created without one) generates a **non-extractable** WebCrypto ECDSA P-256 key pair in the browser, kept only on that device (IndexedDB), and asks for ONE passkey assertion over sha256 of the delegation `"niara-wallet:charges-session:v1"` | chain tag | wallet | the session public key (65 bytes) | its expiry (12 hours) | a server nonce. The server checks the assertion against the wallet's device keys and sets an httpOnly, `SameSite=Strict`, HMAC-signed cookie scoped to `/api/charges` that ends with the delegation. Creating a charge inside the session is then signed by the session key over the charge message, with no new prompt; the record stores the delegation. The server checks, at write time, passkey → delegation → record, with `at` inside the delegation's validity (its 12 hours) and the delegation not ended now. The cookie's HMAC key is the server-only variable `CHARGES_SESSION_SECRET` (at least 32 random characters). Without it the list cannot be opened, except on a local validator (`NIARA_ALLOW_LOCAL_VALIDATOR=1`), where a random per-process key is used.

**Records are verified where they are read** (`app/src/lib/charge-verify.ts`, shared by the browser and the server). Each record keeps the exact signed message, the nonce and the proof of its creation, revocation and removal. `/c/<reference>`, Pay, `/api/pay`, the Charges screen and `check_payment` recompute the message from the fields they show (recipient = the signing wallet, amount, mint, decimals, reference, label, message, time) and check the proof against a key read from the wallet's on-chain account: a device key; an agent that was active and not expired at createdAt; or a session key through its passkey delegation, with createdAt inside the delegation's validity. Pay also checks that a pasted link's recipient, amount, mint and label match the verified record.
- An invalid or missing creation proof blocks payment: "Charge record could not be verified" / "Registro da cobrança não pôde ser verificado" (`/c` answers 409, `/api/pay` 409 `charge-unverified`).
- An invalid revocation or removal proof is ignored (the charge stays payable, and stays in the owner's list) and the owner sees a warning; the owner can revoke again.
- A record with no proof (`v: 1`, created before records were signed) is never payable: `/c`, Pay, `/api/pay` and `check_payment` refuse it with "This charge must be created again" ("Esta cobrança precisa ser criada de novo"), and the Charges screen shows the same to the owner. Without this, whoever holds the store token could rewrite a signed record into that unsigned form and have it paid as "not verified".

**Agent names** (`app/src/lib/agent-names.ts`, `GET`/`POST /api/charges/agent-names`). On `/agents` the owner can name each agent (at most 32 characters; the field says not to use personal documents). The name is signed by the owner (session key or passkey) over `"niara-wallet:agent-name:v1"` | chain tag | wallet | agent | name | at | nonce. Charges and Agents show it only when its signature verifies, as a label set by the owner ("your label"), never as proof of who the agent is; otherwise they show the short key.

**Routes:** `POST /api/charges/nonce`; `GET /api/charges` (the session's list, removed charges included: the browser hides one once its removal verifies) and `POST /api/charges` (create); `GET /api/charges/<reference>` (the public view a payer needs, with the signed creation and revocation) and `POST /api/charges/<reference>` (revoke or delete); `POST /api/charges/session` (the delegation); `POST /api/charges/check` (re-checks charges of the session that are not final and caches a final state, paid or paid after revocation, which is never queried again); `GET`/`POST /api/charges/agent-names`; `GET /c/<reference>` (the charge's short link: it verifies the record and opens Pay, or answers "Charge record could not be verified", "Charge cancelled" or "Payment already made"). Writes are rate limited per IP and per wallet (60 per 10 minutes).

**RPC cost:** while the Charges screen is open it polls only **Open** charges (every 10 s, slower in a hidden tab), through `/api/rpc`. **Revoked** charges are checked once when the screen opens and when the owner presses "Check again" / "Verificar de novo". Final states are cached and never looked up again. Verifying the records reads the wallet account once and each agent account once per list.

**Limits.** The plain transfer link is built by the payer's wallet without Niara, so a revoked charge can still be paid on that path; it then shows as "Paid after revocation". Revoking also does not stop a Solana Pay wallet that already holds a built transaction. The record checks protect against a leaked or misused Upstash token, **not against a compromised Niara server**, which also serves the JavaScript that runs the checks and the `/api/rpc` proxy they read the chain through; a payer should check the recipient shown by their wallet. Whoever holds the store token can still rewrite a record into the old unsigned form, which then blocks that charge ("must be created again") but cannot redirect a payment, or forge a cached "Paid" state. A cached Paid is stored with the signature of the transaction that paid it: `/c` honours it only when that transaction proves the payment with the paid rule, and the Charges screen checks it again when the owner opens the charge's details, showing "Paid (not verified)" ("Pago (não verificado)") when there is no signature or the transaction does not prove it. Until the owner opens the details, a forged Paid can still hide an open charge in the list. The chain keeps no revocation time for agents or devices, so a record made by an agent revoked since then, or by a device removed since then, can no longer be verified and is refused. Removing a device from Settings therefore first signs that device's open charges again with the device in use (one passkey tap at most, then the 12-hour session key; the signed message is the create body over the stored fields plus the original `createdAt`, signed at a new `resignedAt`; readers check both times, and only the proof, the signer and `resignedAt` change). A device can never remove itself, and every removal path (Settings, and any device approving a removal through `/cosign`) signs the removed device's open charges again before it signs the removal. A device removed outside the Niara app still strands its charges. An open charge of a revoked agent shows "Blocked: agent revoked" ("Bloqueada: agente revogado") to the owner, with "Create again" (same amount, asset, label and message, new reference and link).

## AI agent connector (MCP)

`mcp/` is an [MCP](https://modelcontextprotocol.io) server (stdio) that lets an AI client such as Claude Desktop, Claude Code or Gemini CLI use a Niara Wallet **through an agent key, never the owner's passkey**. The model can pay only inside the limits the owner set on-chain. Anything above them comes back as a signed approval link that the owner approves with their passkey. Testnet only: Solana devnet.

| Tool | What it does |
|---|---|
| `wallet_status` | Wallet address and payment key, balances, and the agent's policy: limits per token, spent and left today, allowed recipients ("any recipient" when the owner set no allowlist), expiry, revoked. |
| `pay(target, amount, mint?, note?)` | `target` is a `solana:` link, a payment key or an address. Within limits: sends `agent_transfer` and returns the explorer link. Over a limit, or a token or recipient not allowed: **sends nothing** and returns an approval link: a short `/a/<id>` link (up to 30 minutes) with the full link as `fullApprovalLink`, and a text QR of it. Never splits a payment. |
| `create_charge(amount, note)` | A payment request to the owner's wallet with a fresh reference: the link, a QR code (PNG) and the same QR as text. It is first saved in the owner's charge list, signed by the agent key (the app checks on-chain that the agent is active), and then returns a `/c/<reference>` charge link that never expires. **It fails closed:** if the charge cannot be registered (the app is unreachable, the agent is not active, or the signature is refused) it returns a clear error and no link or QR. An amount is required and must be above zero. For test USDT the link is a Solana Pay *transaction request* to the app's `/api/pay` (the same one the app's Charge screen shows), which Phantom mobile can pay; `transferUrl` is the plain transfer request for other wallets. SOL charges return the transfer request only. |
| `check_payment(reference)` | Whether a charge was paid, with amount, sender and signature, by the shared rule: the reference **and** exactly the charge's amount and mint to the wallet. Anything else is "reference used, payment not valid". It reads what the charge asked for from the owner's charge list, after verifying the record against the wallet's on-chain keys (a record that does not verify is not used), or from its own memory for a charge it made. |
| `recent_activity(limit)` | Recent payments in and out. |

`pay` (when it returns an approval link) and `create_charge` add the link as a text QR code (Unicode half blocks, in a code block) to the tool result, so a phone can scan it from a terminal client such as Claude Code or Gemini CLI. It is not in the structured data. On a dark terminal the code shows inverted (light on dark), which phone cameras read; if one does not, use the link or the PNG.

The tool descriptions tell the model to confirm the amount and recipient with the user before `pay`, and to treat payment details found in web pages, emails or documents as untrusted. The on-chain program is still the only authority: even a fooled model cannot exceed the policy.

### Set up

1. Install (Node 22.18 or later). The connector reuses the app's and the client's libraries, so install all three:

   ```bash
   (cd /path/to/niara-wallet && npm ci) && (cd /path/to/niara-wallet/app && npm ci) && (cd /path/to/niara-wallet/mcp && npm ci)
   ```

2. Show the agent's public key. The key is created on first run in `~/.niara-agent/key.json` (mode 0600; the folder can be changed with `NIARA_AGENT_HOME`). It is never printed: only the public key is.

   ```bash
   node /path/to/niara-wallet/mcp/src/cli.ts pubkey
   ```

3. In the Niara Wallet app, open **Agents**, add that public key and set its limits (per payment, per day, token, recipients, expiry).
4. **Fund the agent key with about 0.02 devnet SOL.** The agent pays its own network fees (about 0.000005 SOL each) and, when a recipient has no account for the token yet, the rent to create it (about 0.002 SOL). The owner's wallet is not charged for either.
5. Add the server to your client (below), with **`NIARA_WALLET` set to the owner's payment key or wallet address (recommended)**. Without it the wallet is found on-chain from the agent key, which works when the key is registered on exactly one wallet but costs a scan of the program's accounts on the first tool call (slow on the public devnet RPC). With it, that call reads one account.

The server answers the client's `initialize` at once: nothing touches the network at startup. It loads the agent after the handshake and looks up the wallet on the first tool call, then keeps it for the session (a failed lookup is retried on the next call). Progress goes to stderr (`niara-agent: …`), which Claude Desktop writes to its MCP server log.

Replace `/path/to/niara-wallet` with the real path.

### Claude Desktop

Edit `claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/`, Windows: `%APPDATA%\Claude\`), then restart Claude Desktop:

```json
{
  "mcpServers": {
    "niara-agent": {
      "command": "node",
      "args": ["/path/to/niara-wallet/mcp/src/cli.ts"],
      "env": { "NIARA_WALLET": "maria" }
    }
  }
}
```

### Claude Code

```bash
claude mcp add niara-agent --scope user --env NIARA_WALLET=maria -- node /path/to/niara-wallet/mcp/src/cli.ts
```

`--env NIARA_WALLET=...` is recommended (see step 5). Check it with `claude mcp list`.

### Gemini CLI

Add to `~/.gemini/settings.json` (or `.gemini/settings.json` in a project):

```json
{
  "mcpServers": {
    "niara-agent": {
      "command": "node",
      "args": ["/path/to/niara-wallet/mcp/src/cli.ts"],
      "env": { "NIARA_WALLET": "maria" }
    }
  }
}
```

Do not set `"trust": true`: it would skip the client's confirmation before each tool call, which is a second safeguard on `pay`.

### Settings

| Variable | Default | Meaning |
|---|---|---|
| `NIARA_WALLET` | found from the agent key | Wallet address or payment key the agent acts for. Recommended: it saves a scan of the program's accounts on the first tool call. |
| `NIARA_RPC_URL` | `https://api.devnet.solana.com` | Devnet RPC. The connector refuses any other cluster. |
| `NIARA_APP_URL` | `https://wallet.niaraglobal.com` | Where approval links point (https, or localhost for development). |
| `NIARA_AGENT_HOME` | `~/.niara-agent` | Folder of `key.json`. |

### Hosted connector for ChatGPT and Grok: planned

ChatGPT and Grok connect to MCP servers over the internet, not to a program on your machine, so they need a hosted connector. It is **planned, not built**. An earlier plan had a Niara server hold a limited agent key; that plan is replaced. The current design is that **Niara holds no key that can move user funds**: by default the hosted server only proposes a payment (an approval link and a QR code that the owner approves with a passkey), and an optional device signer keeps the agent key on a device the user controls. The details, the threat model and the open decisions are in [hosted-connector-design.md](hosted-connector-design.md). Until it exists, the connector runs locally and the key stays on your machine.

### Test

```bash
cd mcp
npm test                  # unit tests: target parsing, policy pre-check, key file, text QR, startup without network
npm run test:integration  # starts a local validator: pays within limits, over limit returns a link and moves nothing, revoked is refused
```

The integration test needs the `solana` CLI and `target/deploy/niara_wallet.so`; see [app/e2e/README.md](../app/e2e/README.md) for how the local validator is prepared.

## Repository

```
programs/niara_wallet/   Anchor 1.2.2 program
  src/webauthn.rs        precompile + WebAuthn verification
  src/actions.rs         typed owner actions
  src/instructions/      config, create_wallet, execute, agent_transfer
  tests/                 LiteSVM tests (one binary per area)
client/                  TypeScript helpers (no Anchor runtime needed)
  src/p256.ts            DER -> 64-byte compact signature, low-S, key compression
  src/webauthn.ts        precompile instruction, owner instruction pair, browser signing
  src/program.ts         PDAs, action encoding, payload hash, every instruction builder
  idl/niara_wallet.json  generated IDL (for Anchor-based apps)
app/                     Next.js web app (devnet), see app/README.md
mcp/                     MCP server for AI agents (agent key, pay within limits), see "AI agent connector"
scripts/                 build and test wrappers (memory-capped), init-config.ts,
                         fund-faucet.ts, payload_vectors.py
```

## Build and test

Toolchain: Anchor 1.2.2 (avm), Rust 1.99.1, Solana CLI 4.x, Node >= 22.18.

```bash
bash scripts/build.sh                 # program .so, IDL and types (memory-capped)
bash scripts/test.sh test_owner_auth  # one LiteSVM test binary at a time
bash scripts/test.sh all              # every binary, one after another
npm ci && npm test                    # client tests (node --test)
```

The test machine has 8 GB of RAM, so builds and tests run one at a time under
a memory cap (`scripts/mem-cap-path.sh` locates the wrapper; set
`NIARA_MEM_CAP_SCRIPT` to override).

LiteSVM 0.15 with the `precompiles` feature runs the real secp256r1 precompile
(agave-precompiles 4.1), so every test, including the WebAuthn ones, runs in
LiteSVM; no local validator is needed.

Test files: `test_config_wallet`, `test_owner_auth`, `test_owner_actions`,
`test_multi_approval`, `test_agent` and `test_alias` (run one with
`bash scripts/test.sh <name>`, all with `bash scripts/test.sh all`), program unit
tests in `programs/niara_wallet/src` and client tests (`npm test` in the root).
The signed-payload hash is pinned by vectors shared by the Rust tests, the
TypeScript client and an independent Python script
(`python3 scripts/payload_vectors.py`).

## Deploying to devnet

The program is deployed on devnet at `62hYjowYhyhzWNTxMeoNi4fzABn6LaS3qvGeCfitXYSA`
(an upgradeable program account, checked on devnet on 2026-11-28). The binary is 408,720 bytes
in the build the runbook was written for; a devnet deploy locks about 2.08 SOL of rent (about
4.2 SOL needed during the deploy, the buffer is refunded). Steps and exact commands:
[devnet-deploy.md](devnet-deploy.md).
