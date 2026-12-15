# niara_wallet program: phase 2 specification

**Status: specification, with parts built.** On-chain charges (§15.1, designed in §15.6) are
built and on devnet since 2026-12-04 (see §15.6, "Status"). Phase 2b is built in this repository's
program, app and agent connector, tested on LiteSVM and a local validator, and **on devnet since
2026-12-04** ([devnet-deploy.md](devnet-deploy.md)): scoped token delegation (§4, D3), the device history (§7) and the on-chain alias rules
(§6). Nothing else in this document is built. The program that runs today on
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
  It sets the chain tag, fixed afterwards, and 1 to `MAX_RELYING_PARTIES` = 8 (rpIdHash, origin)
  pairs (`state.rs:15`, `state.rs:49-55`), unique on the PAIR: one origin may serve several rpIds
  and one rpId several origins, the same pair never twice (`instructions/config.rs:51`). Until W5
  (§15.8) the limit was 4 pairs with unique origins.
- `update_config` is signed by `config.admin` (`instructions/config.rs:42`). It replaces the
  relying parties and can hand the admin role to any key in the same call
  (`instructions/config.rs:96`). There is no delay and no second signer. A config created with
  room for 4 pairs grows here to `CONFIG_SPACE` (1,137 bytes), the admin paying any extra rent
  (`instructions/config.rs:43`, §15.8).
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
  challenge, UP and UV flags and no cross-origin (`webauthn.rs:190-197`; `topOrigin` is
  refused); the (authenticatorData rpIdHash, clientDataJSON origin) pair must be ONE configured
  pair, never an rpId of one pair with the origin of another (`Config::check_relying_party`,
  `state.rs:87`, called at `webauthn.rs:193`);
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

**Passkey removal leaves no trace** (devnet program; phase 2b adds the device history, §7).
`remove_passkey` deletes the entry. The app checks charge records against the wallet's current
device keys, so a record signed by a removed device can no longer be verified.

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

**SPL delegation** (devnet program; phase 2b replaces it, §4). `WalletAction::Approve` runs
`approve_checked` for any delegate key, with an amount and no expiry. It needs the threshold;
`Revoke` needs one approval. A delegate spends with the token program directly, outside the
program's allowances and agent caps.

**Aliases** (devnet program; phase 2b adds the rules, §6). 3 to 32 characters from
`[a-z0-9._-]`, lowercased. No reserved names and no suffix rule on-chain; the app warns only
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

**Built (phase 2b; on devnet since 2026-12-04).** LiteSVM tests:
`programs/niara_wallet/tests/test_delegation.rs`.
- **Allowlist, compiled per cluster.** `ApproveDelegation` (action 16) accepts only a delegate in
  the list compiled into the program for the config's chain tag (`delegation.rs`,
  `allowed_delegates`). Devnet (`solana:devnet`): the Solana Exchange vault authority
  `84kn8YgJXxTVSRkBuNXLtxmeHDUiBMSSVzfgqzGmuu8U`; Register and SME have no entry yet. Every other
  cluster: empty. No admin can extend it: a change is a program upgrade (later behind the multisig
  and timelock, §2). The list holds the authority's address itself (the key that signs the token
  program's `transfer_checked` as delegate), not a program id.
