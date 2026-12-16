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
| `Charge` | `["charge", wallet, reference]` | an open charge: recipient wallet, mint, exact amount, reference, label hash, creation time, creator (owner, agent or session) and who paid the rent. It exists only while the charge is open. |
| `ChargeSession` | `["charge_session", wallet, sha256(session key)]` | a P-256 key the owner registered for 12 hours at most to create and revoke charges: the key, the device that opened it, expiry, a nonce, who paid the rent. |
| `Delegation` | `["delegation", wallet, mint, delegate]` | one token delegation to an allowlisted settlement authority: token account, mint, delegate, amount, expiry, grant time, who paid the rent. Closed on revoke or by the expiry crank. |
| `DeviceHistory` | `["device_history", wallet]` | every device (passkey) of the wallet over time: public key, `added_at`, `removed_at` (chain clock; 0 = unknown / still on the wallet). Created by the first device change, at most 64 entries. |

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
  `RemovePasskey`, `AddAgent`, `UpdateAgentLimits`, `ApproveDelegation` and
  `SetPolicy`.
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
| `ApproveDelegation` | let an allowlisted settlement authority take up to an amount of one token account until an expiry (at most 30 days); writes the `Delegation` record (protected) |
| `Revoke` | `revoke` on a wallet token account (one device); with the record, closes it too |
| `Approve` | refused since phase 2b (`ApproveNeedsExpiry`); kept so later actions keep their index |
| `AddPasskey` / `RemovePasskey` | up to 4 passkeys; the last one can never be removed; each change is written to the `DeviceHistory` |
| `AddAgent` / `UpdateAgentLimits` / `RevokeAgent` | manage agent policies |
| `RegisterAlias` / `ReleaseAlias` | claim or free a payment key |
| `SetPolicy` | approval threshold and daily single-device allowances (protected) |
| `CreateCharge` / `RevokeCharge` | open a charge to this wallet / close one (rent back to its payer) |
| `PayCharge` | pay another wallet's open charge exactly and close it; a token transfer for the approval rules and the daily allowance |
| `OpenChargeSession` | register a P-256 charges session key for at most 12 hours |

### Charges (on-chain)

A charge is the `Charge` account at `["charge", wallet, reference]` (design:
docs/program-v2-spec.md §15.6). It exists while the charge is open; every
instruction that pays or revokes it closes it in the same instruction, rent
back to `rent_payer`. A second payment, or the payment of a revoked charge,
fails with `ChargeNotOpen`.

- **Create:** the owner (`execute` `CreateCharge`), an active agent of the
  wallet (`create_charge`, the agent signs and normally pays the rent), or a
  charges session key (`create_charge` with the session key's signature in
  the transaction's one secp256r1 instruction, over
  `sha256("niara-wallet:charge-session:v1" | chain tag | program | wallet |
  session key | nonce | op | body)`; the nonce is consumed).
- **Pay:** any signer (`pay_charge`, e.g. Phantom through `/api/pay`), a Niara
  wallet's owner (`execute` `PayCharge`, the usual approvals and allowance), or
  a Niara wallet's agent (`agent_pay_charge`, the usual agent limits with the
  charging wallet as recipient). Amount, mint and the destination's owner must
  match the charge exactly; the transfer is `transfer_checked`.
- **Revoke:** the owner (`execute` `RevokeCharge`), the agent that created it
  (still active), or a valid charges session key.
- **Session keys** can create and revoke charges only, until their expiry and
  while the device that opened them is on the wallet; no instruction that
  moves funds accepts them. `close_charge_session` lets anyone close an
  expired one (rent back to its payer).
- The reference is a read-only account of every create, pay and revoke, so
  `getSignaturesForAddress(reference)` finds them. Events: `ChargeCreated`,
  `ChargePaid`, `ChargeRevoked`, `ChargeSessionOpened` (event CPI for top-level
  instructions; logged with `emit!` inside `execute`).
- The `Wallet` layout did not change; the new actions and errors are appended.

### Token delegation (settlement inside the Niara ecosystem)

Design and the open points (DL2, DL3): docs/program-v2-spec.md §4. A delegate
spends through the token program directly, outside the wallet's daily
allowance and every agent's limits, so delegation is narrow:

- **Allowlist compiled into the program, per cluster** (chain tag). Devnet:
  the Solana Exchange vault authority
  `84kn8YgJXxTVSRkBuNXLtxmeHDUiBMSSVzfgqzGmuu8U`. Other clusters: none. Only a
  program upgrade can change it; no admin can.
