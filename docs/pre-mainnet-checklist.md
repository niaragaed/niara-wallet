# Pre-mainnet checklist

What has to change before Niara Wallet holds real value. Today the program, the app and the
connector run on **Solana devnet only**, with test stablecoins (charge currencies: `app/src/lib/currencies.ts`). Nothing here is audited.

- **Priority.** P0 blocks mainnet. P1 should be done before mainnet. P2 can follow soon after.
- **Status.** *open*: not started or not finished. *done*: changed in this repository (the commit that
  set the row to done holds the change). *decision pending*: needs a decision before any code.
- **Owner.** *code*: a change in this repository. *founder*: an account, a key, a contract or a
  decision outside the code.

A row says *done* only when the change is in the repository. Planned work stays *open*.

## Phase 1: app and repository (no program change)

| # | Gap | Priority | Status | Owner |
|---|---|---|---|---|
| A1 | Charge records written before proofs (v1, unsigned) were still payable, marked "not verified". Anyone holding the Upstash token could write such a record and downgrade a charge to "unsigned but payable". | P0 | done | code |
| A2 | A cached Paid state was shown without checking the transaction it names. | P1 | done | code |
| A3 | Removing a device leaves the open charges it signed unverifiable (payers are told not to pay), and the open charges of a revoked agent have no clear state for the owner. | P1 | done; superseded by on-chain charges (program-v2-spec §15.6): a charge no longer depends on the key that created it | code |
| A4 | `/approve` shows lines built from the agent's JSON, not from the exact borsh action and challenge the passkey signs. It does not show the payer wallet, the full mint, the nonce, the expiry or the chain tag. It does not compare the signed decimals with the mint's. `updateAgentLimits` formats every mint with the first mint's decimals. The agent's note is not marked as unverified. | P0 | done | code |
| A5 | Without Upstash, rate limits and the stores fall back to one instance's memory, also in production. The relayer's per-wallet in-flight lock is in memory, so two instances can run the same wallet's rent-paying request at once. | P0 | done | code |
| A6 | Payment aliases can imitate a domain (`.sol`, `.eth`, `.com`) or a bank, payment brand or Niara name, and the app does not warn. | P1 | done | code |
| A7 | No CI: nothing runs the typecheck, lint, tests or build on a pull request or on `main`. | P0 | done | code |
| A8 | No written way to report a vulnerability. | P1 | done | code |
| A9 | `zod` 3.x in `mcp/` (GHSA-mrhx-c7xc-m3w5, high), and MCP tool inputs without explicit size limits. | P1 | done | code |

## Program and operations

| # | Gap | Priority | Status | Owner |
|---|---|---|---|---|
| D1 | The program's upgrade authority is a single keypair on disk, and it is also the config admin. Decision: a multisig plus a timelock, or making the program immutable. | P0 | decision pending | founder |
| D4 | External audit of the program, plus fuzzing of the program's instruction and WebAuthn parsing. | P0 | decision pending | founder |
| P1 | Independent exit: an owner key outside Niara's domain plus a time-locked recovery path, so a user can leave even if the web app or its domain is gone. This is a program change, outside phase 1. | P1 | open | code |
| P2 | Passkey security rests on the `niaraglobal.com` domain (the WebAuthn rpId). Turn on 2FA at the registrar and DNS provider, a registrar lock, DNSSEC and CAA records. | P0 | open | founder |
| P3 | A push to `main` deploys production. Require CI to pass and a review before merging to `main` (branch protection), and decide whether production deploys need a manual promotion. | P0 | open | founder |
| D2 | The relayer pays the rent for wallet creation. On mainnet that gives anyone a Sybil cost paid by Niara: decide who pays (user, sponsor, deposit) and the limits. Same open question as `docs/kyc-kyb-design.md` §13.3 C7 (mass wallet creation now that the Wallet has no KYC gate). W7f added a Vercel BotID Basic pass that raises the per-IP creation ceiling from 5 to 20 a day for browsers that pass; it does not answer D2/C7: it is a positive signal for real users behind one carrier address, not a Sybil defence (a headless browser can sometimes pass, and many addresses still create many wallets). See `docs/technical-reference.md`, "Rate limits". | P1 | decision pending | founder |
| D3 | SPL delegation (`approve_checked` through the owner's `Approve` action) lets the delegate spend outside the program's limits (daily allowance, agent caps). Decide whether to keep, restrict or remove it. | P1 | decision pending | founder |
| P4 | Alias squatting and lookalike suffixes such as `.sol`: the app warns (A6), but only an on-chain rule can refuse them. Planned for phase 2 (a program change). | P2 | open | code |
| P5 | The program's config still lists the `localhost` relying party (`http://localhost:3000`), next to `https://wallet.niaraglobal.com`. A mainnet config must list only production origins. | P0 | open | founder |
| P6 | The faucet and the mock USDT must not exist on mainnet. The app needs an allowlist of real mints, and the faucet route must be absent from a mainnet build. | P0 | open | code |
| P7 | Monitoring and alerts: relayer balance, error rates, RPC failures, rate-limit hits, plus a written incident runbook (relayer key leak, Upstash token leak, domain hijack, RPC outage). | P1 | open | founder |
| P8 | Reproducible program build (pinned toolchain, verifiable build) and published release hashes for the program binary and the app build. | P1 | open | code |
| P9 | Turn on GitHub's private vulnerability reporting in the repository settings. `SECURITY.md` sends reporters there; until it is on, that link does not accept reports. | P1 | open | founder |
| P10 | The owners' daily allowance reset at UTC midnight, so a device could spend the full allowance just before midnight and again just after it: twice the allowance in minutes. W7j replaces the counter with a sliding 24-hour window (no 24-hour interval can exceed the allowance; property test in `state.rs`). Devnet wallets move to the new layout on their next owner action (program-v2-spec §15.9). Needs the program upgrade on devnet, then the same build on mainnet. | P0 | done in code; program upgrade not deployed | code |
| P11 | An agent's own daily cap (`AgentPolicy.daily_cap`) still resets at UTC midnight, with the same twice-the-cap effect as P10 for agent payments. Move it to the same sliding window. | P1 | open | code |
| P12 | A payment or a limits change the owner approved from an agent's approval link was recorded on-chain as a plain owner act, with no trace of the agent that asked for it. W7j adds `execute_proposal`: the agent is part of the passkey challenge, the program checks it is an active agent of the wallet and emits `AgentProposalExecuted`; Activity marks the act as the agent's on both sides. Needs the program upgrade. Transactions approved before it cannot gain an origin; Activity shows them as owner acts. | P1 | done in code; program upgrade not deployed | code |
| P13 | An approval link from an agent the device has not registered still opens and is approved as a plain owner act (the screen warns that the key is unknown); only a registered agent is recorded as the origin. Decide whether an unknown key's link should be refused. | P2 | decision pending | founder |
