# Hosted connector design

Status: **design only. Nothing in this document is built.** Every sentence in the
"Current state" section describes code that exists in this repository today.
Everything else is a plan, written in the future or conditional tense on purpose.

Niara Wallet is a **testnet-only** project (Solana devnet, a test USDT, test
passkeys). It is not audited. Nothing here changes that.

## 1. Goal and decisions already made

Goal: the `niara-agent` MCP connector becomes a **hosted connector** that users
add inside LLM chats (Claude, ChatGPT, Gemini, Grok) and that also reaches them
on WhatsApp, **without Niara holding any key that can move user funds**.

The founder has decided the following. They are recorded as decided, not as
proposals:

| # | Decision |
|---|---|
| 1 | **Mode A is the default for every wallet: propose only.** The hosted MCP server holds no signing key. |
| 2 | **Mode B is optional and user-controlled: device signer.** The agent's ed25519 key lives on a device the user controls; the hosted server only relays requests to it. |
| 3 | **Mode C (agent key in an attested enclave) is parked.** |
| 4a | **Independent exit:** the user can register an external Solana key as an owner of the wallet PDA. |
| 4b | **Readable approval:** the approval page builds every line it shows by decoding the exact message the passkey will sign, and verifies the agent's signature in the browser. |
| 4c | **Verifiable front end:** open source, reproducible build, a published hash per production release. |

The existing planning text in `README.md` (lines about a hosted connector in
"Known limitations" and "Roadmap") and in `docs/technical-reference.md` (section
"Hosted connector for ChatGPT and Grok: planned") says that Niara *would hold a
limited agent key*. **Decision 1 replaces that plan.** Those two passages are not
edited by this change and will have to be updated when the design is accepted.

## 2. Current state

What exists today, with the files that show it.

### 2.1 The Anchor program (`programs/niara_wallet/src/`)

- **Owners are P-256 passkeys only.** `Wallet.passkeys` holds up to
  `MAX_PASSKEYS = 4` compressed P-256 keys (`state.rs`). The wallet address is
  `["wallet", sha256(first passkey)]` and never changes. There is **no other owner
  type**: an ed25519 key (Phantom, a hardware wallet) cannot be an owner today.
- **Owner path.** `execute` (`lib.rs`, `instructions/execute.rs`) accepts a
  `WalletAction` only with a secp256r1 precompile instruction in the same
  transaction carrying 1 to 4 passkey signatures over a 32-byte payload hash
  (`webauthn.rs`, `execute_payload_hash`: chain tag, program id, wallet, borsh
  action, nonce, expiry). The nonce is consumed on every action.
- **WebAuthn context.** `Config` stores a fixed chain tag and up to 4
  (`rp_id_hash`, `origin`) pairs (`state.rs`, `instructions/config.rs`). An
  assertion is accepted only if its origin and rpId hash match one pair. The
  admin (the program's upgrade authority) can replace the pairs. In
  `app/src/lib/config.ts` the configured origins are `http://localhost:3000` and
  `https://wallet.niaraglobal.com`, with rpId `niaraglobal.com`.
- **Approval threshold.** `Wallet.approval_threshold` (1 to the number of
  passkeys), set by `SetPolicy`. `WalletAction::required_approvals`
  (`actions.rs`) says which actions need it: `AddPasskey`, `RemovePasskey`,
  `AddAgent`, `UpdateAgentLimits`, `Approve` (token delegation) and `SetPolicy`
  always; a transfer only when it does not fit in today's single-approval
  allowance. `RevokeAgent`, `Revoke` and the alias actions need **one** passkey.
- **Daily allowance.** `sol_daily_allowance` plus up to 4 per-mint allowances,
  with `spent_today` counters that roll at the UTC day (`state.rs`,
  `Wallet::roll_day`, `fits_allowance`). Transfers approved by fewer passkeys
  than the threshold count against it; the threshold's approvals do not.
- **Agent delegation.** `AddAgent` creates an `AgentPolicy` PDA
  `["agent", wallet, agent]` (`actions.rs`, `state.rs`): 1 to 4 mints, each with
  `max_per_payment` and `daily_cap`; up to 8 allowed recipients (empty means any
  recipient); a mandatory `expires_at`; a `revoked` flag.
- **Agent path.** `agent_transfer` (`instructions/agent_transfer.rs`) is signed
  by the agent's own ed25519 key and moves **tokens only** (it takes token
  accounts; no SOL). It checks revoked, expiry, recipient match, recipient
  allowlist, mint, per-payment maximum and daily cap, then does
  `transfer_checked` signed by the wallet PDA.