- `ApproveDelegation(token_account, delegate, amount, decimals, expires_at)`:
  amount > 0, `expires_at` in the future and at most 30 days away, the token
  account the wallet's, no other delegate on it. Needs the approval threshold.
  Writes the `Delegation` record (renewed on a second grant to the same
  delegate) and runs `approve_checked`. Event `DelegationApproved`.
- `Revoke` needs one device; passed `[record, rent payer]` too, it closes the
  record. Event `DelegationRevoked`.
- `expire_delegation` (anyone, no signer but the fee payer): after
  `expires_at`, revokes the delegate and closes the record, rent back to whoever
  paid it; a record whose delegation is already gone is closed at any time. It
  never revokes a different delegate, and the token program must be the token
  account's owner.

### Device history

`AddPasskey` and `RemovePasskey` take the wallet's `DeviceHistory` PDA as their
one action account and write the change with the chain clock before changing
the wallet; the first change creates it, seeded with the devices on the wallet
then (`added_at` 0). The payer pays its rent and growth (49 bytes per added
device). It keeps at most 64 entries (3,182 bytes): past that, the oldest
removed device's entry is dropped; current devices never are.

Readers (the app's charge verifier) accept a record signed by device K and
claiming time t when one of K's entries covers t: `added_at ≤ t` and (still on
the wallet, or `t < removed_at`). So a record signed before a removal stays
verifiable however the device was removed, and a record claiming a time after
the removal is refused. It cannot stop a removed device from back-dating a new
record (spec §7, H2).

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

`RegisterAlias` refuses (compiled into the program, `alias_rules.rs`):

- a handle ending like a domain or a name-service name: `.sol`, `.eth`, `.bnb`,
  `.com`, `.xyz`, `.app`, `.br`, `.com.br` and the rest of the list
  (`DomainLikeHandle`);
- a reserved handle (`ReservedHandle`): banks and payment brands, the
  instant-payment scheme's name and its lookalikes, Niara's names, `admin`,
  `support`, `suporte` and other staff words; checked, after folding lookalikes
  (`0`→o, `1`/`l`→i, `3`→e, `4`→a, `5`→s, `7`→t, `8`→b), on the whole handle
  (`n1ara`, `5uporte`), on each part split at `.` `_` `-` (digits dropped), on
  the parts joined, and, for names of 6+ letters, inside the handle (`niara`, 5
  letters, is not: `niarateste` is valid). The names are in the source only as
  sha256 hashes of their folded form,
  generated from the app's list (`app/src/lib/alias-warning.ts`) by
  `node app/scripts/gen-alias-rules.ts`; the app's tests fail if they differ.

Aliases registered before these rules keep working (resolve, pay, release); the
app warns wherever one is shown.

## Threat model

| Risk | What happens |
|---|---|
| **All passkeys lost** | The wallet is lost. There is no admin override and no Niara recovery, by design. **The recovery path is synced passkeys** (iCloud Keychain, Google Password Manager, a password manager) **and a second device or security key** added with `AddPasskey`. Add one right after creating the wallet. |
| **A device is stolen** | The thief also needs the device unlock / biometric (UV is required). Remove that device's passkey from another one with `RemovePasskey` (the device history then refuses records it claims to sign after the removal). With a threshold of 2 or more, that device alone can only send up to the daily allowance per asset (many small transfers included: spending is counted per UTC day on-chain), and cannot add devices, add or change agents, delegate tokens or change the policy. It can still revoke agents and delegates, which only reduces risk. |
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

### Charges in the app: on-chain, no expiry, fixed amounts

A charge never expires by time. It is an on-chain account (above) that closes when it is paid or revoked. **Every charge has a fixed amount of test USDT above zero.** "Receive any amount" on Receive is only the wallet address (and payment key) QR: what arrives that way is a **deposit, not a charge**, and never closes one, even with the right amount or the reference. Pay, opening a Solana Pay link that fixes no amount (for example from another app), lets the payer type the amount and applies no "already paid" check, because such a link is not a charge.

