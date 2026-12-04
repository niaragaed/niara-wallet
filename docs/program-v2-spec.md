# niara_wallet program: phase 2 specification

**Status: specification, with one part built.** On-chain charges (§15.1, designed in §15.6) are
built in this repository's program, app and agent connector, and tested on LiteSVM and a local
validator; the devnet program has **not** been upgraded yet (see §15.6, "Status"). Nothing else in
this document is built. The program that runs today on
devnet (`62hYjowYhyhzWNTxMeoNi4fzABn6LaS3qvGeCfitXYSA`) is the one described under "Current
state", with every claim cited as `file:line` in `programs/niara_wallet/src/` (or in `app/` where
it says so). Everything under "Design" is a proposal; everything in the open decisions table is
undecided. Decisions D1 to D4 were taken by the founder and are recorded as decided; their
implementation is not started.

Related: [pre-mainnet-checklist.md](pre-mainnet-checklist.md) (phase 1 and the operations items),
[technical-reference.md](technical-reference.md) (the program as built).

## Contents

1. [Current state](#1-current-state)
2. [Governance: multisig and timelock (D1, decided)](#2-governance-multisig-and-timelock-d1-decided)
3. [Rent on mainnet (D2, decided)](#3-rent-on-mainnet-d2-decided)
4. [SPL delegation for in-ecosystem settlement (D3, decided)](#4-spl-delegation-for-in-ecosystem-settlement-d3-decided)
5. [Independent exit](#5-independent-exit)
6. [On-chain alias rules](#6-on-chain-alias-rules)
7. [Device and agent removal history](#7-device-and-agent-removal-history)
8. [KYC/KYB with the Solana Attestation Service (D5, pending)](#8-kyckyb-with-the-solana-attestation-service-d5-pending)
9. [Niara card and virtual terminal (design space)](#9-niara-card-and-virtual-terminal-design-space)
10. [Device-side simulation before signing](#10-device-side-simulation-before-signing)
11. [On-chain consumed-proposal marker (P2)](#11-on-chain-consumed-proposal-marker-p2)
12. [Audit scope (D4, decided)](#12-audit-scope-d4-decided)
13. [Migration](#13-migration)
14. [Open decisions](#14-open-decisions)
15. [Addendum, 2026-12-01: founder decisions (on-chain charges, D5, D3 scope, card, Tempo)](#15-addendum-2026-12-01-founder-decisions)

---

## 1. Current state

What the program does today, as the code shows it.

**Instructions.** Five: `init_config`, `update_config`, `create_wallet`, `execute` (owner path)
and `agent_transfer` (agent path) (`lib.rs:30-79`).

**Config and admin.**
- `init_config` may only be sent by the program's upgrade authority (`instructions/config.rs:24`).
  It sets the chain tag, fixed afterwards (`instructions/config.rs:69`, `state.rs:43-46`), and
  1 to 4 (rpIdHash, origin) pairs (`state.rs:47-49`).
- `update_config` is signed by `config.admin` (`instructions/config.rs:34`). It replaces the
  relying parties and can hand the admin role to any key in the same call
  (`instructions/config.rs:80-87`). There is no delay and no second signer.
- So one key can change which origins passkeys are accepted from, immediately. It cannot sign for
  a wallet (`state.rs:36-38`), but it can lock every user out of the web app (liveness).

**Wallet account.** `state.rs:95-114`: `id` (sha256 of the first passkey, keeps the address
stable), up to 4 passkeys (`state.rs:8`, `state.rs:98`), `nonce`, the approval threshold, and the
daily single-approval allowances. A passkey entry is only its public key and the hash of its
credential id (`state.rs:60-65`); there is no "added at" or "removed at".

**Layout versioning.** There is no version field. The layout is told apart by account size: a
wallet of `LEGACY_WALLET_SPACE` bytes (`state.rs:120`) is read field by field as threshold 1
(`state.rs:190-226`), and the first owner `execute` grows it to the current size, the payer
paying the extra rent (`instructions/execute.rs:76-81`, `instructions/execute.rs:104-126`).

**Owner path.** `execute` (`instructions/execute.rs:28-102`):
- checks `nonce == wallet.nonce` (`:38`) and `now <= expires_at` (`:40`);
- recomputes the payload hash over the domain `niara-wallet:execute:v2` (`webauthn.rs:17`,
  `webauthn.rs:88`) with the config's chain tag, program id, wallet, borsh action, nonce and
  expiry (`instructions/execute.rs:45-52`);
- verifies 1 to 4 WebAuthn assertions through exactly one secp256r1 precompile instruction and
  exactly one `execute` in the transaction (`webauthn.rs:145-233`, `webauthn.rs:230`), with
  self-contained signature offsets (`webauthn.rs:242-270`); each signer must be a passkey of the
  wallet (`webauthn.rs:166`) and distinct (`webauthn.rs:167-169`); clientDataJSON type,
  challenge, origin, rpIdHash, UP and UV flags and no cross-origin (`webauthn.rs:190-199`;
  `topOrigin` is refused, `webauthn.rs:331`);
- requires the action's approvals (`instructions/execute.rs:60-63`, rules in
  `actions.rs:108-131`): protected actions need the threshold (`actions.rs:115-120`); revoking an
  agent or a delegate and payment keys need one (`actions.rs:121-124`); a transfer needs the
  threshold only above today's single-approval allowance (`actions.rs:111-113`,
  `instructions/execute.rs:66-71`);
- consumes the nonce before running the action (`instructions/execute.rs:84`).

**Only passkeys can authorize the owner path.** There is no other owner key type and no recovery
instruction: `execute` accepts nothing but the precompile's P-256 signatures
(`webauthn.rs:145`). The last passkey can never be removed (`actions.rs:490`) and removal cannot go
below the threshold (`actions.rs:491-493`).

**Passkey removal leaves no trace.** `remove_passkey` deletes the entry (`actions.rs:495`). The app
checks charge records against the wallet's current device keys (`app/src/lib/charge-verify.ts:101`),
so a record signed by a removed device can no longer be verified.

**Agents.** `AgentPolicy` (`state.rs:261-273`) with `revoked: bool` (`state.rs:265`), no revocation
time. `agent_transfer` refuses a revoked or expired agent (`instructions/agent_transfer.rs:49-50`),
enforces the recipient allowlist when it is not empty (`:60`), the per-payment maximum (`:77`) and
the daily cap (`:84`). `revoke_agent` only sets the flag (`actions.rs:683-687`); the policy account
is never closed (the only `close_account` call is in `release_alias`, `actions.rs:757`), so its rent
stays locked.

**Rent.** Whoever pays the transaction pays the rent: the wallet at creation
(`instructions/create_wallet.rs:13-19`), an agent policy (`actions.rs:600`), an alias
(`actions.rs:719`) and a legacy wallet's growth (`instructions/execute.rs:104-126`). Only the alias
records its rent payer and refunds it on release (`actions.rs:731`, `actions.rs:755-757`). On
devnet the payer is the Niara relayer. There is no repayment.

**SPL delegation.** `WalletAction::Approve` (`actions.rs:41-46`) runs `approve_checked` for any
delegate key, with an amount and no expiry (`actions.rs:391-429`, `actions.rs:415`). It needs the
threshold (`actions.rs:115`); `Revoke` needs one approval (`actions.rs:121`). A delegate spends
with the token program directly, outside the program's allowances and agent caps.

**Aliases.** 3 to 32 characters from `[a-z0-9._-]`, lowercased (`actions.rs:692-703`,
`state.rs:16-17`). No reserved names and no suffix rule on-chain; the app warns only
(`app/src/lib/alias-warning.ts`).

**Approvals are not remembered on-chain.** The program does not record that an agent's proposal
was approved; the app decides single use from the payment reference
(`app/src/lib/approval-gate.ts:3-5`).

**Simulation.** The relayer simulates every transaction before it signs and sends it
(`app/src/lib/server/send.ts:1-2`, `:41`). The browser does not simulate before the passkey signs.

---

## 2. Governance: multisig and timelock (D1, decided)

**Decision (founder).** The whole Niara ecosystem moves to a multisig plus a timelock for the
program's upgrade authority and for the config admin, after the legal audit and before any
mainnet deploy. Order: legal audit → program audit by an external firm → multisig → mainnet.

**Design.**
- The upgrade authority of the mainnet program and `config.admin` are both held by the same
  multisig, behind a timelock. No single key, on disk or otherwise, can upgrade or reconfigure.
- The timelock is enforced on-chain, not by policy: a change is first *queued* (a public account
  holding the exact change and its `effective_at`), and can only be *executed* after the delay.
  The multisig can cancel a queued change; it cannot shorten the delay.
- **What the timelock covers:**
  - program upgrades (the new binary's hash is published when queued);
  - every config change: relying parties (origins and rpIds), the admin role itself, the alias
    rule list if it lives in the config (§6), the delegate-program allowlist (§4), the attestation
    issuers and schemas (§8), the rent-advance parameters (§3);
  - any change of the timelock's own delay or of the multisig's members and threshold.
- **What it does not cover:** nothing in a user's own wallet. Owner actions stay instant, signed
  by the owner's keys.
- **How users exit before a change takes effect:**
  - every queued change is readable on-chain with its `effective_at`, and the app shows a banner
    with what changes and when;
  - the delay must be longer than the time a user needs to move funds out: at least the
    independent-exit path (§5) must work through it;
  - because a config change can remove the origin the user's passkeys are bound to, the exit
    must not depend on the Niara web app or its domain: the external owner key (§5) signs a plain
    Solana transaction with any wallet software;
  - an upgrade that would change a user's authority (new owner rules) is listed as such when
    queued.
- The upgrade authority and the multisig program used are the founder's choice; the program
  itself only needs to keep reading `config.admin` as a single pubkey (the multisig's vault or
  the timelock's authority), so this needs no change to how `update_config` checks its signer
  (`instructions/config.rs:34`).

**Open decisions:** timelock length (G1), multisig members and threshold (G2), the multisig and
timelock programs used (G3), whether the program becomes immutable later (G4).

---

## 3. Rent on mainnet (D2, decided)

**Decision (founder).** On mainnet the user pays rent. The relayer may advance it, behind
anti-bot protection, and is repaid.

**Design.**
- **Advance.** `create_wallet` stays callable by any payer. When the relayer is the payer, the
  wallet records the advance: `rent_creditor: Pubkey` and `rent_debt: u64` (lamports), set only
  when the payer asks for it in the instruction. A user who pays their own creation has no debt.
- **What counts as debt:** the wallet's creation rent; optionally the rent of the first token
  account, an agent policy and an alias the relayer paid (open decision R3). Aliases already
  refund their payer on release (`actions.rs:755-757`) and should keep doing so.
- **Repayment.** On the wallet's first outgoing action that leaves enough SOL, inside the same
  `execute`: the program moves `min(rent_debt, spendable SOL above the rent-exempt minimum)` from
  the wallet to `rent_creditor` and lowers the debt. "Outgoing action" = `TransferSol`,
  `TransferToken`, `AddAgent`, `RegisterAlias` (candidates; open decision R1). The amount is
  shown on the confirmation screen and is part of what the passkey signs (it is in the action or
  derived from on-chain state the app shows).
- **Failure cases (and what happens):**
  - the wallet holds no spendable SOL (only tokens): no repayment; the debt stays. Options: block
    outgoing SOL until repaid, repay in a stablecoin at a fixed table set at creation, or accept
    the loss (open decision R2);
  - the wallet never makes an outgoing action: the relayer bears the cost; the anti-bot layer
    caps how many such wallets one actor can create;
  - the user leaves through independent exit (§5): the exit must never be blocked by debt
    (recommendation); the debt is repaid if SOL is available, otherwise it is written off;
  - the creditor key changes (relayer rotation): the stored `rent_creditor` keeps receiving;
    rotation needs a creditor-update path governed by the timelock (§2), or creditor = a fixed
    program-owned treasury PDA (recommended: no key rotation problem);
  - partial repayment: `rent_debt` decreases; repayment continues on later actions;
  - a malicious payer marks a debt on a wallet it did not fund: prevented if the debt equals the
    rent actually paid by that payer in the same instruction.
- **Anti-bot protection** (app and relayer, not the program): device attestation or a challenge
  before the relayer advances rent, per-IP and per-device caps (today's caps are per IP and per
  wallet, `app/README.md`), and KYC under gate option A (§8) if chosen.

**Open decisions:** which actions trigger repayment (R1), wallets without SOL (R2), which rents
count as debt (R3), creditor = treasury PDA or relayer key (R4).

---

## 4. SPL delegation for in-ecosystem settlement (D3, decided)

**Decision (founder).** SPL delegation stays only for settlement inside the Niara ecosystem: a
closed allowlist of delegate programs, an amount and an expiry per delegation, a clear UI warning,
one-signature revocation.

**Why it needs rules.** A delegate spends through the token program directly, so the wallet's
allowances and agent caps do not apply to it (`actions.rs:391-429`). Today any key can be the
delegate and there is no expiry (§1).

**Design.**
- **Allowlist.** `Approve` is accepted only if the delegate is an address controlled by an
  allowlisted program: either a PDA of that program with documented seeds, or an account owned
  by it. The allowlist is changed only through the timelock (§2). Compiled list vs config list:
  same trade-off as aliases (§6); a config list behind the timelock is the recommendation.
- **Amount and expiry.** `Approve` gains `expires_at`. The program writes a `Delegation` record
  (wallet, token account, mint, delegate, amount, expires_at) as a PDA. SPL tokens have no expiry,
  so expiry is enforced by a permissionless `expire_delegation` instruction: after `expires_at`,
  anyone can call it, and the wallet PDA signs the token program's `revoke`. The record's rent is
  refunded to whoever paid it.
- **One-signature revocation** stays as today (`actions.rs:121`).
- **Threshold.** Granting a delegation stays protected (threshold) (`actions.rs:115`).
- **UI warning** (app): what the delegate program can take, how much, until when, and that this
  spending is outside the daily allowance; shown before the passkey signs.
- Delegations to keys outside the allowlist are refused after migration; existing devnet
  delegations are revoked or left to expire (§13).

**Open decisions:** initial allowlist (DL1), maximum expiry (DL2), whether the amount also counts
against the daily allowance (DL3). The allowlist's scope was decided on 2026-12-01 (§15.3).

---

## 5. Independent exit

**Goal.** A user can always take their funds out without Niara: without its web app, its domain,
its relayer and its config admin. Today the only owner keys are passkeys bound to the config's
origins (§1), so a domain loss or a config change locks users out.

**Design.**
- **External owner key.** A new owner type: a Solana ed25519 public key held by the user in any
  wallet software or hardware device. It authorizes `execute` as an ordinary transaction signer
  (no WebAuthn, no origin), so it works if the web app and the domain are gone. It counts as one
  approval toward the threshold, like a passkey (open decision X3).
- **Time-locked solo recovery.** Any single owner key (a passkey or the external key) may *start*
  a recovery that replaces the wallet's owner set (for example: keep only the external key, or
  add a new passkey). It takes effect only after a delay, and **any passkey of the wallet can
  cancel it** during the delay. A started recovery is public on-chain; the app and the connector
  show it.
- **Interaction with threshold ≥ 2.** Recovery is the one action a single owner may finish alone,
  which is what makes it an exit. The protection is the delay plus cancellation by any other
  device: a thief with one device can start a recovery, and the owner cancels it from another
  device. With threshold 1 there is nothing to bypass, but the same delay applies, so a stolen
  device cannot silently take the wallet over.
- **Rules (candidates, all open):** one pending recovery at a time; starting one does not freeze
  normal actions (or it does, open X4); a cancel by the initiator is allowed; finishing bumps the
  nonce so old signed requests die; repeated start/cancel cycles have a cool-down.

**Open decisions:** recovery delay (X1), whether the external key is mandatory before mainnet
(X2), how it counts toward the threshold (X3), whether a pending recovery freezes other actions
(X4), whether the config admin can ever cancel a recovery (recommendation: never) (X5).

---

## 6. On-chain alias rules

**Today.** Charset and length only (`actions.rs:692-703`); the app warns about domain-like
suffixes and reserved names but cannot refuse them (`app/src/lib/alias-warning.ts`).

**Design.** `register_alias` refuses:
- a handle that ends like a domain or a name-service name (`.sol`, `.eth`, `.com`, `.bnb`, `.br`,
  `.com.br` and similar): a Niara payment key is not a domain;
- a reserved handle: banks and payment brands, Niara's names, staff words (`admin`, `support`,
  `suporte`), and these names with digits or separators added.

The rules apply at registration only. An existing alias is never taken away by a rule change
(recommendation, open A3).

**Where the list lives.**

| | Compiled into the program | List in the config |
|---|---|---|
| Who can change it | Only a program upgrade (behind the timelock, §2) | The config admin (the multisig, behind the timelock) |
| Speed | Slow: a full upgrade and audit cycle | A queued config change |
| Power it gives Niara | To refuse new handles, at upgrade time, visibly in the code | To refuse any new handle it lists, which is a censorship lever over new registrations; never to seize or redirect an existing alias |
| Size | Fixed in the binary | Bounded by the config account size |
| Auditability | In the audited source | On-chain data, public, every change queued |

**Recommendation:** suffix rules compiled in (they change rarely and are not a business list);
reserved names in the config, behind the timelock, so brands can be added without an upgrade.

**Open decisions:** where each list lives (A1), the initial reserved list (A2), whether a rule
change can ever affect existing aliases (A3), a reclaim process for trademark holders (A4, legal).

---

## 7. Device and agent removal history

**Problem.** Records signed by a device (charges, agent names) are checked against the wallet's
current keys (`app/src/lib/charge-verify.ts:101`). After `remove_passkey` deletes the entry
(`actions.rs:495`) they cannot be verified; the app works around it by signing the open charges
again before removal (phase 1), but a device removed any other way strands them. Agents have the
same gap: `revoked` is a boolean with no time (`state.rs:265`).

**Design.**
- Each passkey entry gains `added_at` (unix time, from the chain clock when `AddPasskey` runs).
- Removal moves the entry to a bounded history: `removed: [{ pubkey, added_at, removed_at }]`,
  `removed_at` from the chain clock. A ring buffer on the wallet (fixed size) or one PDA per
  removed key (rent, closable later) (open H1).
- `AgentPolicy` gains `revoked_at`.
- Reader rule: a record signed by key K at time t verifies if K is current and `added_at ≤ t`,
  or K is in the history and `added_at ≤ t < removed_at`.
- **Limit (stated plainly).** `t` is the signer's own claim. A removed device still holds its
  private key, so whoever has it can sign a new record with an old `t`. The history makes honest
  old records verifiable; it does not stop a back-dated forgery by a removed (for example stolen)
  device. Closing that needs a time anchor: the registry server's write time (trusted server), or
  an on-chain commitment of record hashes per wallet (cost per record) (open H2).

**Open decisions:** history storage (H1), time anchoring (H2), history size and retention (H3).

---

## 8. KYC/KYB with the Solana Attestation Service (D5, decided in §15.2)

**Principle.** No personal data on-chain and none in browser storage. The KYC/KYB provider holds
the data; the chain holds at most an attestation: issuer, schema, subject (the wallet or an owner
key), status and expiry. The attestation format and the issuer model follow the Solana Attestation
Service; the exact schema fields and program interface must be confirmed against its
documentation before implementation (not verified here).

**Gate options.**

| Option | Where the gate is | Program change | Effect |
|---|---|---|---|
| **A** | The app and the relayer create (or fund the rent of) a wallet only after KYC | None | The program stays open: anyone can still create a wallet and pay their own rent |
| **B** | `create_wallet` requires a valid attestation for the passkey or wallet | Yes, in `create_wallet` | Every wallet on this program is KYC'd; self-custody without KYC is gone on this program |
| **C** | Regulated features (card, Exchange, ramps) check an attestation on-chain before acting | Yes, in those features' instructions | The basic wallet stays open; only regulated flows are gated |

**Recommendation to document: A plus C.** Decided by the founder on 2026-12-01 as A plus C (§15.2).

**Design notes.** Attestations expire and can be revoked by the issuer; C must check both on every
gated action. The issuer list is config data behind the timelock (§2). The app shows the KYC status
without storing documents.

**Open decisions:** D5 (A, B, C, or a combination); the provider (K1); the subject of the
attestation: wallet PDA or owner key (K2); KYB for merchants (K3).

---

## 9. Niara card and virtual terminal (design space)

*Escrow model and credit stance decided on 2026-12-01: §15.4. Everything else here stays open.*

**Every choice here is open.** Nothing is designed in detail, and nothing here states a legal
conclusion.

**Elements.**
- **Virtual terminal:** the wallet's charges area acts as the merchant terminal (a charge with an
  amount and a QR), building on the signed charge registry the app has today.
- **QR approval:** the payer scans and approves with a passkey (or an agent within its limits),
  as Pay works today.
- **Debit settlement:** the payment is an owner transfer at the moment of approval.
- **Credit:** funds or collateral are held in a **program-owned escrow account** (a PDA of a
  Niara program) released by on-chain rules, **not** by SPL delegation from the user's wallet
  (a delegate would bypass the wallet's limits, §4).

**Questions that need the legal audit first** (listed, not answered):
- running an own card brand and the payment-arrangement rules that apply to it;
- whether and under which licence credit can be offered, and how escrowed funds are classified;
- the rules for crypto-asset service providers and whether Niara's role in each flow falls under
  them;
- settlement in stablecoins versus local currency, including instant payment rails;
- consumer protection (chargebacks, disputes, refunds) and which party bears them;
- data protection for merchant and payer data held off-chain.

**Open decisions:** C1 to C5 in the table (scope, brand, credit, escrow model, settlement asset).

---

## 10. Device-side simulation before signing

**Today.** The relayer simulates the exact transaction before sending, and that stays mandatory
(`app/src/lib/server/send.ts:1-2`, `:41`). The browser shows the decoded action (phase 1) but not
its balance effects.

**Addition (UX).** Before the passkey signs, the device shows the expected balance changes: what
leaves the wallet, what arrives where, fees and rent.

**Constraint.** The real transaction cannot be simulated before the passkey signs: the secp256r1
precompile verifies the signature during execution, and the signature does not exist yet.
Options (open S1):
- simulate the action's effect alone (for example the same token transfer signed by a throwaway
  key in a simulated transaction) and show the deltas;
- a program instruction that runs the action and then always fails on purpose, returning the
  balance deltas in its logs (it can never commit, so it needs no authorization);
- sign first, simulate the signed transaction on the device, and ask for a second confirmation
  before sending (the signature already authorizes, so this only helps if the app never sends
  without the second confirmation).

Server-side simulation by the relayer stays mandatory in every option.

---

## 11. On-chain consumed-proposal marker (P2)

**Today.** Single use of an agent's proposal is decided by the app from the payment reference
(`app/src/lib/approval-gate.ts:3-5`); the program does not know a proposal was approved.

**Design.** `execute` optionally carries a proposal id (the hash of the agent's signed proposal).
When present, the program creates a marker PDA `["consumed", wallet, proposal_hash]` and fails if
it exists, so the same proposal cannot be approved twice on-chain whatever the app does.

**Open decisions:** who pays the marker's rent and whether it can be closed after the proposal's
expiry (P2a); whether the payment reference itself becomes the marker (P2b).

---

## 12. Audit scope (D4, decided)

**Decision (founder).** An external program audit happens after the legal audit and before the
multisig and mainnet (§2).

The auditors must focus on:
- **WebAuthn and precompile parsing:** the single-precompile and single-`execute` scan
  (`webauthn.rs:208-233`), the offsets parser and self-contained offsets (`webauthn.rs:242-270`),
  the clientDataJSON parser and its compact form (`webauthn.rs:299-352`, `webauthn.rs:61-84`),
  origin/rpId pairing, UP/UV flags, distinct signers, CPI and top-level assumptions.
- **Nonce and expiry:** consumption before the action (`instructions/execute.rs:84`), replay across
  wallets and clusters (chain tag), expiry boundaries.
- **Approvals and allowances:** `required_approvals` (`actions.rs:108-131`), the day roll and
  counters (`state.rs:142-185`), policy changes keeping today's spending.
- **Delegation:** today's `Approve` (`actions.rs:391-429`) and the D3 design (allowlist, expiry
  crank, revocation).
- **Aliases:** normalization, the new on-chain rules, rent refund on release.
- **Agents:** limits, the recipient allowlist, revocation and expiry (`instructions/agent_transfer.rs`).
- **Account layout migration:** legacy reads and growth (`state.rs:190-226`,
  `instructions/execute.rs:104-126`) and the versioning in §13.
- **New features:** governance and timelock integration, rent advance and repayment, independent
  exit and recovery, removal history, attestation checks, escrow, the consumed-proposal marker.
- **Fuzzing:** the precompile and clientDataJSON parsers and the borsh action decoder.

---

## 13. Migration

**Devnet wallets today.** Devnet wallets use the current layout or the legacy one (§1). They hold
test assets only.

**Upgrade path.**
- Add an explicit `version: u8` to every account the program writes (Wallet, AgentPolicy, Alias,
  Config, new accounts), instead of telling layouts apart by size (`state.rs:120`).
- Keep the current pattern for existing accounts: read every known version, grow and rewrite on
  the first owner `execute` (`instructions/execute.rs:76-81`), the payer adding the rent (who pays
  on mainnet follows §3).
- Change the signed domain (`webauthn.rs:17`, today `niara-wallet:execute:v2`) when the action
  set or the payload changes, so a signature for one version can never run in another.
- Config v2 (timelock fields, alias list, delegate allowlist, attestation issuers) is a new
  account or a resize of the config, done once by the admin under the timelock.
- Existing delegations to keys outside the D3 allowlist: revoke them during the upgrade window, or
  let the app ask each owner to revoke (one signature).
- Agents revoked before `revoked_at` existed get no time (records signed by them stay unverifiable).

**Mainnet.** Recommendation: a fresh deploy under the multisig and timelock (§2) with an empty
state; devnet wallets do not migrate (open M1). The program id question (same keypair or a new
one) is open (M2).

---

## 14. Open decisions

| # | Decision | Section | Status | Owner |
|---|---|---|---|---|
| D1 | Multisig plus timelock for upgrade authority and config admin; order: legal audit → external program audit → multisig → mainnet | §2 | **decided** | founder |
| D2 | User pays rent on mainnet; relayer may advance it behind anti-bot protection and is repaid | §3 | **decided** | founder |
| D3 | SPL delegation only to an allowlist of in-ecosystem programs, with amount, expiry, UI warning, one-signature revocation; scope: the settlement programs of Exchange, Register and SME (§15.3) | §4, §15.3 | **decided** | founder |
| D4 | External program audit after the legal audit | §12 | **decided** | founder |
| D5 | KYC/KYB gate: **A plus C** (KYC/KYB before the app hands out a wallet; Register, Exchange and SME programs check an SAS attestation on-chain) | §8, §15.2 | **decided** | founder |
| G1 | Timelock delay | §2 | open | founder |
| G2 | Multisig members and threshold | §2 | open | founder |
| G3 | Multisig and timelock programs used | §2 | open | founder |
| G4 | Make the program immutable later | §2 | open | founder |
| R1 | Which actions trigger rent repayment | §3 | open | founder + code |
| R2 | Wallets with no spendable SOL: block, repay in a stablecoin, or write off | §3 | open | founder |
| R3 | Which rents count as debt (wallet, token account, agent, alias) | §3 | open | founder |
| R4 | Creditor: treasury PDA or relayer key | §3 | open | founder + code |
| DL1 | Initial delegate-program allowlist | §4 | open | founder |
| DL2 | Maximum delegation expiry | §4 | open | founder |
| DL3 | Whether delegated amounts count against the daily allowance | §4 | open | founder + code |
| X1 | Recovery delay | §5 | open | founder |
| X2 | External owner key mandatory before mainnet | §5 | open | founder |
| X3 | How the external key counts toward the threshold | §5 | open | founder + code |
| X4 | Whether a pending recovery freezes other actions | §5 | open | code |
| X5 | Whether the config admin can ever cancel a recovery (recommendation: never) | §5 | open | founder |
| A1 | Where the alias suffix rules and reserved list live (compiled vs config) | §6 | open | founder |
| A2 | Initial reserved list | §6 | open | founder |
| A3 | Whether a rule change can affect existing aliases (recommendation: never) | §6 | open | founder |
| A4 | Reclaim process for trademark holders | §6 | open | founder (legal) |
| H1 | Removal history storage: ring buffer on the wallet or one PDA per removed key | §7 | open | code |
| H2 | Time anchoring of signed records against back-dating by a removed device | §7 | open | founder + code |
| H3 | History size and retention | §7 | open | code |
| K1 | KYC/KYB provider | §8 | open | founder |
| K2 | Attestation subject: wallet PDA or owner key | §8 | open | code |
| K3 | KYB for merchants | §8 | open | founder |
| C1 | Card and terminal scope for the first release | §9 | open | founder (after legal audit) |
| C2 | Own card brand or an existing network | §9 | open | founder (after legal audit) |
| C3 | Credit: modelled only as an escrow hold and release; no real credit extension until the legal audit | §15.4 | **decided** (until the legal audit) | founder |
| C4 | Escrow model: native program-owned escrow, debit first | §15.4 | **decided** | founder |
| C5 | Settlement asset (stablecoin, local currency via instant payment rails) | §9 | open | founder (after legal audit) |
| S1 | Device-side simulation approach | §10 | open | code |
| P2a | Consumed-proposal marker rent and closing | §11 | open | code |
| P2b | Payment reference as the marker | §11 | open | code |
| M1 | Devnet wallets migrate to mainnet or start fresh (recommendation: fresh) | §13 | open | founder |
| M2 | Mainnet program id: same or new | §13 | open | founder |
| OC1 | On-chain charges: who creates and pays the rent of an agent's charge: whoever signs as payer (normally the agent), refunded on pay or revoke | §15.1, §15.6 | **decided** | founder + code |
| OC2 | On-chain charges: charge PDA seeds `["charge", wallet, reference]` | §15.1, §15.6 | **decided** | code |
| OC3 | On-chain charges: records in the Upstash registry today are shown as "Old charge: create it again" and are not payable | §15.1, §15.6 | **decided** | founder + code |
| CD1 | Card: what an escrow hold and release looks like per merchant authorization (amount, expiry, partial capture) | §15.4 | open | code (after legal audit) |
| T1 | Whether to build a Tempo version, and when | §15.5 | open | founder |
| T2 | Every Tempo protocol detail in §15.5 | §15.5 | to confirm against docs.tempo.xyz before building | code |

---

## 15. Addendum, 2026-12-01: founder decisions

Decided by the founder on 2026-12-01. These are decisions and designs; only on-chain charges
(§15.1, §15.6) are built, in this repository and not yet on devnet.

### 15.1 On-chain charges (decided)

**Today** the charge registry lives in Upstash with signed records (`app/src/lib/charges.ts`), and
a payment counts by the shared paid rule over the reference (`app/src/lib/payment-proof.ts`). The
program knows nothing about charges: there is no charge account and no charge instruction
(`lib.rs:30-79` lists every instruction).

**Decision.** A charge becomes a **program-owned charge account**:

- **Fields:** amount, mint (or SOL), recipient (the charging wallet), reference, a hash of the
  label and message, state (open, and the states it passes through before closing), the creator
  (who paid the rent), a layout version (§13) and the bump.
- **`pay_charge`:** checks that the charge is open, transfers exactly the amount of the mint from
  the payer to the recipient, and **closes the charge account in the same instruction**, the rent
  going back to the creator. A second payment fails because the account no longer exists. A Niara
  wallet paying uses an owner action that runs the same checks (passkey path); any other payer
  signs `pay_charge` directly.
- **Revoke** closes the charge account (rent back to the creator), so a revoked charge cannot be
  paid at all, by any path.
- **Payment paths:** only the Solana Pay **transaction request** (`/api/pay`) and the Niara app
  build a payment for a registered charge, and both build `pay_charge`. **No transfer link** is
  offered for registered charges.
- **A plain transfer to the address is a deposit, never a charge payment**, even if it lists the
  reference or carries the right amount.
- **Upstash keeps only the index** (which charges a wallet has) **and the signed label** (the
  owner's or agent's signature over label and message, whose hash is in the account). Amount,
  mint, recipient and state come from the chain.

**What this closes.** The duplicate-payment window of the current `/api/pay` guard, payment of a
revoked charge through a transfer link, and the cached "Paid" state: the account's absence after
`pay_charge` is the proof, read from the chain.

**Decided in §15.6:** OC1 (agent charges' rent), OC2 (PDA seeds), OC3 (existing Upstash charges).

### 15.2 D5 decided: A plus C

- **A:** the app and the relayer hand out (create, or advance the rent of) a wallet only after
  KYC (people) or KYB (companies). The program itself stays open (`create_wallet` keeps accepting
  any payer, `instructions/create_wallet.rs:13-19`).
- **C:** the regulated programs, **Register, Exchange and SME**, check a Solana Attestation
  Service attestation on-chain before acting.
- Unchanged principle (§8): no personal data on-chain and none in browser storage; the KYC/KYB
  provider holds it. The SAS schema and program interface are still to be confirmed against its
  documentation (§8).

### 15.3 D3 scope decided

SPL delegation (§4) is allowed **only to the allowlisted settlement programs of Exchange,
Register and SME**. The rest of §4 stands: an amount and an expiry per delegation, the UI warning,
one-signature revocation, and allowlist changes only through the timelock (§2).

### 15.4 Card: native escrow, debit first (decided)

- The card settles through a **native program-owned escrow** (a PDA of a Niara program), never
  through SPL delegation from the user's wallet.
- **Debit first:** the first release is debit (funds moved at authorization or captured from an
  escrow hold the owner approved).
- **Credit** is modelled only as an **escrow hold and release**; there is **no real credit
  extension until the legal audit** (§9 lists the legal questions).
- Brand, network, settlement asset and scope (C1, C2, C5) stay open until the legal audit.

### 15.5 Tempo version

> **Every Tempo protocol detail in this section is to confirm against docs.tempo.xyz before
> building.** It is written from what the founder brought to the discussion and has not been
> checked against Tempo's documentation here.

**What Tempo is understood to offer natively (to confirm against docs.tempo.xyz before building):**

- accounts controlled by **WebAuthn / P-256 keys** natively, so passkeys sign transactions without
  a precompile-and-program construction like `webauthn.rs` (to confirm);
- **access keys** with **token spending limits and an expiry**, which could carry an agent key's
  limits (per-token caps, expiry) natively (to confirm);
- **fee sponsorship**, where a sponsor pays the fee, which is understood to need a **secp256k1
  fee payer** (so the relayer would hold a secp256k1 key, not a Solana ed25519 key) (to confirm).

**What still needs our own contracts on Tempo** (as understood; to confirm which of these Tempo
covers natively):

- **multi-device threshold**: N distinct devices for protected actions (`actions.rs:108-131`
  today);
- **daily single-device allowance** per asset (`state.rs:142-185` today);
- **charges** as accounts with pay-and-close (§15.1);
- **escrow** for the card (§15.4);
- plus the parts with no counterpart listed above: aliases and their rules (§6), removal history
  (§7), the consumed-proposal marker (§11), rent repayment (§3, if Tempo has rent at all, to
  confirm).

**Open:** T1 (whether and when to build it), T2 (every protocol detail above).


### 15.6 On-chain charges: design note (exact accounts, seeds, instructions, errors, events)

**Status (2026-12-03): built in the repository, not deployed.** The program
(`programs/niara_wallet/src/charge.rs`, `instructions/charges.rs`, the four new actions in
`actions.rs`), the client, the app, the agent connector and their tests implement this note. The
devnet program has not been upgraded: the binary grew from 438,448 to 549,992 bytes, so its program
data account must be extended before an upgrade, and the upgrade follows D1 (§2). §1 still
describes the devnet program as deployed. Charges in the app replace the Upstash-signed records of
§15.1 "Today".

This is the design the program implements for §15.1. It resolves OC1, OC2 and OC3 (table in §14).
It adds **new accounts only**: the `Wallet` layout (`state.rs`) does not change. New `WalletAction`
variants are appended after `SetPolicy` (borsh index 12 onwards), so every existing signed payload
keeps its bytes. Errors are appended after `InvalidAllowances`.

#### Session key type: P-256 through the secp256r1 precompile

The 12-hour charges session key is the browser's existing **WebCrypto ECDSA P-256 key, generated
non-extractable** (`app/src/lib/charge-session-key.ts`). The program verifies it through the
**secp256r1 precompile**, with the precompile parsing it already has (`webauthn.rs`,
`parse_precompile`). Ed25519 as a transaction signer was the alternative; P-256 was chosen because:

- the private key stays non-extractable on every browser that runs passkeys; WebCrypto Ed25519 is
  newer and not available everywhere, and the fallback (a JavaScript ed25519 key) would be
  readable by any script on the page;
- the same session key already signs the owner's contacts and agent names inside the session, so
  one tap still gives one key for everything;
- the verification code already exists and is audited with the owner path; the session path adds
  one fixed message format and a counter.

The price of P-256 is replay protection the runtime does not give for free: each session account
carries a `nonce`, part of every signed message and consumed by every create or revoke.

**Scope.** A session key can call `create_charge` and `revoke_charge` for its wallet, until
`expires_at` and while the device that opened it is still on the wallet. No instruction that moves
the wallet's funds (`execute`, `agent_transfer`, `agent_pay_charge`) accepts a session key, and a
session account has no authority over any token account. This is a scoped, expiring key; nothing
more is needed.

#### Accounts

**Charge** (PDA, seeds `["charge", wallet, reference]`). Account existence means **Open**; paying
or revoking closes it, the rent going back to `rent_payer`.

| Field | Type | Meaning |
|---|---|---|
| `version` | u8 | layout version, 1 (§13) |
| `wallet` | Pubkey | the recipient Niara wallet |
| `mint` | Pubkey | SPL Token or Token-2022 mint (no SOL charges: payment is `transfer_checked`) |
| `amount` | u64 | exact amount in base units, > 0 |
| `reference` | Pubkey | Solana Pay reference |
| `label_hash` | [u8; 32] | hash of the label and message (app convention, opaque to the program) |
| `created_at` | i64 | chain clock at creation |
| `creator_kind` | u8 | 0 owner, 1 agent, 2 session |
| `creator` | Pubkey | owner: the wallet; agent: the agent key; session: the session account |
| `rent_payer` | Pubkey | who paid the rent and gets it back |
| `bump` | u8 | |

**ChargeSession** (PDA, seeds `["charge_session", wallet, sha256(session_key)]`).

| Field | Type | Meaning |
|---|---|---|
| `wallet` | Pubkey | |
| `session_key` | [u8; 33] | compressed P-256 key |
| `passkey` | [u8; 33] | the device key that opened the session (the first signer of the `execute`) |
| `expires_at` | i64 | at most 12 hours after opening |
| `nonce` | u64 | next nonce the session key must sign |
| `rent_payer` | Pubkey | |
| `bump` | u8 | |

The `label_hash` the app uses: `sha256("niara-wallet:charge-label:v1" | u32 LE len | label |
u32 LE len | message)`.

#### Session-signed message

The session key signs 32 bytes, `sha256("niara-wallet:charge-session:v1" | u32 LE len(chain tag)
| chain tag | program id | wallet | session key (33) | u64 LE nonce | u8 op | body)`, with op 1 =
create (body: reference | mint | u64 LE amount | label_hash) and op 2 = revoke (body: reference).
The transaction carries **exactly one** secp256r1 instruction with **one** self-contained
signature whose key is the session key and whose message is those 32 bytes. The instruction must
be top level.

#### Owner actions (through `execute`, passkey)

| Index | Variant | Accounts (remaining) | Approvals |
|---|---|---|---|
| 12 | `CreateCharge { reference, mint, amount, label_hash }` | charge (w), mint, reference | 1 |
| 13 | `RevokeCharge { reference }` | charge (w), rent payer (w), reference | 1 |
| 14 | `PayCharge { recipient, reference, mint, amount }` | charge (w), rent payer (w), source (w), mint, destination (w), token program, reference | as a token transfer: 1 within today's allowance, the threshold above it; counts against the allowance |
| 15 | `OpenChargeSession { session_key, expires_at }` | charge session (w) | 1 |

The relayer (execute's payer) pays the rent of an owner charge and of a session account.
`verify_owner_assertions` now also returns the signing device keys (it returned only their count),
so `OpenChargeSession` records the opening device.

#### Instructions

- **`create_charge(amount, label_hash)`**: accounts `payer` (signer, w), `signer` (signer),
  `config`, `wallet`, `authority` (w), `charge` (w), `mint`, `reference`, instructions sysvar,
  system program, event authority, program. `authority` is either
  - an **AgentPolicy** of `wallet` whose `agent` is `signer`, not revoked and not expired; or
  - a **ChargeSession** of `wallet`, not expired, whose opening device is still on the wallet,
    with the session-signed message above (op 1) in the transaction; `signer` must be `payer`.
  The charge must not exist; `amount > 0`; `mint` is a mint of SPL Token or Token-2022; `reference`
  is read-only. `payer` pays the rent and becomes `rent_payer` (an agent normally pays its own:
  OC1). Emits **ChargeCreated**.
- **`revoke_charge()`**: accounts `signer` (signer), `config`, `wallet`, `authority` (w), `charge`
  (w), `rent_payer` (w), `reference`, instructions sysvar, event authority, program. Allowed for
  the **agent that created the charge** (still active) or a **valid session key** of the wallet
  (op 2); the owner revokes through `RevokeCharge`. Closes the charge. Emits **ChargeRevoked**.
- **`pay_charge(amount)`**: accounts `payer` (signer), `charge` (w), `rent_payer` (w), `mint`,
  `source` (w, authority `payer`), `destination` (w, owner = `charge.wallet`), `reference`, token
  program, event authority, program. Any payer that signs (Phantom and other wallets). Checks the
  charge exists and that `amount`, `mint` and the destination's owner match exactly, then
  `transfer_checked` (decimals from the mint) and closes the charge, in one instruction. Emits
  **ChargePaid**.
- **`agent_pay_charge(amount)`**: a Niara wallet's agent pays a charge: accounts `agent`
  (signer), `wallet` (payer wallet), `policy` (w), `charge` (w), `rent_payer` (w), `mint`, `source`
  (w), `destination` (w), `reference`, token program, event authority, program. The agent's limits
  apply exactly as in `agent_transfer` (recipient allowlist with `charge.wallet` as recipient,
  per-payment maximum, daily cap). Emits **ChargePaid**.
- **`close_charge_session()`**: accounts `session` (w), `wallet`, `rent_payer` (w). Anyone, once
  the session has expired or its opening device is no longer on the wallet. Rent hygiene only.

The `reference` is a read-only account of every create, pay and revoke, so
`getSignaturesForAddress(reference)` finds them.

#### Events

Top-level instructions emit through `emit_cpi!` (inner instructions; a payer cannot hide them by
filling the logs). Inside `execute` they are logged with `emit!`, like `OwnerTransfer`. Readers
accept both.

- **ChargeCreated** { charge, wallet, reference, mint, amount, label_hash, creator_kind, creator, created_at }
- **ChargePaid** { charge, wallet, reference, mint, amount, label_hash, payer, source, destination, path (0 direct, 1 owner execute, 2 agent), created_at, paid_at }
- **ChargeRevoked** { charge, wallet, reference, mint, amount, label_hash, by_kind (0 owner, 1 agent, 2 session), by, revoked_at }
- **ChargeSessionOpened** { wallet, session, session_key, passkey, expires_at }

#### Errors (appended)

`ChargeNotOpen`, `ChargeMismatch`, `NotChargeCreator`, `InvalidChargeAuthority`,
`InvalidSessionKey`, `InvalidSessionExpiry`, `SessionExpired`, `SessionDeviceRemoved`,
`SessionSignatureMismatch`, `SessionStillValid`. Existing codes are reused where they fit
(`ZeroAmount`, `AccountInUse`, `InvalidReference`, `MintMismatch`, `RecipientMismatch`,
`WrongRentPayer`, `AgentRevoked`, `AgentExpired`, `CpiNotAllowed`, `PrecompileCount`,
`PrecompileSignatureCount`, `PrecompileExternalData`).

#### What the app keeps, and the old records (OC3)

Status comes from the chain: the charge account exists = Open; closed = the newest ChargePaid or
ChargeRevoked found through the reference. Upstash keeps only the list index (which references a
wallet has) and the label and message, which a reader checks against `label_hash` (on the account
while open, in the event once closed). Records written before this change (Upstash only) are shown
as "Old charge: create it again" and are not payable anywhere.

A reference is single use by convention: the program keeps no tombstone (it would cost rent), so
the wallet's own keys could create a new charge with the reference of a closed one. The app and the
agent connector always generate a fresh reference.

**Decided here:** OC1 (whoever signs as payer pays the rent of an agent's charge, normally the agent
itself, and gets it back on pay or revoke); OC2 (seeds `["charge", wallet, reference]`); OC3 (old
records are shown as old and are not payable).