- **Revocation.** `RevokeAgent` sets `revoked = true` and needs one passkey.
  `UpdateAgentLimits` and `RevokeAgent` both refuse an already revoked policy
  (`policy_account`), so a revoked agent key is not reused by the program's own
  update path.
- **Not audited; single upgrade key.** The upgrade authority, and so the config
  admin, is one devnet key (`README.md`, "Known limitations").

### 2.2 The web app (`app/src/`)

- **`/approve`** (`app/approve/page.tsx`, `components/ApproveScreen.tsx`,
  `lib/approval.ts`). An agent's request arrives as `/approve#a=<base64url
  JSON>`, a `v: 1` proposal for `transferToken`, `transferSol` or
  `updateAgentLimits`, signed by the agent's ed25519 key over
  `"niara-wallet:approval:v1" | wallet | agent | action | expiresAt | note`.
  `decodeProposal` verifies that signature in the browser and refuses a bad or
  expired one. The owner then signs the action with a passkey
  (`lib/owner.ts`, `signWith` → `executePayloadHash` → `getAssertion`); the
  agent signature proves who asked and authorizes nothing. Section 7.2 lists the
  gaps in this page.
- **`/a/[id]`** (`app/a/[id]/route.ts`). `GET` looks up an 8-character base62 id
  and answers `302` to the full `/approve#a=...` or `/cosign#...` link, with
  `Cache-Control: no-store` and `Referrer-Policy: no-referrer`; an unknown or
  expired id gets a 404 page. The route has no rate limit of its own.