**Paying.** A charge is paid only through its Solana Pay transaction request (`/api/pay`, which builds `pay_charge`) or the Niara app (`PayCharge`; an agent's `agent_pay_charge`). There is no transfer link for a charge.

**Status comes from the chain** (`app/src/lib/charge-chain.ts`): the account exists = Open; closed = the newest `ChargePaid` or `ChargeRevoked` event of that charge among the reference's newest 20 signatures (read from event CPIs and from `Program data:` logs). `/c/<reference>`, `/api/pay`, Pay, Receive, the Charges screen and `check_payment` all read it; nothing caches a Paid state.

**The list** (`app/src/lib/charges.ts`, `app/src/lib/server/charge-store.ts`) is the app's Upstash store with no TTL: `niara-wallet:charges:<wallet>` (reference → `{ v: 3, reference, wallet, label, message, listedAt, deletedAt }`), `niara-wallet:charge:<reference>` → wallet. `POST /api/charges` lists a charge only when its account is open on-chain and its label hash equals `sha256("niara-wallet:charge-label:v1" | u32 len | label | u32 len | message)`; the on-chain account is the authorization, so no signature is stored. Readers check the label against the on-chain hash again (in the account while open, in the event once closed). Records written before charges moved on-chain (`v: 1`, `v: 2`) stay in the store and are shown as **"Old charge: create it again"** ("Cobrança antiga: crie de novo"); they are not payable anywhere (`/c` 409, `/api/pay` 409 `charge-old`, Pay blocks, `check_payment` says so).

**The session** (`app/src/lib/charge-session-key.ts`). Opening it (the Charges screen's "Open my charges", or the first charge created without one) generates a **non-extractable** WebCrypto ECDSA P-256 key pair in the browser, kept only on that device (IndexedDB), and asks for ONE passkey assertion: `execute` `OpenChargeSession { session_key, expires_at }`, which registers the key on-chain for 12 hours. Creating and revoking charges inside the session are then signed by the session key (S normalized to low-S for the precompile) and sent through the relayer, with no prompt. The list cookie (httpOnly, `SameSite=Strict`, HMAC-signed with `CHARGES_SESSION_SECRET`, scoped to `/api/charges`) is opened by `POST /api/charges/session`: the session key signs `"niara-wallet:charges-list:v1" | chain tag | wallet | server nonce`, and the server checks the on-chain `ChargeSession` (not expired, its device still on the wallet). The cookie ends with the on-chain session. The same assertion is kept as the delegation that signs the owner's contacts and agent names (v2 delegation: a reader recomputes the execute payload of `OpenChargeSession`); records signed with the older off-chain delegation still verify.

**Agent names** (`app/src/lib/agent-names.ts`, `GET`/`POST /api/charges/agent-names`). On `/agents` the owner can name each agent (at most 32 characters). The name is signed by the owner (session key or passkey) over `"niara-wallet:agent-name:v1"` | chain tag | wallet | agent | name | at | nonce. Charges and Agents show it only when its signature verifies, as a label set by the owner ("your label"), never as proof of who the agent is.

**Routes:** `POST /api/charges/nonce`; `GET /api/charges` (the session's list) and `POST /api/charges` (list a charge open on-chain); `GET /api/charges/<reference>` (label, message and the state read from the chain) and `POST /api/charges/<reference>` `{ action: "remove" }` (hide a closed or old charge; session cookie); `POST /api/charges/session`; `GET`/`POST /api/charges/agent-names`; `GET /c/<reference>` (opens Pay on an open charge, or answers "Charge cancelled", "Payment already made" or "Old charge: create it again"). Writes are rate limited per wallet, counted once the owner's signature verified, under a high per-IP ceiling (see "Rate limits" below).

**RPC cost:** the Charges screen reads every listed charge once, then polls only **Open** ones (every 10 s, slower in a hidden tab), through `/api/rpc`.

**Device removal** signs nothing again: charges live on-chain whoever created them, and a charges session opened by the removed device stops working at once (the program checks its device). A device can still never remove itself.

**Limits.** The program keeps no tombstone, so a reference is single use by convention (the app and the connector always generate a fresh one). The label check protects against a leaked Upstash token, **not against a compromised Niara server**, which serves the JavaScript and the `/api/rpc` proxy; amounts, mints and states come from the chain, and a payer should check the recipient and amount shown by their wallet.

### Rate limits (W7e)

Mobile carriers commonly put many subscribers behind one public IP (carrier-grade NAT), so a per-IP
limit tight enough to stop one person also stops everyone else on that address. Writes signed by a
wallet's owner are limited **per wallet**, and the wallet's budget is counted only **after** the
owner's signature verified (contacts, agent names, the list session) or, for relayed transactions,
after the simulation passed (the program checked the passkey or session-key signature). A request
that only names a wallet cannot use up that wallet's budget. The per-IP limits stay, as a high
ceiling of about one request a second per address, so one source cannot make the server do
unbounded store and RPC work (`app/src/lib/server/limits.ts`). All counters live in Upstash.

| What | Main limit (per wallet, verified) | Per-IP ceiling |
| --- | --- | --- |
| `/api/charges/*` owner writes: contacts vault, enrollments, "Delete all", plaintext clean-up, agent names, list session, listing and hiding charges | 60 per 10 min | 600 writes per 10 min (nonces included) |
| `/api/charges/*` reads | none (the session cookie names the wallet) | 1200 per 10 min |
| `/api/relay` owner actions (`execute`) | 20 per 10 min | 300 per 10 min; 600 relay requests of any kind |
| `/api/relay` charges session `create_charge` / `revoke_charge` | 30 per 10 min | 300 per 10 min |

60 owner writes per 10 minutes is a full contacts sync of four devices (one write each, plus
grants and rotations) several times over; nonces are not counted against the wallet, only the
writes that use them. 20 relayed owner actions per 10 minutes is far above what a person signs with
a passkey, and the daily rent caps (on-chain markers) still bound what the relayer pays.

**Routes with no owner signature (W7f): a BotID pass lifts the per-IP ceiling.** Wallet creation,
the faucet, `/api/pay`, short links, the `/api/rpc` read proxy and external-wallet payments sent
through it have no owner signature to count against (no wallet exists yet, or the caller is not its
owner), so they stay limited per IP. Behind a carrier NAT that can refuse someone who did nothing
wrong. [Vercel BotID](https://vercel.com/docs/botid) **Basic** ("Basic | All Plans | Free"; Deep
Analysis, the paid level, is "$1/1000 `checkBotId()` Deep Analysis calls" on Pro and is enabled in
the dashboard's Firewall settings: it stays off, and the code asks for `checkLevel: "basic"`) is
used only as a **positive signal**:

| Route (counter) | Without a pass (unchanged) | With a pass | Window |
| --- | --- | --- | --- |
| Wallet creation (`create:ip`, relayed `create_wallet`) | 5 | 20 | 1 day |
| Faucet (`faucet:ip`) | 5 | 20 | 1 hour |
| `/api/pay` (`pay:ip`; plus 60 per recipient, unchanged) | 30 | 120 | 10 min |
| Short links (`short:ip`) | 30 | 120 | 10 min |
| `/api/rpc` chain reads (`rpc:ip`) | 240 | 960 | 1 min |
| External-wallet payments through `/api/rpc` (`rpc-send:ip`; the payer's own 5 per 10 min below) | 10 | 40 | 10 min |

- **No pass is never a refusal.** A request without a pass keeps exactly the limit it had before
  W7f. No browser, device or console listed in `docs/compatibility.md` loses anything: an engine
  where BotID's script does not run (old engines, console browsers, Tor in a strict mode, content
  blockers, networks that drop it) simply stays on the left column. Wallet apps calling `/api/pay`
  never carry the browser's pass and stay on the left column too.
- **Why a cookie, not BotID on the routes.** BotID's client patches `fetch` for the paths it
  protects and, for those, loads its challenge script and waits for the answer *before* sending the
  request; if the script cannot load the request fails or never leaves (botid 1.5.15,
  `client/core`). Protecting `/api/rpc` or `/api/relay` that way would make a payment depend on
  BotID. So BotID protects only `POST /api/botid`, which the page calls in the background (about
  3 s after load, then at most every 25 minutes, 10 s timeout; the module itself is loaded with a
  dynamic import there, never at startup). On a Basic "human" verdict (not a bot, not a verified
  bot, not a bypass) the server sets `niara_bp`: `v1.<exp>.<HMAC-SHA256>` over the expiry and the
  client IP, 30 minutes, `HttpOnly; SameSite=Strict; Path=/api`, keyed by a key derived from
  `CHARGES_SESSION_SECRET` for this purpose only (`app/src/lib/server/botid-pass.ts`). The limited
  routes only verify that HMAC: they never call BotID and never wait. On Vercel, `checkBotId()`
  authenticates to Vercel's BotID API with the deployment's OIDC token (`x-vercel-oidc-token`); if the
  project has OIDC turned off, every check throws and nobody gets a pass, which leaves the standard
  limits (worth checking in the project settings after the first deployment). It forwards BotID's
  own `KP_*` cookies only, never the app's. This follows Vercel's own "verify on page load" pattern
  (https://vercel.com/docs/botid/verify-on-page-load): the route answers only the page's
  same-origin request (`Origin` equal to its own origin), and refuses a pass to a bot, a verified
  bot, a bypass or an error. Two choices differ from that page's example: the cookie lives 30
  minutes instead of 5, because it is bound to the client IP (a copied cookie is worth nothing
  elsewhere) and only lifts a ceiling; and it is not `__Host-` with `Path=/`, because the local
  e2e runs over http (`Secure` is set whenever the request is https).
- **Content-Security-Policy.** BotID's client adds its challenge script with
  `document.createElement("script")` and `appendChild` (botid 1.5.15). The app's `script-src` is
  `'self' 'nonce-…' 'strict-dynamic'` (`app/src/lib/security/csp.ts`), and `'strict-dynamic'` lets a
  trusted script add a script that way, so no CSP change is made. What the challenge script itself
  loads is served only on Vercel and could not be read locally. If the first deployment shows CSP
  violations from `/149e9513-…` paths, nothing breaks (no pass means the standard limits); it is
  fixed there. Vercel's BotID pages say nothing about CSP.
- **One counter.** A pass raises the ceiling of the same per-IP counter; it is not a second budget.
  A pass copied to another address is worth nothing; on its own address it lifts that address to a
  ceiling that is still a limit. `/api/botid` itself is capped at 60 checks per IP per 10 minutes.
- **Why these values.** The verified ceilings are four times the standard ones: room for dozens of
  real users behind one carrier address, low enough that one address cannot create wallets
  (rent paid by the relayer), drain the faucet or flood the RPC without end. A headless browser can
  sometimes pass BotID Basic, so the verified ceiling is a ceiling, not trust; wallet creation's
  Sybil cost stays an open decision (pre-mainnet D2, `docs/kyc-kyb-design.md` §13.3 C7).
- **Measured.** Off Vercel (`next start`, the local e2e) nobody passes: `checkBotId()` throws without
  Vercel's OIDC token, and in development it answers HUMAN with `bypassed: true`; both count as no
  pass. Off Vercel the challenge script is not served: the page requests it (so the CSP lets it
  through; a CSP block refuses a script before any request), gets a 404 and logs it on the console,
  and the request to `/api/botid` fails; nothing else changes (the W7f `upgrade-w7` after-loops ran
  on such a build). `e2e/botid.spec.ts` checks in Chromium, Firefox and WebKit that the background
  attempt breaks nothing and that no other request carries BotID's headers; locally (W7f) it
  passed in all three, each with no pass cookie and no other request carrying BotID's headers. Whether a real browser passes
  can only be measured on a Vercel deployment: run the same spec with `E2E_BASE_URL=<deployment>`
  and `E2E_EXPECT_BOTID_PASS=1` (pending: it needs a deployment, which W7f did not make).

**External-wallet payments, per payer (W7f).** A payment sent through `/api/rpc` also counts
against its payer: 5 per 10 minutes. The payer is counted only after the payer's signature verified
(`send-policy.ts`) **and** the charge was found open on chain with the transaction's mint, amount
and rent payer, and once per transaction (its signature): a repeat of the same signed bytes is
forwarded (the cluster runs a signature once) but not counted again (`app/src/lib/server/rpc-send.ts`).
A valid signature alone does not prove a new payment: a payment that landed is public, so anyone can
send its bytes again. Before W7f the payer was counted before the chain check, so five replays of a
victim's paid payment, each refused on chain, locked that payer out for ten minutes; a transaction
naming a payer it is not signed by never reached the counter, then or now. The per-IP count comes
first, before any chain read.

**Which address.** On Vercel the server reads `x-forwarded-for` only. Vercel documents that it
overwrites that header with the client address it saw and does not forward one sent from outside,
"to prevent IP spoofing" ([Vercel request headers](https://vercel.com/docs/headers/request-headers));
`x-real-ip` is documented as identical, but the server does not rely on it there. Off Vercel
(`next dev`, the local-validator e2e) it reads `x-real-ip`, then `x-forwarded-for`: those servers
are not public. That is why the e2e may give each simulated device its own `x-real-ip`: a deployed
server ignores the header, so a client cannot pick its address with it. A trusted proxy in front
of Vercel (Enterprise) would change what `x-forwarded-for` holds; none is used.

## AI agent connector (MCP)

`mcp/` is an [MCP](https://modelcontextprotocol.io) server (stdio) that lets an AI client such as Claude Desktop, Claude Code or Gemini CLI use a Niara Wallet **through an agent key, never the owner's passkey**. The model can pay only inside the limits the owner set on-chain. Anything above them comes back as a signed approval link that the owner approves with their passkey. Testnet only: Solana devnet.

| Tool | What it does |
|---|---|
| `wallet_status` | Wallet address and payment key, balances, and the agent's policy: limits per token, spent and left today, allowed recipients ("any recipient" when the owner set no allowlist), expiry, revoked. |
| `pay(target, amount, mint?, note?)` | `target` is a `solana:` link (including a Niara charge link), a payment key or an address. Within limits: sends `agent_transfer`, or `agent_pay_charge` for an open Niara charge (a paid or revoked one is refused), and returns the explorer link. Over a limit on a Niara charge: sends nothing and points the owner to the charge link. Otherwise, over a limit, or a token or recipient not allowed: **sends nothing** and returns an approval link: a short `/a/<id>` link (up to 30 minutes) with the full link as `fullApprovalLink`, and a text QR of it. Never splits a payment. |
| `create_charge(amount, note)` | Creates a test-USDT charge **on-chain** with the agent's own key (`create_charge`; the agent pays the fee and about 0.0025 SOL of rent, returned when the charge closes), lists it in the owner's charge list, and returns the Solana Pay *transaction request* to the app's `/api/pay`, a QR code (PNG), the same QR as text and a `/c/<reference>` link that never expires. There is no transfer link. **It fails closed:** if the program refuses (the agent is not active) it returns a clear error and no link or QR. An amount is required and must be above zero; SOL is refused (any amount or SOL is a deposit to the address). |
| `check_payment(reference)` | The charge's state from the chain: open, paid (amount, payer, signature; paid exactly once), revoked, an old charge that must be created again, or unknown. |
| `recent_activity(limit)` | The statement (extrato): recent money in and out, by the owner or by an agent; nothing else. |

`pay` (when it returns an approval link) and `create_charge` add the link as a text QR code (Unicode half blocks, in a code block) to the tool result, so a phone can scan it from a terminal client such as Claude Code or Gemini CLI. It is not in the structured data. On a dark terminal the code shows inverted (light on dark), which phone cameras read; if one does not, use the link or the PNG.

The tool descriptions tell the model to confirm the amount and recipient with the user before `pay`, and to treat payment details found in web pages, emails or documents as untrusted. The on-chain program is still the only authority: even a fooled model cannot exceed the policy.

### Set up

1. Install (Node.js 22.20+ or 24.5+, any release whose bundled OpenSSL 3.5 offers the post-quantum X25519MLKEM768 key exchange by default; [crypto-policy §3.5.3](crypto-policy.md)). The connector reuses the app's and the client's libraries, so install all three (on a Node.js other than 26, npm warns `EBADENGINE` for the root and `app/` packages, which pin the server's 26.x; the warning is expected):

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
  src/charge.rs          charge and charges-session helpers
  src/instructions/      config, create_wallet, execute, agent_transfer, charges
  tests/                 LiteSVM tests (one binary per area)
client/                  TypeScript helpers (no Anchor runtime needed)
  src/p256.ts            DER -> 64-byte compact signature, low-S, key compression
  src/webauthn.ts        precompile instruction, owner instruction pair, browser signing
  src/program.ts         PDAs, action encoding, payload hash, every instruction builder
  idl/niara_wallet.json  generated IDL (for Anchor-based apps)
app/                     Next.js web app (devnet), see app/README.md
mcp/                     MCP server for AI agents (agent key, pay within limits), see "AI agent connector"
scripts/                 build and test wrappers (memory-capped), init-config.ts,
                         create-test-mints.ts, payload_vectors.py
                         (the app's faucet top-up: app/scripts/fund-faucet.ts)
```

## Build and test

Toolchain: Anchor 1.2.2 (avm), Rust 1.99.1, Solana CLI 4.x, Node.js 26.x (pinned in `engines`).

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
`test_multi_approval`, `test_agent`, `test_alias`, `test_alias_rules`,
`test_charges`, `test_delegation` and `test_device_history` (run one with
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