- **Record.** PDA `["delegation", wallet, mint, delegate]` (`state.rs`, `Delegation`, 194 bytes):
  version, wallet, token account, mint, delegate, amount, `expires_at`, `approved_at`, rent payer,
  bump. Created with the grant (the transaction's payer pays the rent); granting again to the same
  delegate renews it (new amount and expiry). One record per (wallet, mint, delegate): the same
  delegate on a second token account of that mint is refused (`DelegationMismatch`).
- **Grant rules** (`actions.rs`, `approve_delegation`): amount > 0; `now < expires_at ≤ now +
  MAX_DELEGATION_SECS`; the token account belongs to the wallet and holds the mint; the token
  account has no delegate or already this one (another delegate must be revoked first,
  `DelegateAlreadySet`); then `approve_checked` signed by the wallet PDA. Needs the wallet's
  approval threshold. Event `DelegationApproved`.
- **The old `Approve` (action 2) is refused** (`ApproveNeedsExpiry`). It stays in the enum so the
  later actions keep their borsh index.
- **Revocation: one device.** `Revoke` (action 3) removes any delegate, as before. Passed the
  record and its rent payer, it also closes the record (rent back to the payer) and emits
  `DelegationRevoked` (reason `owner`). A record left behind is closed by the crank.
- **Expiry crank.** `expire_delegation` (top-level, permissionless, no signer but the fee payer)
  takes the record, the wallet, the token account, the record's rent payer and the token program.
  After `expires_at` it revokes the delegate (the wallet PDA signs the token program's `revoke`)
  and closes the record, the rent going back to the payer who funded it. It checks the token
  program against the token account's real owner, so a wrong program cannot close the record and
  leave the delegation in place. A record whose delegation is already gone (spent, replaced,
  revoked without the record, token account closed) can be closed at any time (reason `stale`);
  a delegate other than the record's is never revoked.
- **UI warning** (app, Settings → Token delegations, and the /cosign page): who can take what, how
  much, until when, and that it is outside the daily allowance and every agent's limits; shown
  before the passkey signs. After expiry anyone (the app through the relayer) can end it.
- Existing devnet delegations to other keys are not touched: `Revoke` still removes them (§13).

**DL1 (decided by the scope in §15.3):** the devnet entry above. Mainnet: empty until the
settlement programs exist.

**DL2, decided (founder, 2026-12-04): 30 days.** `MAX_DELEGATION_SECS = 30 days`, compiled.
Long enough for a monthly settlement cycle, short enough that a forgotten delegation dies within a
month. The app offers 1 to 30 days and proposes 7 (the default stays 7).

**DL3, decided (founder, 2026-12-04): delegated amounts do not count against the daily
allowance.** Granting already needs the full approval threshold (the same bar as raising the
allowance), and the delegate spends through the token program, where the program cannot see each
spend to count it. Counting the granted amount at grant time instead would make a grant larger
than one day's allowance impossible with threshold 1 and would double-count a renewal. The app
says plainly that delegated amounts are outside the allowance.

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

**Built (phase 2b; on devnet since 2026-12-04).** `register_alias` checks the normalized
handle against rules compiled into the program (`alias_rules.rs`, `check_handle_rules`) and
refuses:
- a handle that ends like a domain or a name-service name (`DomainLikeHandle`): `.` plus one of
  `.sol`, `.eth`, `.bnb`, `.crypto`, `.wallet`, `.com`, `.net`, `.io`, `.app`, `.xyz`, `.br`,
  `.com.br` and the rest of `DOMAIN_SUFFIXES`, with at least one character before the dot;
- a reserved handle (`ReservedHandle`): banks and payment brands in Brazil, the central bank's
  instant-payment scheme and its lookalikes, wallets and exchanges, Niara's names, staff and
  support words (`admin`, `support`, `suporte`, ...). Compared, after folding lookalikes (A2), on
  the whole handle with its digits folded (`n1ara`, `5uporte`, `n14r4`), on each part of the
  handle split at `.`, `_` and `-` with digits dropped (`nubank2`, `suporte.niara`), on those parts
  joined, and, for names of 6 or more characters, anywhere inside the joined parts
  (`nubankoficial`, `suporteniara`).

The reserved names are in the program's source only as sorted sha256 hashes of their folded form
(binary search); the
suffixes are plain text. Both are generated from the app's list (`app/src/lib/alias-warning.ts`)
by `app/scripts/gen-alias-rules.ts`; `app/test/alias-rules.test.ts` fails if the program's copy is
out of date, and a shared case list (`programs/niara_wallet/tests/fixtures/alias_cases.txt`) is
checked by both the program's LiteSVM test and the app's warning, so the program refuses exactly
what the app warns about. Cost (measured in `test_alias_rules.rs`, whole `execute` including the
passkey checks): at most 73,744 compute units for the worst 32-character handle (nothing matches,
every window length hashed; 72,563 before the lookalike fold), 44,215 for a handle split into many
short parts; within the default 200,000 per instruction.

**Existing aliases keep working (A3, as recommended).** The rules run at registration only:
an alias registered before them still resolves and can still be released. The app shows the
warning wherever such an alias is resolved or paid, and to its owner on Home.

**Where the list lives (A1), proposal for review:** both lists compiled into the program, as
asked. The trade-off below stands: adding a brand needs a program upgrade (later behind the
multisig and timelock, §2); nothing can be added or removed without one.

| | Compiled into the program (built) | List in the config |
|---|---|---|
| Who can change it | Only a program upgrade (behind the timelock, §2) | The config admin (the multisig, behind the timelock) |
| Speed | Slow: a full upgrade and audit cycle | A queued config change |
| Power it gives Niara | To refuse new handles, at upgrade time, visibly in the code | To refuse any new handle it lists, which is a censorship lever over new registrations; never to seize or redirect an existing alias |
| Size | Fixed in the binary | Bounded by the config account size |
| Auditability | In the audited source (as hashes plus the generator) | On-chain data, public, every change queued |

**A2, decided (founder, 2026-12-04):** the app's `RESERVED_NAMES` (122 names) and
`DOMAIN_SUFFIXES` (43), with lookalikes refused by digit-to-letter folding. One map, used by the
program (`fold` in `alias_rules.rs`) and the app (`fold` in `alias-warning.ts`): `0 o` to `o`;
`1 i l` to `i`; `3 e` to `e`; `4 a` to `a`; `5 s` to `s`; `7 t` to `t`; `8 b` to `b`; every other
character unchanged. The generator stores `sha256(fold(name))`; the program hashes the folded
candidate. Folded digits count on the whole handle only (exact match): `n1ara`, `5uporte`,
`n14r4`, `1tau` and `c6bank` are refused, while `n1ara2` and `n1ara.maria` are not. `niara` is not
looked for inside longer handles: `niarateste` and `niara123teste` stay valid. The parts of a
handle keep the earlier rule (digits dropped), now also with `l` and `i` read as one letter.
Aliases registered before keep resolving and can be released. The shared case list holds these
lookalikes and every reserved name of 3 or more characters (the scheme's names are built by the
tests); `bb`, `nu`, `c6` and `xp` are shorter than any handle.

**Open decisions:** A4 (reclaim process for trademark holders, legal).

---

## 7. Device and agent removal history

**Problem.** Records signed by a device (charges, agent names) were checked against the wallet's
current keys only. After `remove_passkey` deleted the entry they could not be verified; the app
worked around it by signing the open charges again before removal (phase 1), but a device removed
any other way stranded them. Agents have the same gap: `revoked` is a boolean with no time.

**Built for devices (phase 2b; on devnet since 2026-12-04).** LiteSVM tests:
`programs/niara_wallet/tests/test_device_history.rs`.
- **Storage (H1): a separate PDA, not the Wallet.** `["device_history", wallet]`
  (`state.rs`, `DeviceHistory`): version, wallet, bump and a list of
  `{ pubkey, added_at, removed_at }` (49 bytes each; 0 = unknown / still on the wallet). The
  Wallet layout is unchanged.
- **Written by every device change.** `AddPasskey` and `RemovePasskey` now take the history PDA
  (writable) as their one action account and record the change with the chain clock before
  changing the wallet (`actions.rs`, `record_device_change`). The first change creates it, seeded
  with the devices on the wallet at that moment (`added_at` 0: on the wallet before the history
  existed). Each added device appends an entry, grown by realloc with the transaction's payer
  paying the extra rent; a removal sets `removed_at` on that device's open entry. A device added
  again gets a new entry, so the gap between removal and return stays uncovered. Since this is
  on-chain, it holds however the device is removed (the app, the connector or any other client).
- **Size and retention (H3): at most 64 entries (3,182 bytes, about 0.023 SOL of rent).** When an
  append would go past 64, the oldest *removed* device's entry is dropped first; current devices
  (at most 4) are never dropped. Records signed by a device whose entry was dropped can no longer
  be verified. The relayer advances the growth on devnet and caps device changes at 10 per wallet
  per day (`app/src/app/api/relay/route.ts`).
- **Reader rule** (app `deviceAt`, `app/src/lib/accounts.ts`; same rule in the program's
  `DeviceHistory::was_device_at`): a record signed by key K and claiming time t verifies if one
  of K's entries has `added_at ≤ t` and (`removed_at` = 0 or `t < removed_at`); a key on the
  wallet that the history does not list was there before it. A record claiming a time at or after
  K's removal is refused (`device-removed`), and so is one before K was added. The charge
  verifier (`app/src/lib/charge-verify.ts`) checks a record's passkey proof at the record's time.
- **Limit (stated plainly).** `t` is the signer's own claim. A removed device still holds its
  private key, so whoever has it can sign a new record with an old `t`. The history makes honest
  old records verifiable and refuses records dated after the removal; it does not stop a
  back-dated forgery by a removed (for example stolen) device. Closing that needs a time anchor:
  the registry server's write time (trusted server), or an on-chain commitment of record hashes
  per wallet (cost per record) (open H2).
- **Agents:** `AgentPolicy` has no `revoked_at` yet (not built).

**Open decisions:** time anchoring (H2); `revoked_at` for agents.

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
- Existing delegations to keys outside the D3 allowlist: the phase 2b upgrade leaves them in place
  (the program cannot list them); `Revoke` (one signature) still removes them, and the app's
  Settings shows only delegations with a record. Recommendation: revoke them during the upgrade
  window.
- Phase 2b needs no account migration: the Wallet layout is unchanged; the delegation records and
  the device history are new accounts. Clients must pass the device history with
  `AddPasskey`/`RemovePasskey` and use `ApproveDelegation` instead of `Approve` (refused).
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
| DL1 | Initial delegate allowlist: devnet, the Solana Exchange vault authority `84kn8Yg…uu8U`; Register and SME when their settlement authorities exist; compiled per cluster | §4, §15.3 | **decided** (scope) / built | founder |
| DL2 | Maximum delegation expiry: **30 days** (compiled `MAX_DELEGATION_SECS`; the app proposes 7) | §4 | decided (founder, 2026-12-04) | founder |
| DL3 | Whether delegated amounts count against the daily allowance: **no** (granting needs the threshold; spending is outside the program) | §4 | decided (founder, 2026-12-04) | founder + code |
| X1 | Recovery delay | §5 | open | founder |
| X2 | External owner key mandatory before mainnet | §5 | open | founder |
| X3 | How the external key counts toward the threshold | §5 | open | founder + code |
| X4 | Whether a pending recovery freezes other actions | §5 | open | code |
| X5 | Whether the config admin can ever cancel a recovery (recommendation: never) | §5 | open | founder |
| A1 | Where the alias suffix rules and reserved list live: both compiled into the program (reserved names as sha256 hashes), generated from the app's list | §6 | built as asked; for review | founder |
| A2 | Initial reserved list: the app's `RESERVED_NAMES` and `DOMAIN_SUFFIXES`, lookalikes by digit-to-letter folding (whole handle, exact) | §6 | decided (founder, 2026-12-04) | founder |
| A3 | Whether a rule change can affect existing aliases: never (existing aliases keep working, the app warns) | §6 | built as recommended | founder |
| A4 | Reclaim process for trademark holders | §6 | open | founder (legal) |
| H1 | Removal history storage: one PDA per wallet `["device_history", wallet]`, grown by realloc | §7 | built | code |
| H2 | Time anchoring of signed records against back-dating by a removed device | §7 | open | founder + code |
| H3 | History size and retention: 64 entries (3,182 bytes), oldest removed device dropped first | §7 | built | code |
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
| CC1 | Charge currencies: one allowlist per cluster; USDT and USDC the defaults, EURC and BRS also (EURCV removed 2026-12-06); BRLA out until its issuer publishes an official Solana mint; replaces "charges only in USDT" | §15.7 | **decided** (founder, 2026-12-05) / built | founder |
| CC2 | Niara's own fees: USDT preferred, USDC accepted | §15.7 | **decided** (founder, 2026-12-05) | founder |
| CC3 | Per-currency charge limits, configurable: USD 10,000; EUR 9,000; BRL 50,000 by default | §15.7 | **decided** (founder, 2026-12-05) / built | founder |

---

## 15. Addendum, 2026-12-01: founder decisions

Decided by the founder on 2026-12-01 (§15.7 on 2026-12-05). These are decisions and designs; only
on-chain charges (§15.1, §15.6) and their currencies (§15.7) are built, and on devnet since
2026-12-04.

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

**Status (2026-12-04): built and on devnet.** The program
(`programs/niara_wallet/src/charge.rs`, `instructions/charges.rs`, the four new actions in
`actions.rs`), the client, the app, the agent connector and their tests implement this note. The
devnet program was upgraded to this binary (549,992 bytes) on 2026-12-04, after extending its
program data account (record and signatures in [devnet-deploy.md](devnet-deploy.md)); the
phase 2b binary (610,512 bytes) replaced it later the same day. Charges in the app replace the Upstash-signed records of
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

### 15.7 Charge currencies (W4, decided 2026-12-05)

**Decision (founder).** Charges are no longer USDT only. The rule "charges only in USDT" is
replaced by **one allowlist per cluster**, in one module (`app/src/lib/currencies.ts`), which every
path reads: charge creation (the app, the MCP connector and its agent), `/api/pay`, the `/api/rpc`
send policy (`app/src/lib/rpc/send-policy.ts`), the payment proof (`app/src/lib/payment-proof.ts`),
the `/c/` page, the owner's charge screen and the Home balances. Nothing outside the allowlist is
chargeable, payable as a charge, or shown as a charge currency.

- **Currencies.** USDT and USDC are the defaults, shown first. EURC and BRS are also
  accepted ("Other currencies"). BRLA stays out until its issuer publishes an official Solana mint.
- **EURCV removed (founder, 2026-12-06).** It is in neither list: never offered, created or paid
  as a charge. An EURCV charge opened on devnet before the removal shows in the owner's list as
  "unsupported currency" and can still be revoked; its `/c/` page says the token is not accepted.
- **Niara's own fees:** USDT preferred, USDC accepted. No path charges a Niara fee yet; the
  settlement delegation (§4) stays in USDT.
- **Deposits.** A plain transfer, or an exchange withdrawal, to a wallet is a deposit and never
  closes a charge, in any currency: a charge is paid only by `pay_charge` (or `PayCharge`,
  `agent_pay_charge`), which closes the charge account (§15.1).
- **Mainnet entries are data only.** Each mint is copied from the issuer's own page, cited next to
  the entry; an entry with no issuer page is left out. They are never used on devnet (the app and
  the connector refuse any genesis but devnet's), and a test checks that no mainnet mint is in the
  devnet list.

  | Code | Fiat | Mainnet mint | Issuer page |
  |---|---|---|---|
  | USDT | USD | `Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB` | Tether, https://tether.to/en/supported-protocols/ |
  | USDC | USD | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` | Circle, https://developers.circle.com/stablecoins/usdc-contract-addresses |
  | EURC | EUR | `HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr` | Circle, https://developers.circle.com/stablecoins/eurc-contract-addresses |
  | BRS | BRL | `BRSxQRUaGswjLs7ewcH7uXj3r7SgmfKSSLLXyCKHZtUo` | Nora Finance, https://www.nora.finance/brs |

- **Devnet entries** are test tokens with no value: USDT is the Exchange's mock USDT
  (Token-2022, 6 decimals); USDC, EURC and BRS are classic SPL Token mints created
  2026-12-05 with the real tokens' decimals (6, 6, 6) and the on-chain names "Niara test
  USDC", "Niara test EURC" and "Niara test BRS", so none can pass for the real one (a "Niara
  test EURCV" mint was created too and is no longer listed). Their mint authority is the devnet deployer; the faucet holds a balance only. Mints
  and signatures: [devnet-deploy.md, "W4 test mints"](devnet-deploy.md#w4-test-mints-2026-12-05).
  Devnet therefore exercises both token programs.
- **Both token programs.** The token program is read from the mint account's owner (SPL Token or
  Token-2022) at every use, never assumed. The send policy checks that the token program a
  transaction names is the mint's owner; the payment proof checks the token program of the
  credited balance. The program already accepts a mint of either (`check_mint`,
  `mint::token_program = token_program`) and is not changed.
- **Decimals come from the mint** account, never from the allowlist.
- **Per-currency limits** replace `MAX_PAY_USDT`, in each currency's own units, configurable
  (`NEXT_PUBLIC_CHARGE_LIMIT_USD`, `_EUR`, `_BRL`; public, since the browser checks them too).
  Defaults: USD 10,000; EUR 9,000; BRL 50,000. `/api/pay`, the app and the connector refuse a
  charge above its currency's limit.
- **Agents.** The MCP `create_charge` takes a `currency` (default USDT); an agent's per-payment
  maximum and daily cap stay per mint, as the program keeps them.

### 15.8 Relying parties keyed by the (rpId, origin) pair (W5, 2026-12-06)

**Why.** T1 (unified-account-design §5.1) gives new wallets the rpId `wallet.niaraglobal.com` while
existing wallets keep `niaraglobal.com`, both on `https://wallet.niaraglobal.com`. The program kept
one rpId per origin, so the devnet simulation of that config update failed with
`InvalidRelyingParties` (6001). Native apps (Play, Solana dApp Store, iOS: kyc-kyb-design §7.3) add
origins of their own, so 4 pairs are not enough either.

**Rules (program).**
- A config holds 1 to `MAX_RELYING_PARTIES` = 8 pairs (`state.rs:15`). Each origin is 1 to 96
  bytes. Pairs are unique as PAIRS: `(niaraglobal.com, https://wallet.niaraglobal.com)` and
  `(wallet.niaraglobal.com, https://wallet.niaraglobal.com)` can coexist, but no pair can appear
  twice (`InvalidRelyingParties`, 6001).
- An assertion is accepted only if its (rpIdHash from authenticatorData, origin from
  clientDataJSON) equals one configured pair (`Config::check_relying_party`). The two halves are
  never matched against independent sets. With the pairs (A, O1), (B, O1) and (C, O2), the
  assertion (C, O1) is refused even though C and O1 are both configured. Errors keep their codes:
  `OriginNotAllowed` (6022) when no pair has the origin, `RpIdMismatch` (6016) when pairs have the
  origin but none has this rpIdHash.
- `ClientDataJson::Compact { origin: n }` still names pair `n`, whose origin is put into the
  rebuilt clientDataJSON. The check then runs on the rebuilt bytes like any other. With two pairs
  on one origin, either number gives the same bytes. The client keeps using the first pair with
  the page's origin.

**Migration of the existing config.** The devnet config
(`ASijCij4LL39FnWPjYSUorwuikBgrkSwYJPHGVGmvasA`) was created at 609 bytes (`LEGACY_CONFIG_SPACE`,
room for 4 pairs). It stays readable as it is: every `execute` keeps working before any update.
The first `update_config` grows it to `CONFIG_SPACE` = 1,137 bytes (Anchor `realloc`, payer the
admin, who is now a writable signer; the system program is a new third account). The pairs the
update passes replace the stored ones, so the update keeps the existing pairs by passing them
first, unchanged (`scripts/t1-config-update.ts` does). Chain tag, admin (unless handed over) and
bump are untouched. The admin pays only if the config's lamports are below the rent for 1,137
bytes. On devnet (queried 2026-12-06) the config holds 3,743,960 lamports and the rent for 1,137
bytes is 3,257,375, so the growth costs the admin nothing beyond the fee. Later updates do not
grow it again. New configs are created at 1,137 bytes. Tests: `tests/test_relying_parties.rs`
replays the real devnet account bytes (fixture `devnet_config_legacy.b64`, admin replaced).

**Cost.** Worst case measured in LiteSVM (`worst_case_compute_units`): a full config of
longest-length origins alike up to their last characters, a wallet with 4 passkeys, every
assertion matching the LAST pair, `execute TransferSol`.

| | 1 assertion (Raw) | 4 assertions (Compact) |
|---|---|---|
| Before (deployed binary, 4 pairs) | 16,820 CU | 29,763 CU |
| After (8 pairs) | 18,235 CU | 31,598 CU |

**Binary and upgrade cost (prepared, not deployed).** Built with `scripts/build.sh` on Agave
4.1.2. 623,056 bytes, sha256
`b4177962f8a9422b8b5f5346d2824a374d3cb25bdd073486e745205341e705ac`. The devnet ProgramData holds
610,512 bytes, so the upgrade needs `solana program extend` by **12,544 bytes**: ProgramData rent
1,572,513,875 → 1,604,814,675 lamports, so **0.0323008 SOL** locked. The write buffer
(37 + 623,056 bytes) holds **1.604794075 SOL** while it exists, refunded when the upgrade
completes. Rent queried on devnet on 2026-12-06.

**After the upgrade.** `scripts/t1-config-update.ts` checks devnet's genesis hash first. It then
builds the `update_config` that keeps the two devnet pairs in place (0: `localhost`, 1:
`niaraglobal.com`, both read from the chain) and appends pair 2, `(wallet.niaraglobal.com,
https://wallet.niaraglobal.com)`, with the admin unchanged. It simulates only once ProgramData
holds the W5 binary (same length and SHA-256; `--expect-binary <.so>` compares with another
build). Until then it prints the instruction (233 bytes of data) and stops. Without `--send` it
never signs and never sends. `--send --admin <keypair.json>` (W6) signs only after, in the same
run: the genesis hash is devnet's, ProgramData holds the W5 binary, the keypair's public key is the
config admin (`J4MbfMByFjuKFShksbAAonro6s1cSZsJRYPtXY3HyD8K`), and a simulation of the exact message
to be signed returned `err: null`. It then prints the signature and the config's pairs read back
after confirmation, and never prints key material.

Run on 2026-12-06 against devnet, it stopped: devnet still holds the 610,512-byte binary. A
throwaway copy pointed at a local validator ran the simulation (the W5 binary, a copy of the devnet
config, the admin funded locally): no error, 10,193 CU, the config grown to 1,137 bytes, pairs 0
and 1 unchanged and pair 2 appended. Nothing was sent to devnet.


### 15.9 Sliding 24-hour allowance and the agent as origin of an approved proposal (W7j, prepared, not deployed)

Both changes are in one program upgrade, built and tested locally. Deployment waits for the founder.

#### Sliding 24-hour single-approval allowance

**Why.** The allowance counted a UTC day (`day_index`, `sol_spent_today`, `spent_today` per mint).
A device alone could send the full allowance at 23:59 UTC and the full allowance again at 00:00 UTC.
That is twice the allowance within one minute. The W6e multi-device test also failed once for this
reason: it crossed midnight UTC (21:13 in UTC−3) and got its allowance back halfway through.

**Rule.** "Daily" now means any 86 400 consecutive seconds of the chain clock. A transfer approved by
fewer than `approval_threshold` passkeys needs its amount to fit in what single-approval transfers of
the same asset used in the 24 hours before it. Transfers approved by the threshold still count for
nothing.

**State (`state.rs`, `SpendWindow`).** Each asset (SOL, and each token allowance) keeps 4 entries of
`{ at: i64, amount: u64 }`, 64 bytes in all. A spend counts while `now - at < 86 400`.
- A spend in the same second as an entry adds to that entry.
- Otherwise the spend takes a free entry; an expired entry counts as free.
- When all 4 entries are taken, the oldest is merged into the next oldest, which keeps the **later**
  of the two times.

So a merged spend may count for longer than 24 hours, never shorter. At each spend, everything
spent in the 24 hours before it is counted (often more). No interval of 86 400 seconds can then
hold more single-approval spending than the allowance.

The window is conservative: it never undercounts, and after a merge it can overcount for at most 24
hours. With 4 entries, a fifth spend within 24 hours of the first merges two entries; the owner then
waits a little longer, or approves with the threshold.

Two designs were rejected:
- The weighted sliding-window counter (two buckets) is approximate. Example: 100 spent at 23:59, then
  50 allowed at 12:00 the next day, so 150 within about 12 hours.
- A token bucket refilling continuously allows about twice the allowance in 24 hours.

**Proof by test.**
- `state.rs` `spend_window_tests::no_24_hours_ever_hold_more_than_the_cap`: 2 000 random seeds, 200
  attempts each, random gaps from 0 s to 30 h, random amounts. Every accepted spend is replayed
  against every 86 400-second interval: none holds more than the cap. Every check also proves the
  window never undercounts.
- The same suite covers: an exact count until a merge, a merge keeping the later time and the
  total, exactly 86 400 s counted, and the conversion of day counters.
- On-chain (`tests/test_multi_approval.rs`):
  - midnight does not reset the allowance, 24 hours do;
  - each spend comes back exactly 24 hours after it;
  - 60 random spends through the program, with the same interval check;
  - a policy change keeps the last 24 hours of spending;
  - migration of day-counter wallets.

**Layouts and migration.** `Wallet::load(info, now)` reads three layouts:

| Layout | Size | Since | Read as |
|---|---|---|---|
| Legacy (no policy) | 313 bytes | before multi-device | threshold 1, no allowance |
| UTC-day counters | 534 bytes | multi-device, before W7j | converted (below) |
| 24-hour windows | **806 bytes** (`WALLET_SPACE`) | W7j | as stored |

A 534-byte wallet's counter for UTC day `d` becomes one entry per asset:
- `d` is today, or later after a clock step back: the spend is placed at `now`.
- `d` is yesterday: the spend is placed at the last second of `d`, and counts until 24 hours after
  that day ends.
- `d` is older: nothing is counted.

Each spend therefore counts at least as long as it would have under any real spending time. Nothing
spent in the last 24 hours is forgotten, at the cost of up to 24 hours of extra counting right after
the upgrade.

The first owner `execute` grows the account to 806 bytes. The payer (the relayer) adds exactly the
missing rent, so the wallet's spendable SOL is unchanged. Agent, charge and delegation paths read
the old layout without writing it.

Devnet on 2026-12-15 (`getProgramAccounts`): **3 wallets at 534 bytes, none at 313 or 806.**

| Size | Rent-exempt minimum (devnet, 2026-12-15) |
|---|---|
| 313 bytes | 1,135,575 lamports |
| 534 bytes | 1,704,650 lamports |
| 806 bytes | 2,405,050 lamports |

Growing 534 → 806 costs the relayer 700,400 lamports per wallet (0.0007004 SOL), about 0.0021 SOL
for the 3 devnet wallets. New wallets are created at 806 bytes, so the relayer pays 700,400 lamports
more per creation than before.

The app and the connector read all three layouts:
- `app/src/lib/accounts.ts` `decodeWallet` converts a 534-byte wallet exactly as the program does
  (`windowFromDayCounter`).
- `client/src/program.ts` `allowanceLeft` and `requiredApprovals` use the window. They also say when
  the oldest counted spend frees up (`nextRelease`).
- The balance's rent reserve uses the wallet's current size.

**Not changed: agent daily caps.** `AgentPolicy` still counts a UTC day (`day_index`, `spent_today`
per mint), so an agent can still spend its cap just before and again just after midnight UTC, within
its per-payment maximum. Moving agents to the same window changes `AgentPolicy` (578 bytes) and every
agent payment path. It is listed in the pre-mainnet checklist (P11).

**Cost.**

Measured in LiteSVM on the same scenario: two passkeys, threshold 2, an allowance of 1 token (a 6-decimal
test mint), transfers of 0.125 token one minute apart. "Before" is the HEAD build, wallets at 534 bytes.

| Transfer | Before (UTC-day counter) | W7j (24-hour window) |
|---|---|---|
| Single-approval token transfer, window empty | 19,490 CU | 20,222 CU (+732) |
| Same, with 1 / 2 / 3 entries in the window | 19,490 CU | 20,223 / 20,225 / 20,227 CU |
| Same, window full: the oldest two entries merge | 19,490 CU | 20,332 / 20,356 CU (+866 at most) |
| Two-approval token transfer (window not touched) | 22,317 CU | 22,844 CU (+527) |
| First owner action of a 534-byte wallet (single-approval SOL transfer, grows to 806) | n/a | 19,130 CU |

Every figure is far below the 200,000 CU default limit of an instruction. The account grows by
272 bytes (534 → 806); a new wallet's rent is 700,400 lamports higher.

#### The agent as origin of an owner-approved proposal

**Why.** Above its limits an agent can only produce an approval link (`/approve#a=…`, signed by the
agent's ed25519 key). The owner then signs the exact action with the passkey through `execute`. The
chain recorded an ordinary owner transfer, so neither wallet's Activity could tell that an agent had
asked. Two devnet payments were made this way (W7j audit: `c3JE44Yu…`, 15 USDT, and `5YoTyS48…`,
25 USDT, both on 2026-11-28). They show as plain owner payments and **can never gain an origin**: the
passkeys signed `execute` challenges with no agent in them.

**Instruction `execute_proposal(origin: Pubkey, action, nonce, expires_at, client_data)`.**
- **Accounts:** those of `execute`, then the agent's policy (read only, seeds
  `["agent", wallet, origin]`, with `policy.wallet == wallet` and `policy.agent == origin`).
- **Checks before the owner path:** the agent is active (not revoked, not past `expires_at`:
  `AgentRevoked` 6040 / `AgentExpired` 6041). The action is one an agent may propose: `TransferSol`,
  `TransferToken`, or `UpdateAgentLimits` of that same agent (`ProposalNotAllowed`, 6075, appended).
- **Then:** exactly the `execute` path: nonce, expiry, passkey assertions, approvals and the allowance.
- **Challenge:**
  `sha256("niara-wallet:execute-origin:v1" | u32 len | chain tag | program id | wallet | origin | u32 len | action | nonce | expires_at)`.
  - The domain is distinct, so a plain `execute` challenge cannot run as a proposal.
  - A proposal's challenge cannot run as a plain `execute`, or name another agent.
- **One owner instruction per transaction:** `execute` and `execute_proposal` count together
  (`ExecuteCount`).
- **Event:** `AgentProposalExecuted { wallet, nonce, kind, agent }`, emitted right after the same
  nonce's `OwnerActionExecuted`.
  - Older decoders see an ordinary owner action.
  - New ones mark the transfer as the agent's act on both sides: "Requested by your agent, approved
    by you" for the payer, the paying wallet's agent for the payee.

**App and connector.**
- The approval page sends `execute_proposal` when the agent is registered and active. It shows "Recorded
  as: requested by this agent". A key that is not an agent of the wallet is warned about, as before,
  and its request stays the owner's own; revoked and expired agents are blocked, as before.
- Multi-device approvals carry the origin in the `/cosign` link (`o`), and every device signs it.
- The relayer accepts `execute_proposal` only with the policy PDA of the named agent and a proposable
  action. Its retry turn (W7j task A) parses both instructions.
- The MCP's approval output says the approval records the agent (`origin` in its data), and
  `recent_activity` names it.

**Cost.**

The same token transfer, signed by one passkey on a wallet without an allowance:

| Instruction | CU |
|---|---|
| `execute` | 19,666 |
| `execute_proposal` (the agent's policy read, the origin in the challenge, the extra event) | 22,753 (+3,087) |

No account grows: the agent's policy is read only.

**Binary.**

`target/deploy/niara_wallet.so` built with `scripts/build.sh` (anchor-cli 1.2.2): **648,264 bytes**,
sha256 `61107fb6255f7b5b07839c7b5ae05ac9ee8e6fcf50e601f663aa45e5e4261e42`. The HEAD build was
623,056 bytes (sha256 `b4177962f8a9422b8b5f5346d2824a374d3cb25bdd073486e745205341e705ac`), +25,208 bytes.

The devnet ProgramData (`22Q3FdkCd48EMmUiXRudK6jPGSYmeYGrXqzcaAUKXE91`) holds exactly 623,056 bytes
of program on 2026-12-15, so the upgrade needs `solana program extend` by at least 25,208 bytes first.
Its rent-exempt minimum then rises from 1.604814675 SOL to 1.669725275 SOL (about 0.0649 SOL more,
paid by the upgrade authority).

Upgrade order (not done in W7j):
1. `extend`.
2. `upgrade` with this binary.
3. Deploy the app and the connector, which read all three wallet layouts and both owner instructions.

An app deployed before the program would send `execute_proposal` to a program without it. Until the
upgrade, approval links fail with an unknown instruction, so the app must not go first.