- **`/api/short`** (`app/api/short/route.ts`, `lib/short-link.ts`,
  `lib/server/short-store.ts`). `POST { link }` checks the request as its page
  would (including the agent's signature), stores it, and returns
  `<origin>/a/<id>`. The id has about 47 bits. The store is **Upstash** under
  `niara-wallet:short:<id>` with a TTL of at most 30 minutes (`SHORT_MAX_TTL_SEC`),
  or per-instance memory when Upstash is not configured (documented as not
  suitable for production on Vercel). Creation is limited to 30 per IP per 10
  minutes. **What the server stores is the whole signed request**: wallet,
  agent, recipient, amount, mint, reference and note.
- **`/api/pay`** (`app/api/pay/route.ts`). This is a **Solana Pay transaction
  request** for charges: the payer's wallet posts `{ account }` and gets back a
  transaction that the payer pays and signs. It is **not** the MCP `pay` tool;
  the names only overlap. It refuses a charge that is already paid (by the
  shared rule below) or that its owner revoked.
- **The paid rule** (`lib/payment-proof.ts`). A charge or an approval counts as
  paid only when a successful transaction lists its reference **and** credits
  exactly the expected amount of the expected mint to the expected recipient
  account, as in Solana Pay's `validateTransfer`. A transaction that merely
  includes the (public) reference is reported as "reference used, payment not
  valid" and never as paid. `/api/pay`, `/approve`, `/api/short/used`,
  `/cosign`, Pay, Receive, the Charges screen and the MCP `check_payment` all
  use it.
- **The charge registry** (`lib/charges.ts`, `lib/server/charge-store.ts`,
  `/api/charges/*`, `/c/<reference>`, the `/charges` screen). Charges are kept
  in Upstash keyed by wallet, with **no expiry**: a charge closes only when it
  is paid with a valid payment or revoked by its owner. Writes are proved by the
  wallet's own keys over a single-use server nonce: one passkey assertion,
  checked on the server against a device key read from the wallet's on-chain
  account, or an ed25519 signature by an agent that is active on-chain. Every
  record keeps the exact signed message and its proof (and those of its
  revocation and removal), and readers check them again against the chain
  (`lib/charge-verify.ts`; see the threat model for what that covers). The
  list opens with one passkey assertion, which also signs a delegation to a
  non-extractable P-256 session key generated in the browser (kept only on that
  device) and sets an httpOnly session cookie signed with
  `CHARGES_SESSION_SECRET`, both for 12 hours. Inside the session, charges are
  signed by the session key with no passkey prompt; revoking and removing still
  need a fresh passkey assertion. Every charge has a fixed amount. The owner can
  name agents; a name is signed and shown only when it verifies, as a label,
  never as identity. `create_charge` fails closed: no registration, no link.
  Niara holds no key for any of this.
- **`/api/relay`** (`app/api/relay/route.ts`, `lib/server/relay-policy.ts`). A
  fee relayer holding `RELAYER_SECRET_KEY`. It rebuilds the transaction with
  itself as fee payer and accepts only the instruction shapes in
  `relay-policy.ts`. The relayer key pays fees and rent and has no authority
  over any wallet. It is a Niara-held key, but not one that can move user
  funds.
- **`/api/rpc`, `/api/faucet`.** A same-origin RPC read proxy with a method
  allowlist, and a devnet test-token faucet. All server routes refuse to run
  unless the RPC is Solana devnet (`lib/server/cluster.ts`).

### 2.3 The MCP connector (`mcp/src/`)

- **Local, stdio only.** `cli.ts` connects `StdioServerTransport`. There is no
  HTTP transport, no authentication of callers, no multi-user state, and no
  hosted deployment.
- **The agent key sits on the user's machine** in `~/.niara-agent/key.json`
  (`key.ts`, mode 0600), generated on first run.
- **Five tools** (`server.ts`): `wallet_status`, `pay`, `create_charge`,
  `check_payment`, `recent_activity`.
- **`pay` signs today.** If the payment is inside the agent's on-chain limits
  (pre-check in `policy.ts`, mirrored from `agent_transfer.rs`), `agent.ts`
  `send()` signs with the local key (`tx.sign([this.keypair])`) and submits. The
  agent key is also the fee payer, so it needs a little devnet SOL. If the
  payment is outside the limits, nothing is sent and `approvalOutput()` returns
  an agent-signed approval link (short link from `/api/short` when available,
  the full link as fallback), a **text** QR code (`qr.ts`, `qrBlock`) and a
  `wa.me` share link (`whatsappShareUrl` in `app/src/lib/cosign.ts`).
- **PNG QR exists only for `create_charge`** (`agent.ts`, `image/png`). The
  `pay` approval QR is text only.
- **The model is asked to confirm, not forced.** The `pay` description tells the
  model to get the user's explicit confirmation and to treat page or message
  content as untrusted (`server.ts`, `UNTRUSTED`). Nothing enforces that.

### 2.4 What does not exist

- No hosted MCP server, no HTTP or SSE transport, no OAuth.
- No WhatsApp integration beyond the `wa.me` share link. No WhatsApp bot,
  business account, or file delivery.
- No external (ed25519) owner, no time-locked recovery, and no way to sign for
  a wallet without a passkey bound to `niaraglobal.com`.
- No reproducible build, no published release hashes, no `LICENSE` file in the
  repository. The only CI workflow is `.github/workflows/no-ai-attribution.yml`.
- No device signer, no enclave signer.

## 3. The three modes

| | Mode A | Mode B | Mode C |
|---|---|---|---|
| Status | Decided, default | Decided, optional | Parked |
| Agent key | None | On a user device | In an attested enclave |
| Who signs a payment | The owner's passkey | The device (within on-chain limits), else the passkey | The enclave (within on-chain limits) |
| Hosted server holds a signing key | No | No | No, but see section 6 |
| Maximum silent loss | Zero | The agent's on-chain limits | The agent's on-chain limits |

## 4. Mode A: propose only (default)

**Decided behavior.** The hosted MCP server holds no signing key. The tool names
stay the same: `wallet_status`, `pay`, `create_charge`, `check_payment`,
`recent_activity`.

- **`pay` never signs.** It returns an approval link, a short link of the form
  `/a/<id>`, plus a QR code of that link as a **PNG file**. The link and the PNG
  are delivered in the LLM chat and on WhatsApp. The user approves with a
  passkey on `/approve`.
- **What the server stores.** Short links in Upstash for at most 30 minutes,
  which means the signed request behind each link (section 2.2); the charge
  registry, with no expiry (amount, mint, label, message, who created it, when
  it was revoked, its cached final state); single-use write nonces (5 minutes);
  and "already paid" markers (24 hours). It reads only
  **public on-chain data** (balances, policies, activity) through its RPC. It
  holds no key that can move funds. Any other store (for example a mapping from
  a chat identity to a wallet address) would be new and is an open decision
  (section 9).
- **What changes from today.** `pay` stops sending even inside limits; the PNG
  QR for `pay` is new (today it is text); the WhatsApp delivery is new (today
  only a `wa.me` link exists); `wallet_status` can no longer describe "this
  agent's policy", because there is no agent key; it will describe the wallet
  and whether Mode B is on.
- **Who signs the proposal (decided).** Today the approval payload is signed by
  the agent's key (`lib/approval.ts`). In Mode A **nobody signs the proposal**,
  because the server holds no key. The approval page will label such a request
  "not verified" and will rely on decoding the exact bytes the passkey signs
  (7.2), not on an agent signature. Requirement 4b's signature check therefore
  applies only where a signer exists, which is Mode B. Consequence: anyone who
  knows a wallet address can craft an approval link for it; the passkey approval
  and the on-page decoding are the only gates. Mode A is not built, so the
  "not verified" label does not exist yet.

## 5. Mode B: device signer (optional)

**Decided behavior.** The user can turn Mode B on and off.

- The agent's ed25519 key is **generated and kept on a device the user controls**
  (a phone or a computer). The hosted server only **relays requests** to that
  device.
- A payment **within the on-chain agent limits** is signed on the device
  (`agent_transfer`, section 2.1). If the device is **offline**, or the payment is
  **above the limits**, the flow **falls back to Mode A** (an approval link).
- **Turning B on** registers the agent with on-chain limits through `AddAgent`.
  This is an existing owner action and needs the wallet's approval threshold
  (section 2.1). **Turning B off** revokes the agent through `RevokeAgent`,
  which needs **one** passkey. The limits are the existing ones: up to 4 mints,
  per-payment maximum, daily cap, up to 8 recipients, mandatory expiry.
- Because a revoked policy cannot be updated, turning B on again will most
  likely mean registering a new key. This follows from `policy_account`; it is
  not tested.

**Requirements the design must meet, whichever device option is chosen:**

- The device must **not sign blindly** what the server sends. It should rebuild
  the transaction itself from the request fields and check it against the
  on-chain policy (the logic in `mcp/src/policy.ts`), the same principle as 4b.
- The agent key pays its own fee today (`agent.ts`), so it must hold a little
  SOL. Who pays fees for device-signed payments is open (section 9).
- The maximum silent loss is the on-chain limits. There is no human
  confirmation inside the limits; the model is *asked* to confirm, nothing
  enforces it (section 2.3).

### 5.1 Device options (not chosen)

| | Browser / PWA with a non-extractable key | Small desktop or phone daemon |
|---|---|---|
| Key storage | WebCrypto key marked non-extractable, held in the browser's storage | A key file, as `mcp/src/key.ts` does today, or an OS keystore |
| Install effort | None beyond opening the app | A program to install and keep running |
| Can malware copy the key | The key cannot be exported through the API, but code running inside the page or the browser profile can still ask it to sign | A file key can be copied by anything running as the user; an OS keystore raises the bar, depending on the platform |
| Works when closed | Probably not reliably: browsers may suspend background pages, so it likely needs the app open or a push wake-up (platform behavior not verified here) | Yes while the machine is on and the program runs |
| Offline behavior | Falls back to Mode A | Falls back to Mode A |
| Platform support | Needs ed25519 in WebCrypto with non-extractable keys; support across Chrome, Safari and Firefox **has not been verified for this document** | Anything that runs Node or a small binary; phones are harder than computers |
| Update and trust | Code is served by Niara's front end on each load (see 7.3) | Code is installed once; a signed, reproducible binary would be needed |

Both options leave the same worst case after a device compromise: spending up to
the on-chain limits until revoked or expired (section 8). No choice is made here.

## 6. Mode C: parked

The agent key would live in an attested enclave (a trusted execution
environment), so that an agent can pay 24/7 without a user device.

It is **parked**. It would only be considered if there is real demand for agents
that keep working with every user device off.

It is **not zero custody**. Someone operates the enclave host and chooses the
code that runs in it; the user trusts that operator, the code, and the hardware
vendor's attestation. A flaw or a malicious update in any of them could make the
enclave sign payments the user did not want, up to the on-chain agent limits.
The on-chain limits would still be the ceiling, but this is a trust in Niara or
its cloud that Modes A and B do not need. It must never be described as
non-custodial.

## 7. User freedom fixes

### 7.1 Independent exit (4a, decided)

**Decision.** The user can register an **external Solana key** (for example
Phantom or a hardware wallet) as an owner of the wallet PDA, so funds can be
recovered and withdrawn **without Niara's domain or servers**.

**Why this is needed.** Passkeys are bound to the rpId `niaraglobal.com`. The
browser only signs for that rpId from an origin that belongs to it, and the
program accepts an assertion only for a configured (rpId hash, origin) pair
(`Config`, section 2.1). So if the site is down, the domain is lost or the front
end is compromised, **the user cannot sign anywhere else**, however good the
code in `client/` is. Today an ed25519 key cannot be an owner at all, and the
config admin is a single devnet key.

A partial path exists in principle: the admin can add another (rpId, origin)
pair, and a passkey for that rpId can be added with `AddPasskey`. That depends
on Niara's admin key acting, so it is not independence.

**Design space** (nothing below is chosen):

1. **An external key as one more signer counted toward the threshold.** A new
   owner kind in `Wallet` (a layout change; `Wallet::load` already shows how
   legacy layouts are read), counted with the passkeys by `required_approvals`.
   Interaction with a threshold of 2 or more: an external key alone is **not**
   enough. With a threshold of 2 over {passkey A, passkey B, external key E}, a
   dead domain leaves E alone, and E alone cannot reach 2. The exit only works
   if the user holds at least `threshold` usable keys outside Niara (for example
   two external keys), or if the rule below applies.
2. **A time-locked solo recovery that any passkey can cancel.** The external key
   starts a recovery; after a delay, if no passkey cancelled it, the key may
   withdraw (or become sole owner). Cancelling needs one passkey, like the other
   risk-reducing actions today (`RevokeAgent`). This works for any threshold,
   including when the passkeys are unusable, because nobody cancels. It needs
   new on-chain state (a pending recovery and its start time) and an event.
3. **Both** (1 for normal use, 2 as the escape hatch).

**Open decisions for this item** (section 9): the delay length; whether the
recovery can move everything or only withdraw to a destination fixed in advance;
who may cancel; how the user is warned that a recovery started, given that
Niara's servers may be the thing that is down.

These are **program changes**. The program is unaudited and upgradeable by one
key, so any of them needs its own design, tests and review first.

### 7.2 Readable approval (4b, decided)

**Decision.** The approval page must build **every line it shows** (recipient,
amount, mint, payer) by **decoding the exact message the passkey will sign**,
never from fields the server sends separately, and it must **verify the agent's
signature on the approval payload in the browser**.

What `/approve` does today, and the gaps (from reading
`components/ApproveScreen.tsx`, `lib/approval.ts`, `lib/owner.ts`; not from
running the page):

| Today | Gap against 4b |
|---|---|
| The agent's ed25519 signature is verified in the browser (`decodeProposal`) before anything renders. | Works as intended. It is silent on success and does not exist in Mode A (section 4). |
| The page shows fields from the decoded proposal JSON, and the passkey signs the borsh encoding of that same `proposal.action`. | The shown values are **not** obtained by decoding the bytes that become the challenge. Nothing proves that what is displayed is what is hashed. A decode of the final `executePayloadHash` input, shown back to the user, is missing. |
| The page shows recipient, agent, amount and an expiry. | The **payer (the wallet)** is not shown; only the agent is. |
| The mint is shown as `USDT` or a shortened address (`short()`); the row labelled "token" actually shows the action kind. | The **full mint address** is never shown, so a look-alike mint is easy to miss. |
| The amount is formatted with the decimals read from the chain (`fetchMint`). | The action that gets signed carries the `decimals` from the link. The two can differ; the token program would reject a mismatch, but the page does not show or compare them. |
| For `updateAgentLimits`, every mint is formatted with the decimals of the **first** mint (`decimals ?? 0`). | Wrong amounts for a policy with more than one mint. |
| The agent's registration status is shown (registered, revoked, expired, unknown). | **Fixed in the app for revoked and expired agents:** Approve is off and the page says why, in PT and EN. An unregistered ("unknown") agent is still only a warning. The program itself never looks at the proposing agent when the owner approves (measured on a local validator), so this stays a page-level control. |
| The "expires" row shows the proposal's expiry. | The signed payload's own **nonce and expiry** (created when the user taps approve, `owner.ts`) and the chain tag are not shown. |
| The agent's note is shown in quotes. | The note is free text from the agent (or the LLM behind it) and is not signed by the passkey; it is not visually marked as untrusted. |
| A short link opens the page through a server redirect. | For a short link the server sees and serves the request, so the "fragment is never sent to a server" property of a full link does not hold; see the threat model. |
| An approved link is not marked used. | **Fixed in the app (decision 9):** every new proposal carries a reference that is an account of the execute transaction; before enabling Approve the page looks the reference up through `/api/rpc` (newest 20 signatures; paid means a valid payment: the reference and exactly the requested amount of the mint to the recipient) and shows "Payment already made" with the transaction link. If the lookup fails, Approve stays off. Limits: a link issued before this change has no reference and gets a notice instead of a check; the multi-device `/cosign` page runs the same check; the program still keeps no record of a consumed proposal, so a client that skips the page can still approve twice at the next nonce (measured on a local validator). |
| The OS passkey prompt shows no transaction details; the challenge is an opaque hash. | This cannot be fixed on the page. The page is the **only** place the user reads what they sign, which is why it must be built from the signed bytes. |

### 7.3 Verifiable front end (4c, decided)

**Decision.** The front end is open source, builds reproducibly, and each
production release has a **published hash**, so third parties can check that
`wallet.niaraglobal.com` serves the reviewed code.

Today: the repository has a GitHub remote but **no `LICENSE` file**, no
reproducible-build setup, no release manifest and no published hashes.

What would be needed (design, not built):

- A license, and a pinned toolchain (Node version, `npm ci` from the lockfile)
  with one documented build command.
- A build that produces the same output from the same commit, and a manifest of
  per-file sha256 values with a root hash, produced for each release.
- A published hash per production release, in a place chosen in section 9, so
  the served assets can be compared with a local rebuild.

**Honest limits.** Most users will not check hashes; the value is for auditors
and for after-the-fact accountability. Also: the HTML carries a per-request CSP
nonce (`src/proxy.ts`), so the check has to compare static assets and the HTML
modulo the nonce; server-side code (`/api/*`) is not observable from the
outside at all; and a server can serve different code to different visitors, so
one auditor's match does not prove that every user got the same files.

## 8. Threat model

"Max loss" is what an attacker can take **without** an additional correct
decision by the user, and under the current program rules. Amounts are bounded
by the wallet's balance of each asset.

| Threat | What the attacker can do | Max loss | What limits it |
|---|---|---|---|
| **Compromised Niara server** (hosted MCP, `/api/short`, Upstash, relayer; not the front end code) | Read stored proposals (wallet, recipient, amount, note). Swap what a short link points to. Refuse service. Spend the relayer's own fee SOL. | **Zero** user funds without a user approval. If the user approves a swapped request, the amount of that request. Plus the relayer's own fee balance (Niara's money). | No key on the server in Mode A; the passkey is the only authority (`execute`); the relayer has no wallet authority (`relay-policy.ts`); the approval page shows the decoded request (to the extent of the gaps in 7.2). **The charge registry:** the record checks below (leaked store token) do **not** help against a compromised server: it serves the JavaScript that runs the check and the `/api/rpc` proxy the check reads the wallet's keys through, so it can skip the check or answer it with keys of its choice. It can therefore change what `/c/<reference>` and Pay show (for example another recipient). The `solana:` links and QR codes do not depend on the registry, and the payer's wallet shows the recipient. |
| **Leaked or misused store token** (Upstash), with the server and its code intact | Write records directly, without the owner's proof: change a charge's recipient, amount, mint, label or time, strip its proof, add a revocation or removal, mark it paid. Read the charge lists and agent names. | **Zero** funds through `/c`, Pay or `/api/pay`: every record keeps the exact signed message and proof of its creation, revocation and removal (`lib/charge-verify.ts`), and `/c/<reference>`, Pay, `/api/pay`, the Charges screen and `check_payment` recompute the message from the fields they show and check the proof against a key read from the wallet's on-chain account (a device key; an agent active and not expired at `createdAt`; or the owner's session key, through the passkey's signed delegation to it, with `createdAt` inside the delegation's 12 hours). A record that does not verify is refused ("Charge record could not be verified"); a revocation or removal that does not verify is ignored and the owner is warned. | **Limits:** a record written before proofs existed (v1) has none: it is never payable ("This charge must be created again"), so rewriting a record into that form only blocks the charge (denial of service), it cannot redirect a payment. The cached final state ("Paid") is not signed, but it names the paying transaction: `/c` and the Charges screen's details check that transaction with the paid rule and show "Paid (not verified)" otherwise; in the list, before the details are opened, a forged one can still hide an open charge. A record by an agent revoked since then, or by a device key removed since then, can no longer be verified and is refused (the chain keeps no revocation time); the app signs a device's open charges again before removing it, and shows an agent's as "Blocked: agent revoked" with "Create again". |
| **Compromised Niara domain or front end** | Serve a page that shows one payment and asks the passkey to sign another. The passkey signs an opaque hash, so the OS prompt does not reveal the difference. Also serve different pages to different users. | Whatever the user's passkey approvals move: with threshold 1, up to the full balance per approval. With threshold of 2 or more, one fooled device is limited to the daily single-approval allowance per asset; a larger transfer needs the user to be fooled on that many devices. | The threshold and the daily allowance (`required_approvals`, `fits_allowance`); the rpId binding only stops *other* domains, not the real one; release hashes help auditors detect it afterwards (7.3). Nothing on-chain stops a fooled user. Independent exit (7.1) does not help here, it helps when the site is *down*. |
| **Compromised user device in Mode B** | Sign `agent_transfer` with the agent key. Cannot change limits (`AddAgent` and `UpdateAgentLimits` need the threshold of passkeys). Cannot move SOL (agents spend tokens only). If the device also holds a passkey, it can use it only with the unlock and, depending on the threshold, only up to the daily allowance. | Per mint: the daily cap, per-payment maximum, allowed recipients, until the expiry or until revoked; plus the SOL the agent key holds for fees. | `AgentPolicy` limits enforced on-chain (`agent_transfer.rs`); mandatory expiry; revocation with one passkey (`RevokeAgent`); non-extractable key or OS keystore only raises the cost of copying the key, it does not stop a compromised device from asking for signatures. |
| **Malicious or prompt-injected LLM** | In Mode A: propose payments (any recipient, amount, note) and hand the user a link. In Mode B: also cause device-signed payments inside the limits with no prompt. | Mode A: zero without a user approval. Mode B: the on-chain limits per day and per payment, to the allowed recipients. | Mode A: the user must approve with a passkey on a readable page; proposals expire (`APPROVAL_TTL_SECONDS` 1 hour; short links at most 30 minutes). Mode B: the on-chain limits and an optional recipient allowlist. The tool text asking the model to confirm and to treat content as untrusted is a hint, not a control. |
| **Leaked short link** | Read the payment details (wallet address, recipient, amount, note) for up to 30 minutes. Cannot approve: that needs a passkey of that wallet, and the page refuses another wallet's request. | **Zero** funds; a privacy leak. | The link authorizes nothing (`lib/short-link.ts`); the 30-minute TTL; the 47-bit random id. `GET /a/<id>` has no rate limit today, only creation is limited. Once the owner has approved a request carrying a reference, the approval page and `/a/<id>` refuse a second approval (7.2). |

## 9. Open decisions

Items 6 and 9 are decided and kept here for the record. The others have no chosen
value, and no recommended values are given.

1. **Mode B device option:** browser/PWA with a non-extractable key, or a
   desktop/phone daemon (section 5.1), or both.
2. **Recovery rule for the independent exit:** external key as one counted signer
   (7.1, option 1), time-locked solo recovery (option 2), or both; what a
   recovery may move (everything, or a withdrawal to a destination fixed in
   advance); who may cancel; how the user is notified that a recovery started.
3. **Recovery delay:** how long.
4. **Hosted MCP authentication with OAuth:** which flow and provider, how each
   chat client is registered, how a chat identity is bound to a wallet address,
   token lifetime, and what the server stores for this (section 4).
5. **Where release hashes are published,** and who holds the key that signs a
   release manifest, if any.
6. **Decided: who signs the approval payload in Mode A.** Nobody does. The page
   labels the request "not verified" and relies on decoding the exact signed
   bytes (section 4, 7.2).
7. **WhatsApp delivery:** which channel and provider, how a user binds their
   number to a wallet, and how a PNG is sent. Meta's current terms for business
   messaging have not been checked for this document.
8. **Mode B relay and fees:** how requests reach the device (push, long poll,
   socket) and who pays the network fee for device-signed payments.
9. **Decided: approved links become single use.** Checked on-chain by the
   proposal's reference with the shared paid rule (the reference and exactly the
   requested amount to the requested account), with an Upstash marker as a cache written only after the
   server itself found the payment on-chain. Implemented in the app for requests
   that carry a reference (7.2); not a program change.
10. **Open-source license** for the repository (4c). Still open. All Niara
    repositories are public (stated by the founder; not verified from this
    repository), but no `LICENSE` file exists yet, so no license has been granted.
11. **Mode C:** whether it is ever built (demand for agents with no user device).

## 10. Out of scope

No implementation in this change. This document adds no code, configuration or
dependency, and changes no existing file.
