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

## Loans (`docs/lending-design.md`)

The lending design is closed for implementation (LF42). Its own gates (tests, audit, the devnet
gate, the mainnet gate) are in §9.2 and §9.3 of that document. This section lists the outside
facts the design could not confirm from an official source (its Appendix A, same ids). Until a fact
is confirmed, the rating that needs it uses the worst band or a documented proxy (LF40). So a check
that passes can keep a grade or raise it, never lower it.

| # | Gap | Priority | Status | Owner |
|---|---|---|---|---|
| NL1 | cbBTC (Coinbase): the custody, mint and redeem rules, freeze terms and audits were seen only through search results, because Coinbase's pages refused our reader. Also unknown: who holds cbBTC's Solana mint authority `DSFAkP…` and under what policy. cbBTC on Solana is pool collateral. | P0 | open | founder |
| NL13 | Brazil: the text of Res. CMN 5.050/2022, and whether Res. CMN 4.656/2018 still applies to SEPs. The BCB's search pages need a browser. Both feed the legal report. | P0 | open | founder |
| NL16 | Pyth licence: does on-chain use for liquidations and settlements count as non-display use, which needs the Pro plan, or is it covered by Starter? | P0 | open | founder |
| NL19 | Pyth Pro on Solana: does the payload carry a confidence interval and an EMA? The price rules of the lending design use both. | P0 | open | code |
| NL30 | Sovereign foreign-currency ratings for Brazil and the United States, from the agencies' own pages or the Tesouro Nacional's table (only press reports were read). Until they are confirmed, a live rating scores the sovereign part 0. | P0 | open | founder |
| NL33 | Depth (`D2`, the size a trade can reach at 2% price impact) must be the median of 30 daily measurements on every chain. Today it is one day's snapshot, used under proxy DP1. | P0 | open | code |
| NL34 | USDG (Paxos) on Robinhood Chain: the signing threshold of the owner contract `0xcFA0…4C6F`; the split of "cash, US treasuries and other assets"; USDG's `D2` there. | P0 | open | founder |
| NL35 | Circle: Circle Mint's redemption minimum and fee. Also: who holds the proxy-admin keys of USDC and EURC on Base and HyperEVM (each is a single key held by one address), and under what policy. Until then USDC on Base and HyperEVM and EURC on Base are rated BBB. | P0 | open | founder |
| NL36 | Tether: the licences of Tether International, S.A. de C.V. and TG Commodities, S.A. de C.V.; the reserves beyond US Treasury bills (about 69% of assets). | P0 | open | founder |
| NL39 | USDT0: its own peg history (until then it uses USDT's history one band lower, proxy DP3) and its `D2` on Tempo. | P0 | open | code |
| NL3 | The cbBTC address on Base, confirmed on Coinbase's own page. It is already read on-chain and listed by Chainlink. | P1 | open | founder |
| NL15 | Pyth on Solana: the security cost of partial verification against full verification. | P1 | open | code |
| NL20 | Who pushes Pyth's mainnet CBBTC/USD account (it is not a sponsored feed), and whether that continues. | P1 | open | founder |
| NL21 | XAUT0 on Solana: who holds the two keys of the 1-of-2 mint and freeze multisig, and Tether's freeze policy for XAUT0. | P1 | open | founder |
| NL23 | cbBTC on Base: who holds the owner, master minter, pauser, blacklister and proxy admin keys (each is a single key held by one address), and under what policy. | P1 | open | founder |
| NL25 | A Chainlink L2 sequencer uptime feed for Robinhood Chain. No price-mode market opens there until one exists. | P1 | open | founder |
| NL26 | The token contracts that Chainlink's Robinhood Chain feeds (CBBTC, USDC, USDT, USDG) refer to. | P1 | open | founder |
| NL27 | XAUT0 and USDT0 on HyperEVM: who signs for the 3-of-5 owner Safe that keeps the block list, and the policy for blocking an address. | P1 | open | founder |
| NL28 | Can the HyperEVM RPC run `eth_call` at past blocks on the HyperCore oracle precompile? The mirror checker needs this. | P1 | open | code |
| NL31 | Client shares for Bitcoin and Ethereum (until then N3 uses proxy DP5); Solana's stake by operator rather than by vote account. | P1 | open | code |
| NL40 | Record the address of Chainlink's ETH/USD feed on Base in the design. | P1 | open | code |
| NL41 | Base's Security Council: its members, its threshold, and the delay before an upgrade of Base's L1 contracts. | P1 | open | founder |
| NL43 | Treasury's published reference CPI for the days that used October 2025, the month BLS did not publish. It is the test vector for `post_index_fallback` (the design computes 325.604). | P1 | open | code |
| NL44 | The terms and rate limits of the BLS, IBGE SIDRA and BCB SGS APIs for the keeper's automated reads of CPI-U and IPCA. | P1 | open | code |
| NL2 | BiT Global's role in WBTC custody (WBTC is not listed). | P2 | open | founder |
| NL5 | The content of ChainSecurity's audit of WBTC on Solana. | P2 | open | code |
| NL6 | How LBTC reaches Solana, and its Solana audits (not listed). | P2 | open | code |
| NL7 | zBTC: its Solana mint as an official statement, its Guardian count and its freeze powers (not listed). | P2 | open | code |
| NL8 | DEX depth for the BTC tokens on Solana that are not rated yet. | P2 | open | code |
| NL11 | Switchboard On-Demand feed parameters, and which of the feeds we need exist. | P2 | open | code |
| NL14 | Threshold's post-mortem of the November 2026 tBTC bridge pause and its exit-only notice. | P2 | open | code |
| NL17 | The price of Chainlink Data Streams on Solana. | P2 | open | founder |
| NL18 | S&P Global's rating definitions. Only the shape of the AAA-to-D scale is borrowed. | P2 | open | founder |
| NL22 | What Pyth's `RSOFR` and `1MSOFR` interest-rate feeds measure. | P2 | open | founder |
| NL24 | cbBTC on Tempo: whether Coinbase issues it, and who holds its TIP-20 roles. | P2 | open | founder |
| NL37 | BRS (Nora): Nora Finance's authorisation from the Banco Central do Brasil, who holds the freeze authority `AnPh3S…1Mfh`, and who holds the two keys of the 1-of-2 mint multisig. BRS is rated B- and is not listed; this check blocks listing it. | P2 | open | founder |
| NL38 | EURC's peg history on a deeper market than Kraken since 2025-09-23. | P2 | open | code |
| NL42 | The exchange references and peer index the commodity and equity models would use, read when such a product is listed. | P2 | open | founder |
