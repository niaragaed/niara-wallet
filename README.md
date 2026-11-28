# Niara Wallet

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
| `Wallet` | `["wallet", sha256(first passkey pubkey)]` | up to 4 passkeys (33-byte compressed P-256 key + sha256 of the credential id), `nonce`, bump. Holds SOL and owns its token accounts. |
| `AgentPolicy` | `["agent", wallet, agent_pubkey]` | limits for one agent key (below). |
| `Alias` | `["alias", sha256(lowercase handle)]` | wallet the handle points to, the handle, who paid the rent. |

The wallet address never changes, even after the first passkey is removed
(the seed is stored in the account).

### Owner path: `execute`

An owner action is a transaction with two instructions:

1. a **secp256r1 precompile** instruction
   (`Secp256r1SigVerify1111111111111111111111111`) verifying the passkey's
   signature over `authenticatorData || sha256(clientDataJSON)`;
2. `execute(action, nonce, expires_at, webauthn)`.

`execute` reads the precompile instruction through the instructions sysvar and
checks, on-chain:

- the transaction has **exactly one** secp256r1 instruction, with exactly one
  signature whose data is inline (no pointers into other instructions), and
  **exactly one** `execute`; `execute` must be top-level (no CPI);
- the precompile's public key is one of the wallet's passkeys;
- the signed message is exactly `authenticatorData || sha256(clientDataJSON)`
  as passed to `execute`;
- `clientDataJSON.type == "webauthn.get"`, no cross-origin;
- `clientDataJSON.challenge == base64url(sha256(payload))`, where
  `payload = "niara-wallet:execute:v2" || u32 len(chain_tag) || chain_tag || program id || wallet || u32 len(action) || borsh(action) || u64 nonce || i64 expires_at`,
  with the chain tag read from the config;
- `origin` is one of the config's pairs, and the authenticatorData `rpIdHash`
  is that same pair's hash (an origin cannot borrow another pair's rpId);
- the UP (user present) and UV (user verified) flags are set;
- `nonce == wallet.nonce` (then the nonce is incremented) and the request has
  not expired.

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
| **A device is stolen** | The thief also needs the device unlock / biometric (UV is required). Remove that device's passkey from another one with `RemovePasskey`. |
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
described in [app/README.md](app/README.md).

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

Current suite: 86 LiteSVM integration tests in 5 binaries
(`test_config_wallet`, `test_owner_auth`, `test_owner_actions`, `test_agent`,
`test_alias`), 3 program unit tests (clientDataJSON parser, base64url), and
10 client tests. The signed-payload hash is pinned by vectors shared
by the Rust tests, the TypeScript client and an independent Python script
(`python3 scripts/payload_vectors.py`).

## Deploying to devnet

Not deployed yet. The binary is 408,720 bytes; a devnet deploy locks about
2.08 SOL of rent (about 4.2 SOL needed during the deploy, the buffer is
refunded). Steps and exact commands: [docs/devnet-deploy.md](docs/devnet-deploy.md).
