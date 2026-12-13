# Niara Loans (Empréstimos): design (2026-12-13)

Status: **L0 design, TESTNET ONLY.** Nothing here is built: there is no lending program, no engine
code and no loan in the app (the `/loans` page only says the product is under construction). This
document proposes; the founder decides the open decisions (§10, LD1 to LD24), and the legal audit
answers the legal questions (§11, L24 to L39, which continue the list in
`docs/kyc-kyb-design.md` §13.2).

External facts come from official sources and are cited (Appendix B). On-chain facts were read by us
from Solana mainnet on 2026-12-13 (slots and times given where used). Anything that could not be
confirmed from an official source says **not confirmed** and is listed in Appendix A. Numbers in
this document that are not cited (LTVs, rates, delays) are **proposals**, not facts, and each one is
an open decision.

## Contents

0. Inputs
1. Architecture
2. Collateral
3. Price mode
4. Term mode
5. Interest and fees
6. Who may borrow and lend
7. Security
8. UX: borrowing and lending in plain words (EN and PT)
9. Tests, audit and gates
10. Open decisions (LD1 to LD24)
11. Legal questions for the legal report (L24 to L39)
- Appendix A: NOT CONFIRMED register
- Appendix B: Sources

---

## 0. Inputs

### 0.1 Founder decisions for Loans (fixed, not re-argued)

| # | Decision |
|---|---|
| LF1 | **Two modes.** P2P: a lender offers, a borrower accepts; matched by the Niara Exchange engine. Pool: lenders deposit, borrowers draw. |
| LF2 | **Collateral:** BTC, SOL and Niara's tokenized investment products (Exchange tokens). |
| LF3 | **Liquidation chosen per loan:** price-based (oracle, LTV, liquidation) or term-based (no price liquidation; at maturity an unpaid loan gives the collateral to the lender). |
| LF4 | **Loans in USDT and USDC only.** Niara fees: USDT preferred, USDC accepted. |
| LF5 | **Collateral sits in native on-chain escrow.** Niara never freezes funds on its own (D3). A freeze on a legal order follows C1: the multisig freezes without timelock; unfreezing and every other admin action go through the timelock. |

### 0.2 Earlier decisions this design must respect

| Source | Decision | What it means here |
|---|---|---|
| `kyc-kyb-design.md` D1 | The Wallet has no KYC; Exchange, Register and SME open accounts in at most 10 minutes. | Lending cannot assume the Wallet's users are identified. The level each role needs is a legal question (L29), not an assumption (§6). |
| `kyc-kyb-design.md` D3 | Niara never freezes on its own; only on an order from a body with legal power. | The lending program has no admin path that moves, seizes or holds user funds, except the C1 legal hold (§7.6). |
| `kyc-kyb-design.md` D4 | Minors from 8, under a guardian at P2. | Proposal: minors cannot borrow (§6, L31). |
| `kyc-kyb-design.md` D5 | Closed tokens: every holder goes through KYC. | A closed token that changes hands on default must land with an eligible holder (§2.4, L34). |
| `kyc-kyb-design.md` C1 | Freeze by the multisig without timelock; unfreeze and everything else with timelock; the order's hash on-chain. | §7.6. |
| `kyc-kyb-design.md` C4 | "Niara cannot move your funds", not "no one can freeze them". | Collateral and loan tokens whose issuers can freeze them are disclosed per token (§2.1, §2.6, §8). |
| `program-v2-spec.md` §2 (D1) | Multisig + on-chain timelock for upgrades and config, after the legal audit, before mainnet. | §7.6. Open there: G1 (timelock length) to G4 (immutability). |
| `program-v2-spec.md` §4, §15.3 (D3) | SPL delegation only to a compiled allowlist of Exchange, Register and SME settlement authorities. | The lending program is not on it; §1.2 proposes how a wallet drives the lending program instead. |
| `program-v2-spec.md` §15.4 | Card: native program-owned escrow; no real credit extension until the legal audit. | Loans are real credit extension: nothing is offered before the legal audit (§9.3). |
| `unified-account-design.md` F2, F7, F10 | Wallets: Solana first, EVM (Base) second, Tempo third. Base is USDC only (USDT on Base is not issuer-official). Order: legal audit → program audit → multisig/timelock → mainnet. | §1.6, §9.3. |
| Exchange design §1, §3.5, §3.8, §9.1 (`niara-exchange-solana/EXCHANGE-MULTICHAIN-DESIGN.md`) | Off-chain matching, atomic on-chain settlement; escrow for P2P; asset mints must have no freeze authority and only metadata extensions; "pause fast, resume slow". | §1.3, §2.4, §7.6. |
| `crypto-policy.md` | Post-quantum first for confidentiality; ES256 and Ed25519 signatures until the ecosystem moves; algorithm ids. | §7.7. |

---

## 1. Architecture

### 1.1 Recommendation: a separate Solana program, `niara_lending` (LD1)

| Criterion | Separate program `niara_lending` | Inside `niara_wallet` |
|---|---|---|
| **Audit scope** | The wallet program keeps its current scope (`program-v2-spec.md` §12). Lending gets its own audit, with lending and oracle specialists, and a small audit of the wallet's CPI glue (§1.2). | Every lending change re-opens the audit of the program that guards **every** user's funds. The wallet's parsers (WebAuthn, precompile, borsh actions) and lending maths share one blast radius. |
| **Upgrade risk** | Lending will change often (parameters, new collateral, curve). A lending upgrade cannot change wallet rules; a lending bug cannot reach wallet balances outside its escrow. Each program can get its own timelock length (§7.6, LD14) and the wallet can become immutable earlier (G4). | Every lending release is a wallet upgrade, under the wallet's timelock, with the wallet's users exposed to it whether they borrow or not. |
| **Multisig** | Lending risk parameters (LTVs, curve, oracle feeds) can sit with a different signer set and threshold from the wallet's config admin (relying parties, delegation allowlist). | One admin role over two very different powers. |
| **Account size and compute** | Loan, offer and pool accounts live in their own program; the wallet account layout does not grow. | Wallet accounts and instructions grow; the compute budget of `execute` is shared with lending maths. |
| **Cost** | One more program to deploy and audit. | No new program. |

The Exchange program (`niara_exchange`) is not the home either: its P2P escrow is a one-shot swap
(`open_deal` / `accept_deal`, Exchange design §3.5), while a loan lives for months (interest,
collateral changes, liquidation, maturity). The lending program **reuses** the Exchange's rules where
they fit: the mint extension allowlist and freeze-authority check (§2.4, §7.2), the fee mint (§5.4),
"pause fast, resume slow" (§7.6) and the timelocked config pattern.

### 1.2 How a Niara Wallet drives the lending program (LD2)

A Niara Wallet's funds are held by its wallet PDA, which can only sign through the wallet program.
The lending program accepts **any** signer as the owner of an offer or position: an ordinary
Ed25519 key (any Solana wallet) or the Niara wallet PDA signing through a CPI. Two ways to give the
wallet PDA that CPI:

- **(a) Recommended: a new wallet action `InvokeAllowlisted`.** The wallet program invokes a program
  from a **compiled, per-cluster allowlist** (the same pattern as `ApproveDelegation`'s compiled
  delegate list, `program-v2-spec.md` §4: no admin can extend it; a change is a program upgrade,
  behind the timelock), with the wallet PDA as signer. The passkey approves the exact instruction;
  the device decodes it with the lending IDL and shows it in words (readable approval, 4b in
  `hosted-connector-design.md` §7.2) and simulates it first (`program-v2-spec.md` §10). Wallet
  approvals (`required_approvals`) apply as for any action. The external owner key of the
  independent exit (`program-v2-spec.md` §5) can sign the same action, so a user can repay or close
  a position without Niara's web app.
- (b) SPL delegation to a lending vault authority. Delegation only lets the lending program **pull
  tokens**; it cannot show that the owner agreed to a loan's terms. The terms would have to be
  signed off-chain and trusted to an operator (the Exchange's trust assumption, Exchange design
  §3.6). Not recommended for loans, where a wrong term is a wrong debt.

Open within LD2: whether moving collateral into escrow counts against the wallet's daily allowance
(it stays the owner's, so the proposal is **no**), and whether lending principal to the pool or to a
P2P offer counts (it leaves the owner's control, so the proposal is **yes**).

### 1.3 P2P: how the Exchange engine matches loan offers (LD3)

The engine today pairs only `Equity` orders and refuses `credit` markets with `not_order_book_asset`
(`niara-exchange-engine/docs/decisions.md`, "Matching engine"). Loans need a new market type in the
engine and its schema (migrations applied by the founder, per the engine's README rules).

**Offers live on-chain, with their money in escrow.** Unlike the Exchange order book (SPL delegate,
Exchange design §3.5), a loan offer is an account of the lending program that holds what it
promises:

- a **lend offer** holds the lender's USDT or USDC in its vault, with the lender's limits: loan
  currency, accepted collateral mint(s), mode, term, **minimum rate**, amount, minimum fill, expiry,
  and, in term mode, the **minimum collateral per unit of principal**;
- a **borrow request** holds the borrower's collateral in its vault, with: loan currency, amount,
  mode, term, **maximum rate**, expiry, and in term mode the collateral per unit offered.

Either side can cancel at any time and get its deposit back with one signature; no Niara signature
is ever needed to cancel (custody stays with the user, as in the Exchange's deal escrow).

**Two ways to match, in two phases:**

1. **Offer board (phase 1, recommended first).** The engine indexes open lend offers and shows a
   borrower the compatible ones, best rate first, then oldest. The borrower **accepts** one
   directly: the acceptance is a transaction to the lending program, which checks every limit
   on-chain and creates the loan. No operator is in the path, so the operator does not need to be
   trusted (like `accept_deal`).
2. **Auto-match (phase 2, price mode).** A market is the tuple *(chain, loan mint, collateral mint,
   price mode, term bucket)*; the "price" is the annual rate in basis points. Lend offers are asks,
   borrow requests are bids; a bid crosses an ask when its maximum rate is at least the ask's
   minimum. Same engine rules as today: deterministic, rate-time priority, a fill at the **maker's**
   rate, self-match prevention (cancel newest), a minimum notional per market. The settlement worker
   calls `match_offers(lend, borrow, amount, rate)`. **The program re-checks everything on-chain**
   (same currency, collateral, mode and term; `lender.min_rate ≤ rate ≤ borrower.max_rate`; amount
   within both remainders and above both minimum fills; collateral enough for the protocol's
   maximum LTV at a fresh oracle price, §3), so the operator can only choose *which* compatible
   offers meet, never worse terms than either side set. This is stronger than the Exchange's
   off-chain intent trust (§3.6 there), because both limits are on-chain.

Term-mode loans carry a negotiated collateral ratio and date; they suit the board (phase 1) and a
named-counterparty offer (like the Exchange's deals), not the auto-match book.

**Partial fills.** One borrow request filled by several lenders becomes several loans, each with
its own escrow and the same collateral ratio (collateral moves in proportion to the principal
filled), so one lender's default claim never touches another lender's collateral.

### 1.4 Pool: accounts, shares, utilization, interest curve (LD4, LD11)

One pool per loan currency: a **USDT pool** and a **USDC pool**, never mixed.

| Account | Seeds (proposal) | Holds |
|---|---|---|
| `Pool` | `["pool", loan_mint]` | cash vault (token account owned by the pool PDA), `total_shares`, `total_debt_scaled`, `borrow_index` (u128, fixed point), `last_accrual_ts`, curve parameters, reserve factor, deposit cap, per-collateral borrow caps, `insurance_reserve`, `bad_debt`, paused flags |
| `PoolDeposit` | `["pool-dep", pool, owner]` | the lender's shares (non-transferable at launch, LD4) |
| `PoolPosition` | `["pool-pos", pool, owner, collateral_mint]` | collateral vault, collateral amount, scaled debt, legal-hold flag |
| `RiskConfig` | `["risk", collateral_mint]` | max LTV, liquidation threshold, penalty, close factor, oracle feed ids, caps (changed only through the timelock) |

- **Shares.** A deposit of `a` mints `a × total_shares / pool_value` shares (rounded down), where
  `pool_value = cash + debt − insurance_reserve − bad_debt`. A withdrawal burns shares for
  `shares × pool_value / total_shares` (shares rounded up for the amount asked). Withdrawals are
  limited by the cash in the vault: when most of the pool is lent out, a lender may have to wait
  for repayments. This is said in plain words before depositing (§8).
- **Utilization.** `U = debt / (cash + debt − insurance_reserve)`.
- **Interest curve (kinked), proposal.** Borrow rate `r(U) = base + slope1 × U / kink` for
  `U ≤ kink`, and `base + slope1 + slope2 × (U − kink) / (1 − kink)` above. Starting proposal:
  `kink = 80%`, `base = 1%`, `slope1 = 7%`, `slope2 = 60%` per year. Supply rate
  `= r(U) × U × (1 − reserve_factor)`. Above the kink the rate climbs fast, so borrowers repay and
  lenders get their cash back.
- **Accrual.** Each instruction that touches the pool first accrues:
  `borrow_index ← borrow_index × (1 + r(U) × Δt / year)`, with `Δt` in seconds since
  `last_accrual_ts` (simple within one step, compounding across steps). A position's debt is
  `scaled_debt × borrow_index`.
- **The pool is price mode only (LD4).** Term mode needs a lender who agreed to receive the
  collateral; pool lenders deposited dollars and did not.

### 1.5 P2P accounts

| Account | Seeds (proposal) | Holds |
|---|---|---|
| `LendOffer` / `BorrowRequest` | `["offer", owner, nonce]` | the limits of §1.3 and a vault |
| `Loan` | `["loan", loan_id]` | lender, borrower, loan mint, collateral mint, principal outstanding, rate (bps, fixed), start, maturity, grace end, mode, collateral vault and amount, interest paid, `terms_hash` (SHA-256 of the canonical terms document, §7.8), status, legal-hold flag and order hash |
| Repayment vault | owned by the `Loan` PDA | what the borrower repaid and the lender has not claimed yet |

**Repayment never depends on the counterparty's account (invariant I6, §7.1).** The borrower repays
into the loan's own vault; the lender claims from it. A lender whose token account is closed or
frozen cannot block a repayment and push the borrower into default.

### 1.6 Later: EVM (Base), per the wallet hierarchy (LD20)

Solana first (F2: primary wallet). Base comes second, as Solidity contracts with the same rules:

- **Loan currency: USDC only on Base** (F7: USDT on Base is not issuer-official).
- **Collateral on Base:** cbBTC (Coinbase lists Base among cbBTC's networks; the Base contract
  address was **not confirmed** here, NL3); Niara tokens from the `niara-contracts` factory. **No
  SOL on Base**: there is no native SOL there, and a bridged SOL adds a bridge's risk (excluded
  unless the founder decides otherwise).
- **Oracle:** Chainlink Data Feeds on Base, with Chainlink's **L2 Sequencer Uptime Feed** (Base
  mainnet `0xBCF85224fc0756B9Fa45aA7892530B47e10b6433`; the feed reads 0 when the sequencer is up
  and 1 when it is down, and Chainlink's example waits a grace period of 3600 s after it comes back)
  [S10]. Whether Base has a cbBTC/USD feed was **not confirmed** (NL4).
- **Matching:** the engine already settles on Base Sepolia with EIP-712 intents
  (`niara-exchange-engine/docs/decisions.md`); loan offers get their own EIP-712 type.
- **Admin:** Safe plus a timelock (as `unified-account-design.md` §12 plans for EVM).
- **No cross-chain loans** in any version: collateral and loan are on the same chain. Cross-chain
  collateral would need a bridge in the path of every liquidation.
- Tempo (third wallet) is out of scope until Base is live.

---

## 2. Collateral

### 2.1 Tokenized BTC on Solana: the options

On-chain facts: read by us from Solana mainnet with `getAccountInfo` (`jsonParsed`, finalized),
**2026-12-13, slots 481,076,118 to 481,076,160**. Supply is converted from base units (8 decimals).
"Plain account" means a system-owned account with no data: one key, or a scheme off-chain that the
chain cannot show (not an on-chain multisig). Pyth facts: §3.1.

| | **cbBTC** | **WBTC** ("BTC on Solana") | **tBTC** | **zBTC** | **LBTC** | **xBTC** |
|---|---|---|---|---|---|---|
| Issuer | Coinbase | WBTC (BitGo named as custodian partner) | Threshold Network (Threshold Labs) | Zeus Network | Lombard | OKX |
| Custody model (issuer's words) | backed 1:1 by BTC Coinbase holds; reserves in dedicated addresses [S1] | "backed 1:1 by Bitcoin in secure custody", "regulated custodians" [S2] | "no single entity can act alone on funds", rotating independent node operators [S3] | BTC address derived from the user's Solana key + Guardian keys via MPC; "without centralized custodians" [S4] | 14-member Security Consortium, 10 of 14 threshold; part of the BTC at Anchorage Digital Bank and Kraken; backing in a covered-call strategy since 17 Aug 2026 [S5] | 1:1 by assets under OKX custody [S6] |
| How it reaches Solana | Coinbase mints and redeems (send BTC from Coinbase → cbBTC) [S1] | listed as "native" on Solana by the issuer [S2] | Wormhole gateway (issuer's contracts table) [S3] | minted through Zeus's "APOLLO" portal [S4] | not stated (NL6) | withdrawn from OKX to the chain [S6] |
| Mint (Solana) | `cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij` [S1] | `5XZw2LKTyrfvfiskJ78AMpackRjPcyCif1WhUsPDuVqQ` [S2] | `6DNSN2BJsaPFdFFc1zP37kkeNe4Usc1Sqkzr9C9vPWcU` [S3] | `zBTCug3er3tLyffELcvDNrKkCymbPWysGcWihESYfLg` (only inside a swap link on the issuer's page, NL7) | `LBTCgU4b3wsFKsPwBn1rRZDx5DoFutM6RPiEt1TPDsY` [S5] | `CtzPWv73Sn1dMGVU3ZtLv9yWSyUAanBni19YWDaznnkn` [S6] |
| Token program | SPL Token | SPL Token | SPL Token | SPL Token | SPL Token | SPL Token |
| Supply on Solana (on-chain) | **3,619.83** | 104.83 | 17.88 | 43.78 | 39.69 | 282.62 |
| Mint authority (on-chain) | plain account | account owned by program `GTkcUn…` | PDA of the tBTC program `Gj93RR…` | address with no account (a PDA or an unfunded key) | **SPL multisig 1-of-2** | plain account |
| **Freeze authority (on-chain)** | **yes**: plain account `DSFAkP…` | **yes**: plain account `FUXC8W…` | **none** | **none** | **yes**: plain account `HzCyQq…` | **yes**: plain account `CjoV5B…` |
| Audits (issuer's list) | not confirmed (NL1) | a ChainSecurity "WBTC Solana" audit PDF is linked; its content was not read (NL5) | Least Authority, "Solana Smart Contracts (tBTC)", 29 Aug 2023 [S3] | Sec3 and Offside Labs, "Completed", no dates [S4] | "10 third-party audits with 6 leading firms"; none named for Solana [S5] | CertiK, MoveBit, MixBytes, Zellic, completed 19 May 2025; Solana not named [S6] |
| Proof of reserves | Coinbase PoR page [S1] | real-time monitor and custodian addresses [S2] | issuer's explorer [S3] | Chainlink PoR feed linked [S4] | Chainlink PoR + "Bascule Drawbridge" [S5] | on-chain PoR stated [S6] |
| Pyth feed listed (Hermes) | CBBTC/USD | WBTC/USD | TBTC/USD | ZBTC/USD | LBTC/USD | XBTC/USD |
| Pyth sponsored on Solana (§3.1) | **yes, fresh** | account exists but **26 days stale** | **no account** | yes, fresh, wider confidence | not read | not read |

**What a freeze authority means under D3.** D3 is about Niara: Niara never freezes on its own, and
the lending program has no such power (§7.6). A freeze authority held by a BTC token's **issuer**
is a different risk: the issuer can freeze the token account of the loan's escrow. Then nothing
moves: not the return to a borrower who repaid, not a liquidation, not a lender's claim on default.
That is not a breach of D3, but it must be disclosed per token (C4), and it is a lender's risk too
(a frozen escrow cannot be liquidated, so a price fall during a freeze becomes bad debt). tBTC and
zBTC have no freeze authority at all; for every collateral, a legal-order freeze is done by the
lending program's **legal hold** (§7.6), which works whether the mint can be frozen or not.

### 2.2 Recommendation: cbBTC (LD5)

**cbBTC is the BTC collateral at launch, in both modes.**

- **Liquidity decides liquidations.** A liquidator must be able to sell the collateral quickly.
  cbBTC's supply on Solana (3,619.83) is more than ten times the next one (xBTC, 282.62) and about
  80 to 200 times tBTC, LBTC and zBTC. Supply is only a proxy; DEX depth was not measured (NL8) and
  must be, before parameters are set.
- **A fresh, token-specific oracle.** Pyth's CBBTC/USD account on Solana is sponsored, fully
  verified and was 130 s old with a confidence of 0.040% of the price (§3.1). The token's own
  feed, not BTC/USD, is what catches a depeg.
- **Against it:** one custodian (Coinbase), and a freeze authority held by a plain account. Both
  are disclosed (§8). Coinbase's own pages returned HTTP 403 to our reader, so the custody facts
  above come from Coinbase's pages as shown in search results (NL1); they must be re-read before
  mainnet.

**The others, and why not now:**
- **tBTC and zBTC** fit the self-custody promise best (no freeze authority), but their Solana
  supplies are small (17.88 and 43.78), tBTC has no sponsored Pyth account on Solana and crosses
  Wormhole, and zBTC's confidence was about eight times cbBTC's. Candidates for **term mode only**,
  once liquidity grows (LD5).
- **WBTC** on Solana: 104.83 supply and a Pyth account that had not updated for 26 days. Not now.
- **LBTC**: the backing runs a yield strategy (covered calls since 17 Aug 2026, with "strategy
  risk" in the issuer's own risk list) and its Solana mint authority is a 1-of-2 multisig. Not a
  plain BTC exposure; not now.
- **xBTC**: single custodian like cbBTC, but smaller, both authorities plain accounts, and its
  Solana audit not named. Not now.

### 2.3 SOL

- Held in escrow as **wrapped SOL** (the native mint `So11111111111111111111111111111111111111112`,
  SPL Token, **no mint authority and no freeze authority**, read on-chain at slot 481,077,724), so
  every collateral is an SPL token account and no escrow holds raw lamports beyond rent.
- Pyth SOL/USD on Solana: sponsored, fully verified, 49 s old, confidence 0.019% (§3.1).
- SOL is more volatile than BTC, so its LTVs are lower (§3.3).
- Both modes.

### 2.4 Niara tokens (Exchange tokens)

**What they are.** Tokens issued natively through the Exchange (Equity, FixedIncome, Credit),
listed by Niara. The Exchange requires asset mints to have **no freeze authority** and only
metadata extensions (Exchange design §3.8), so: no transfer hook, no default-frozen accounts, no
permanent delegate. They move like any SPL token.

**Closed tokens (D5).** Every holder of a closed token must pass KYC. A loan moves the token twice:
into escrow (held by a program, not a person) and, on default, **to the lender**. The second move
creates a new holder. Until the Exchange's compliance layer exists (Exchange design §3.7:
default-frozen accounts and transfer hooks, today refused by its own allowlist), nothing on-chain
stops a closed token from reaching a lender who is not eligible. **Proposal: closed tokens are not
accepted as collateral until that layer exists**; afterwards, only in P2P offers whose lender holds
the issuer's eligibility attestation, checked by the program at acceptance (L34).

**Why price-based liquidation of a thinly traded token is dangerous:**
1. **No independent price.** There is no Pyth (or other) feed for a Niara token. The only price is
   the Niara Exchange's own trades, and Niara would be the oracle for tokens it lists: a conflict
   of interest.
2. **The price can be pushed.** In a thin book a few trades move the price. Self-trade prevention
   works per wallet only (engine rules), so two wallets of one person can trade with each other. An
   attacker raises the token's price, borrows the maximum stablecoins against it, and leaves; the
   loan is under-collateralized from the first second.
3. **Liquidation cannot sell.** Even with an honest price, a liquidator cannot sell a large amount
   of a thin token without crashing it. The liquidation bonus does not cover the slippage, nobody
   liquidates, and the loss becomes bad debt (for the pool: every lender's loss).
4. **Cascades.** One forced sale lowers the price, which makes the next position liquidatable.

**So: Niara tokens use term mode only, P2P only** (no pool). In term mode no oracle is consulted;
the lender looks at the token and the collateral ratio and decides. A public token could later
graduate to price mode only on criteria the founder sets (LD6): an independent oracle feed, a
minimum depth on more than one venue, and caps.

### 2.5 Which mode each collateral class may use (proposal, LD5 and LD6)

| Collateral | P2P, price mode | P2P, term mode | Pool (price mode only) |
|---|---|---|---|
| cbBTC | yes | yes | yes |
| SOL (wrapped) | yes | yes | yes |
| tBTC, zBTC | no | later (LD5) | no |
| WBTC, LBTC, xBTC | no | no | no |
| Niara public tokens | no (LD6) | yes | no |
| Niara closed tokens | no | after the compliance layer, eligible lenders only (L34) | no |

### 2.6 Loan currencies: USDT and USDC

Both mainnet mints are classic SPL Token mints with a **freeze authority** held by their issuers
(`unified-account-design.md` §10: USDT freeze authority = an SPL multisig 2-of-3; USDC's freeze
authority not inspected). Tether or Circle can freeze a loan's repayment vault, the pool's cash
vault or a user's account. The Exchange accepts this as a curated risk for currencies (Exchange
design §3.8); lending does the same, disclosed in plain words (§8). On devnet the test USDT is a
Token-2022 mint (`program-v2-spec.md` §15.7), so the program supports both token programs.

---

## 3. Price mode

### 3.1 Oracle: Pyth as the primary (LD7)

**How Pyth works on Solana** [S7]: prices are posted to **price update accounts** that any
instruction can read; anyone can post an update (fetched from Pyth's Hermes service) through the
Pyth receiver program; the Pyth Data Association **sponsors** updates for a subset of feeds on
shard 0, in PDAs derived from the feed id. Posting and verifying an update "currently requires
multiple transactions on Solana". Updates can be posted with **full** or **partial** verification.

**What we read on Solana mainnet** (sponsored shard-0 accounts, owned by the Pyth receiver program,
2026-12-13T16:35Z, slot 481,076,755; all "Full" verification):

| Feed | Age of the price | Confidence / price |
|---|---|---|
| BTC/USD | 6 s | 0.035% |
| CBBTC/USD | 130 s | 0.040% |
| WBTC/USD | **2,259,279 s (about 26 days)** | 0.083% |
| TBTC/USD | no account | — |
| ZBTC/USD | 130 s | 0.310% |
| SOL/USD | 49 s | 0.019% |
| USDC/USD | 26 s | 0.009% |
| USDT/USD | 3 s | 0.012% |

Two lessons: a sponsored account can be **minutes old** (so a liquidation posts its own fresh
update in the same transaction), and it can be **dead for weeks** (WBTC/USD, priced far from BTC/USD
that day), which only a staleness check catches.

**Data access.** Hermes's price endpoint answered **HTTP 401** without an API key on 2026-12-13
(its feed list answered without one). Posting fresh updates may therefore need a paid Pyth access
plan; terms and cost **not confirmed** (NL9). Pre-revenue rule F9: this is a paid component to
flag.

**Pyth's guidance used below** [S7, S8]: read prices with a maximum age (`get_price_no_older_than`;
the Solana example uses 30 s); integrators must enforce freshness themselves, and an attacker can
choose an older update that still passes a staleness limit; the confidence interval measures
publisher dispersion; "pause new activity that depends on the asset's price when confidence / price
exceeds a threshold"; use the lower bound against downward manipulation; the EMA price averages
about one hour.

**Secondary source (LD7).** A second provider would cross-check Pyth, never price alone. Chainlink
on Solana and Switchboard On-Demand were both considered; neither could be confirmed from its
official docs in this session (Chainlink's pages returned 404; Switchboard's docs host did not
resolve), NL10, NL11.

### 3.2 Price rules in the program

For every price-dependent instruction (open a loan, borrow more, withdraw collateral, liquidate):

1. **Right account.** The price update account is owned by the Pyth receiver, carries the feed id
   in `RiskConfig` for that mint, and has **Full** verification. Anything else fails.
2. **Fresh.** Publish time no older than **30 s** (proposal; Pyth's own example value).
3. **Never backwards.** The program stores the last publish time it accepted per feed and refuses an
   older one: this closes Pyth's "choose a historical update" attack.
4. **Confidence.** `conf / price ≤ 1%` to open, borrow or withdraw; `≤ 2%` to liquidate. Above that,
   those actions pause for that collateral until the interval narrows (Pyth's pause guidance).
   Repaying and adding collateral **never** need a price and never pause.
5. **Conservative values.** Collateral for opening, borrowing and withdrawing:
   `min(price − conf, ema_price − ema_conf)`. Collateral for liquidation: `price − conf` (the spot
   lower bound: a real crash must be liquidated without an hour's lag).
6. **Depeg circuit breakers.** If CBBTC/USD and BTC/USD differ by more than 2%, no new loans or
   withdrawals against cbBTC. If USDT/USD or USDC/USD is below 0.98, no new loans in that currency.
   Debt is always valued at **1 dollar per token** or more (never less: a depegged loan currency
   does not make a borrower look healthier).
7. **Stale feed.** No price-dependent action at all. The pool's interest keeps accruing; repaying and
   adding collateral stay open.

### 3.3 LTV, liquidation threshold and penalty (proposals, LD8)

`health = Σ(collateral value × liquidation threshold) / debt`. A position is liquidatable when
`health < 1`.

| Collateral | Max LTV at opening | Liquidation threshold | Penalty (to the liquidator) | Close factor |
|---|---|---|---|---|
| cbBTC | 60% | 75% | 5% | 50% |
| SOL | 50% | 65% | 7.5% | 50% |

The gap between the two LTVs is the borrower's cushion: with cbBTC at 60%, the price can fall by
20% before liquidation starts. These numbers must be checked against price history and measured
DEX depth before devnet (§9.2).

P2P price-mode loans use the same `RiskConfig` (both parties accept the protocol's parameters,
which are **stored in the loan at origination** and do not change for that loan, I4).

### 3.4 Partial liquidation

- A liquidator repays at most the **close factor** (50%) of the debt per call and receives
  collateral worth `repaid × (1 + penalty)`, at the liquidation price of §3.2.
- **Full liquidation** is allowed when `health < 0.95` or when the remaining debt or collateral is
  below a dust minimum.
- Every call must leave the position healthier or closed; a call that would leave less than the
  minimum position is refused (no dust farming).
- What is left of the collateral after the debt is paid always goes back to the borrower (minus
  nothing else).
- For a P2P loan, the repaid amount goes to the loan's repayment vault for the lender to claim.

### 3.5 Who may liquidate (LD9)

**Anyone (proposal).** Permissionless liquidation is what makes price mode safe: more liquidators,
faster liquidations, less bad debt. Niara runs a **backstop liquidator** with no special powers (the
same instruction as anyone). The liquidator receives collateral, so for cbBTC and SOL no
eligibility check is needed; closed tokens never use price mode (§2.5). Whether unknown liquidators
buying collateral at a discount raises legal issues is L28.

### 3.6 Bad debt in the pool

When a position's collateral is gone and debt remains:
1. The **insurance reserve** (filled by part of the reserve factor, §5.3) covers it first.
2. The rest is **written off** against the pool: `pool_value` falls, and every lender's share is
   worth less, in proportion to their shares. The program emits `BadDebtRecorded`.
3. Niara does not promise to cover losses. The deposit screen says so in plain words (§8).

---

## 4. Term mode

- **Maturity.** Chosen per loan: a term bucket (proposal: 7, 30, 90 or 180 days; at most 365) from
  the start, written into the loan.
- **No price, ever.** No oracle is read during a term loan: price falls cannot liquidate it.
  Collateral cannot be withdrawn early either (the lender priced the loan on that collateral).
- **Grace period.** Repayment is still accepted for a grace period after maturity (proposal: 3
  days), with late interest (proposal: the loan's rate plus 2% per year, for the late days only;
  legal limits are L26 and L28).
- **Early repayment.** Always allowed, with interest only for the days actually used and no
  penalty (proposal, LD10). Partial repayments are allowed and release collateral in proportion
  (proposal, LD10), so a borrower who repaid most of a loan does not lose all the collateral for
  the last part.
- **On default** (grace over, not fully repaid): the lender calls `claim_collateral` and receives
  **all the collateral still in escrow**, plus what was already repaid. The debt is extinguished:
  the borrower keeps the money borrowed and owes nothing more (non-recourse). This is LF3 as
  decided.
- **Legal risk to resolve first (L27).** The Civil Code makes **void** a clause that lets a pledge
  (or fiduciary) creditor keep the collateral if the debt is not paid at maturity
  (Código Civil art. 1.428; art. 1.365 for fiduciary ownership) [S12]. Term mode does exactly that.
  If counsel confirms the risk, the design keeps a **fallback variant ready (LD24)**: at default
  the collateral is valued (oracle at the default time, where a feed exists) and only the value of
  the debt goes to the lender, the rest back to the borrower. That variant needs an oracle, so for
  Niara tokens it would need a sale instead. It changes LF3, so it is the founder's decision after
  the legal answer.

---

## 5. Interest and fees

### 5.1 P2P: fixed rate per offer

- The rate (bps per year) is the lender's offer, accepted by the borrower (board) or the maker's
  rate (auto-match). It never changes for that loan.
- **Accrual on-chain:** simple interest per second on the principal outstanding,
  `interest = principal × rate_bps × Δt / (10,000 × 31,536,000)`, computed in u128 and **rounded up**
  (the borrower pays the rounding, never the lender). Repayments pay interest first, then
  principal.
- Every P2P loan has a maturity, in both modes. In price mode, a loan still unpaid at maturity
  (after the grace period) becomes **liquidatable regardless of its health**, so the lender is paid
  in dollars, not in collateral.

### 5.2 Pool: the curve of §1.4

Interest accrues into `borrow_index` on every touch; lenders earn through the share price.

### 5.3 Niara's fee (LD12)

- **P2P:** a share of the **interest** paid to the lender (proposal: 10%), never of the principal;
  the on-chain cap is a constant (proposal: 20%), like the Exchange's `MAX_FEE_BPS`.
- **Pool:** the **reserve factor** (proposal: 10% of interest), split between the insurance
  reserve (proposal: half) and Niara's treasury.
- **Currency:** the fee is paid in the loan's currency: USDT for USDT loans (preferred), USDC for
  USDC loans (accepted, LF4). Converting USDC fees to USDT is a treasury operation, not a user's.
- No origination fee and no liquidation fee to Niara at launch (proposal): simpler to explain.

---

## 6. Who may borrow and lend

The Wallet has no KYC (D1). Loans are credit, and the level of identification each role needs is a
**legal question (L29)**, not an assumption. The program is built to enforce whatever the answer
is: each role's minimum level is a `RiskConfig`/`Config` setting checked against the user's
**SAS attestation** (the same attestation Exchange, Register and SME read, `kyc-kyb-design.md` §5),
changed only through the timelock, with **no personal data on-chain**.

| Role | Level needed | Proposal while L29 is open |
|---|---|---|
| Borrower (P2P or pool) | **L29** | Gate ready; level from the legal answer |
| P2P lender | **L29** | Same |
| Pool lender | **L29** | Same |
| Liquidator | **L28, L29** | Permissionless for cbBTC and SOL (§3.5) |
| Lender receiving a closed token on default | at least the issuer's KYC (D5), **L34** | §2.4 |

**Minors (D4).** Proposal: a minor's account **cannot borrow**, in any mode, even with the guardian's
approval. Lending by a minor (pool deposit or P2P offer) is not proposed either until the legal
answer (L31). The program refuses any borrow from a wallet whose attestation marks a minor's
account.

**Agents.** Proposal: **agents cannot borrow by default** and cannot lend by default. The owner may
allow an agent only the **risk-reducing** actions: repay and add collateral (so an agent can save a
position from liquidation within its limits). Anything else needs the owner's passkey. L32.

---

## 7. Security

### 7.1 Escrow invariants (checked by tests and the invariant fuzzer, §9.1)

- **I1 Solvency.** Every vault holds at least what the program's accounts say it holds: for each
  loan, `collateral vault ≥ loan.collateral`; for each pool, `cash vault = recorded cash`.
- **I2 Closed list of exits.** Collateral leaves escrow only by: full repayment (to the borrower);
  withdrawal of the excess while healthy (price mode, to the borrower); liquidation (to the
  liquidator, bounded by §3.4, the rest to the borrower); default claim (term mode, to the lender,
  after maturity + grace). Nothing else.
- **I3 No admin exit.** No admin, operator or multisig instruction moves user funds. The legal hold
  (§7.6) only blocks.
- **I4 Terms are fixed.** Rate, maturity, mode, collateral ratio and the risk parameters stored at
  origination never change for an open loan.
- **I5 Pool accounting.** `total_shares × share price ≤ cash + debt − insurance_reserve − bad_debt`;
  share price never rises on a withdrawal or a deposit.
- **I6 No hostage accounts.** Repayment, liquidation and claims pay into program vaults; nobody's
  closed or frozen token account can block someone else's action.
- **I7 Cancel always works.** An open offer or request can always be cancelled by its owner and its
  deposit returned (except under a legal hold on that owner).

### 7.2 CPI and reentrancy rules

- Solana forbids **indirect reentrancy** (A → B → A fails with `ReentrancyNotAllowed`); direct self
  recursion is allowed; the instruction stack depth is 5, rising to 9 with SIMD-0268 [S13]. The
  deepest lending path is wallet → lending → token program.
- The lending program CPIs **only** into: SPL Token, Token-2022, the Associated Token Account
  program and the System program. It reads Pyth accounts; it does not CPI into Pyth. It never calls
  back into the wallet program.
- **State before transfers:** every instruction updates its accounts, then moves tokens.
- Account checks as the Exchange's checklist (Exchange design §3.8): typed accounts, `has_one`,
  seeds with stored bumps, owner and mint checks on every token account, token program matched to
  the mint, no `init_if_needed`, closed accounts zeroed.
- **Mint policy reused from the Exchange:** collateral and loan mints must pass the extension
  allowlist (only metadata extensions; `PermanentDelegate`, `TransferFeeConfig`, `TransferHook`,
  `DefaultAccountState`, `Pausable`, `NonTransferable`, confidential transfers, `MintCloseAuthority`
  refused) at listing in `RiskConfig` and again at each use. Freeze authority is allowed only for the
  named mints of §2 (disclosed), as the Exchange allows it for currencies.

### 7.3 Rounding

Always against the party acting, never against the pool or the counterparty: debt and interest
round **up**; shares minted round **down**; shares burned round **up**; collateral released rounds
**down**; collateral seized in a liquidation rounds **down**. u128 intermediates, checked
arithmetic, no `unwrap` on user values, a property test for each rule.

### 7.4 Oracle attacks

| Attack | Defence |
|---|---|
| Old but valid update chosen on purpose | monotonic publish time per feed (§3.2 rule 3) |
| Stale feed (WBTC/USD case) | 30 s maximum age; no price-dependent action without a fresh price |
| Wide or manipulated quotes | confidence limits; lower bound for collateral; EMA for opening |
| Depeg of the collateral or loan token | token-specific feeds and the cross-checks of §3.2 rule 6 |
| Wrong feed or forged account | owner = Pyth receiver, feed id from `RiskConfig`, Full verification |
| Thin-market manipulation | no price mode for Niara tokens (§2.4); caps per collateral |
| Feed change by an insider | `RiskConfig` feed ids change only through the timelock (§7.6) |

### 7.5 Griefing

- **Dust offers** flooding the board or book: minimum amounts per market, rent paid by the poster.
- **Cancel just before a match:** offers hold their money in escrow, so a match either succeeds
  atomically or fails cleanly.
- **Tiny liquidations** farming the penalty: minimum liquidation size and the rule of §3.4.
- **Blocking repayment:** impossible by I6.
- **Opening many positions to bloat the pool:** borrow caps per collateral, minimum position.
- **Front-running a borrower's top-up** with a liquidation: inherent to public chains; the UI warns
  early (health levels, §8) so borrowers act before the threshold.

### 7.6 Admin: multisig, timelock, legal-order freeze, pause

**Multisig.** Squads v4 on Solana (already used for the Register's admin keys,
`niara-register-solana/docs/admin-keys.md`), Safe on EVM. Members and threshold are G2; proposal
for lending: at least 3 of 5 hardware keys, separate from the wallet's config admin (LD14).

**Timelock (on-chain, queue → execute, cancellable, never shortened).** Proposals (LD14, within
G1): risk parameters, oracle feeds, caps, fee rates, allowlisted collateral: **7 days**; program
upgrades: **14 days**, longer than any parameter change, because an upgrade can change everything.
Lowering a liquidation threshold applies to **new** loans only (I4), so a queued change can never
liquidate an open position.

**Legal-order freeze (C1), the "legal hold".**
- `set_legal_hold(position or loan or offer, order_hash)`: the multisig, **no timelock**. It records
  the order's hash on-chain (C1) and emits `LegalHoldSet`.
- **Effect (proposal, L32):** the held party's own rights stop: no collateral withdrawal, no new
  borrowing, no cancellation refund, no claim of repayments or surplus. Money due to the held party
  stays in program vaults. **Third parties' rights continue:** a P2P lender is still repaid and can
  still liquidate or claim at default; pool lenders still withdraw; liquidations of a held borrower
  still happen, and the surplus stays held in escrow.
- `release_legal_hold`: queued through the **timelock** (C1), then executed.
- No other path: the hold never moves funds to Niara or anyone else. The audit checks that the
  no-timelock path can only set a hold (as C1 requires of the freeze).

**Emergency pause of new risk (LD13).** "Pause fast, resume slow" (Exchange design §9.1): a pause
that stops **only new risk** (new offers, new loans, new borrowing, new pool deposits) without
timelock, and a resume through the timelock. It can **never** stop repaying, adding collateral,
cancelling one's own offers, withdrawing one's own healthy excess, withdrawing from the pool, or
claiming. Because C1 says "every other admin action with timelock", a no-timelock pause is an
**exception the founder must approve** (LD13); the alternative is to pause through the timelock
too, which is useless in an incident.

### 7.7 Post-quantum rule (`docs/crypto-policy.md`)

- **Signatures** on loans (passkey ES256, Solana Ed25519, the operator's Ed25519) are class S: a
  future quantum computer could forge them from then on, but not reveal past data. They follow the
  ecosystem's migration (crypto policy §4).
- **Anything confidential kept beyond a session** (the canonical terms document if it holds personal
  data, KYC-linked records, notifications) is class C-long: encrypted with the hybrid PQ KEM of the
  policy (X-Wing + AES-256-GCM), never classical-only, with algorithm ids registered in crypto policy
  §5. Nothing personal goes on-chain: the chain holds the terms **hash**, not the terms.
- **Signatures Niara will own** (e.g. an operator's attestation of a match, if one is ever signed)
  plan the hybrid ML-DSA-65 + Ed25519 of the policy.
- New server stores for lending follow the policy's inventory: listed in crypto policy §3 with
  their retention before they ship.

### 7.8 Events and the Niara Register

**Program events** (Anchor `emit!`): `OfferPosted`, `OfferCancelled`, `LoanOriginated`
(with `terms_hash`), `Repaid`, `CollateralAdded`, `CollateralWithdrawn`, `Liquidated`,
`Defaulted`, `CollateralClaimed`, `PoolDeposited`, `PoolWithdrawn`, `BadDebtRecorded`,
`LegalHoldSet`, `LegalHoldReleaseQueued`, `LegalHoldReleased`, `ChangeQueued`, `ChangeExecuted`,
`Paused`, `Resumed`.

**In the Register (proposal, LD17):**
- The **canonical terms document** of each loan (parties' wallet addresses, amounts, rate, dates,
  mode, collateral, the plain-words risk text both saw) is built deterministically; its SHA-256 is
  stored in the `Loan` account at origination. The Register's indexer ingests `LoanOriginated` and
  the closing event (`Repaid`, `Liquidated` or `CollateralClaimed`) and can issue the parties a W3C
  Verifiable Credential over those on-chain records (as the Register does for its own records,
  `unified-account-design.md` §2), the same path the Exchange uses for listing events (Exchange
  design §4.1).
- **Legal holds:** the order's hash (C1) is on-chain with the hold.
- Optionally, each party may also register the terms document itself with Register v3
  (commit-reveal); one more signature, so off by default.

---

## 8. UX: borrowing and lending in plain words (EN and PT)

Rules: every risk is said **before** the passkey prompt, in words a first-time user understands,
with the user's own numbers in them (the real product only; the `/loans` page today has no numbers
at all). The passkey screen shows the same terms (readable approval). English first, Portuguese by
the `niara_lang` cookie (the ecosystem language rule, `app/src/lib/lang.ts`).

### 8.1 Borrow

| Step | EN | PT |
|---|---|---|
| 1. Start | **Borrow dollars** — Lock some of your crypto and receive USDT or USDC. You get it back when you repay. | **Pegar emprestado** — Deixe parte das suas criptomoedas travada e receba USDT ou USDC. Você recebe de volta quando pagar. |
| 2. Where from | **From the pool** — available now, the rate changes over time. **From a person** — choose an offer; the rate is fixed. | **Do fundo** — disponível agora, a taxa muda com o tempo. **De uma pessoa** — escolha uma oferta; a taxa é fixa. |
| 3. Kind of loan | **Price-protected** — If the price of what you locked falls too much, part of it is sold to repay the loan. **Fixed date** — Price does not matter during the loan, but if you don't repay by the date, the lender keeps everything you locked. | **Protegido por preço** — Se o preço do que você travou cair demais, uma parte é vendida para pagar o empréstimo. **Data fixa** — O preço não importa durante o empréstimo, mas se você não pagar até a data, quem emprestou fica com tudo o que você travou. |
| 4. Amounts | You lock **[amount]**. You receive **[amount]**. You repay **[amount]** by **[date]** (or interest that changes, for the pool). | Você trava **[valor]**. Você recebe **[valor]**. Você paga **[valor]** até **[data]** (ou juros que mudam, no fundo). |
| 5a. Risk, price-protected | **If [asset] falls below [price], part of it will be sold to repay the loan, with a [x]% penalty. You lose that part.** You can avoid it by adding more [asset] or repaying some of the loan before that. | **Se o [ativo] cair abaixo de [preço], parte dele será vendida para pagar o empréstimo, com multa de [x]%. Você perde essa parte.** Para evitar, trave mais [ativo] ou pague parte do empréstimo antes disso. |
| 5b. Risk, fixed date | **If you don't repay [amount] by [date] (you have [n] more days after that), the lender keeps all [amount] of [asset] you locked, even if it is worth more than the loan.** You keep the dollars you received. | **Se você não pagar [valor] até [data] (há mais [n] dias de tolerância), quem emprestou fica com todo o [valor] de [ativo] que você travou, mesmo que valha mais que o empréstimo.** Você fica com os dólares que recebeu. |
| 5c. Who can freeze | Niara cannot move your locked [asset]. [Issuer] can freeze [token] tokens anywhere, including in this loan. | A Niara não pode mover o [ativo] travado. A [emissora] pode congelar tokens [token] em qualquer lugar, inclusive neste empréstimo. |
| 6. Confirm | I understand I can lose what I lock. **[Approve with passkey]** | Entendo que posso perder o que travar. **[Aprovar com a passkey]** |
| 7. Loan card | Health: **Safe** / **Watch** / **At risk** / **Being liquidated**. Buttons: Repay · Add collateral. | Situação: **Seguro** / **Atenção** / **Em risco** / **Em liquidação**. Botões: Pagar · Travar mais. |

### 8.2 Lend

| Step | EN | PT |
|---|---|---|
| 1. Start | **Lend dollars** — Earn interest on your USDT or USDC. | **Emprestar dólares** — Ganhe juros sobre seus USDT ou USDC. |
| 2a. Pool | Your money joins a pool lent to many people. **You may not be able to withdraw at once when most of the pool is lent out. If a borrower's collateral is not enough, the loss is shared by everyone in the pool, including you. Niara does not cover losses.** | Seu dinheiro entra num fundo emprestado a muitas pessoas. **Talvez você não consiga sacar na hora quando a maior parte do fundo estiver emprestada. Se a garantia de alguém não bastar, o prejuízo é dividido entre todos do fundo, inclusive você. A Niara não cobre prejuízos.** |
| 2b. Offer, price-protected | You lend at **[rate]** a year until **[date]**. If the borrower's collateral loses value, it is sold to repay you; in a fast crash you can still lose part of your money. | Você empresta a **[taxa]** ao ano até **[data]**. Se a garantia perder valor, ela é vendida para pagar você; numa queda muito rápida, você ainda pode perder parte do dinheiro. |
| 2c. Offer, fixed date | **If the borrower doesn't repay, you receive the collateral, not your dollars. It may be worth less than you lent, and you may not be able to sell it quickly.** | **Se a pessoa não pagar, você recebe a garantia, não os seus dólares. Ela pode valer menos do que você emprestou, e talvez você não consiga vendê-la rápido.** |
| 3. Confirm | I understand I can lose part or all of what I lend. **[Approve with passkey]** | Entendo que posso perder parte ou tudo o que emprestar. **[Aprovar com a passkey]** |

### 8.3 Warnings before liquidation (LD23)

The Wallet has no email or phone (D1), so warnings need a channel the user chose: in-app banners on
every visit, and optional Web Push. Health levels: **Watch** below a health of 1.25, **At risk**
below 1.10 (proposals).

---

## 9. Tests, audit and gates

### 9.1 Tests

| Layer | What |
|---|---|
| Program unit (Rust) | interest maths against a reference implementation (property tests over rates, amounts and times, including years); each rounding rule of §7.3; the curve; health; close factor and penalty; grace and maturity boundaries |
| Program integration (LiteSVM, as the wallet's tests) | every instruction's success and failure paths; CPI from `niara_wallet` through `InvokeAllowlisted`; both token programs; mint policy refusals |
| Invariant fuzzer | random instruction sequences (deposits, borrows, price moves, liquidations, holds, pauses, time jumps) checking I1 to I7 after each step (the Exchange's invariant fuzzer is the model) |
| Oracle | stale, older-than-last, partial verification, wrong owner, wrong feed id, wide confidence, depeg cross-checks; a mock Pyth receiver on the local validator |
| Adversarial | wash-trade price push on a Niara token (to show why it is excluded), dust griefing, frozen counterparty accounts (I6), liquidation front-running |
| Legal hold | a hold never moves funds; release cannot run before the timelock; third-party rights continue |
| Engine | loan book: rate-time priority, maker's rate, self-match, minimum notional, partial fills, restart and restore (as the engine's existing tests) |
| App | unit tests for the copy (EN/PT keys equal), e2e in Chromium, Firefox and WebKit for both flows, the risk texts and the passkey's readable terms |
| Economics | liquidation simulations over historical BTC and SOL price paths and measured DEX depth, to set §3.3 |

### 9.2 Before devnet

- LD1 to LD9, LD11 to LD14 decided.
- A program specification (accounts, seeds, instructions, errors, events) written in the style of
  `program-v2-spec.md` §15.6 and reviewed.
- Unit, integration and invariant tests green on a local validator with a mock oracle.
- Whether Pyth feeds exist on devnet: **not confirmed** (NL12); if not, devnet uses a Niara-run mock
  oracle **that the UI labels as a test price**.
- The `/loans` page stays "under construction" until then.

### 9.3 Before mainnet

In the order of F10, plus what lending adds:
1. **Legal opinion** answering L24 to L39. Nothing is offered before it (as the card waits for it,
   `program-v2-spec.md` §15.4).
2. **External program audit** of `niara_lending`, the wallet's `InvokeAllowlisted` glue and the
   engine's loan book, by a firm with lending and oracle experience, plus an economic review of the
   parameters.
3. **Multisig and timelock** live for the lending program (§7.6), with the legal-hold drill of
   `kyc-kyb-design.md` KP14.
4. Pyth data access confirmed (NL9), a backstop liquidator and monitoring running, low caps at
   launch, a bug bounty, an incident runbook.
5. cbBTC facts re-read from Coinbase's own pages (NL1) and DEX depth measured (NL8).
6. The crypto-policy items of §7.7 done.

---

## 10. Open decisions (LD1 to LD24)

| # | Decision | Proposal |
|---|---|---|
| LD1 | Where the lending code lives | Separate program `niara_lending` (§1.1) |
| LD2 | How a Niara Wallet signs for lending; what counts against allowances | Wallet action `InvokeAllowlisted` with a compiled allowlist; collateral moves do not count, principal sent does (§1.2) |
| LD3 | P2P matching | Phase 1 offer board with direct acceptance; phase 2 auto-match for price mode (§1.3) |
| LD4 | Pool scope | Price mode only; non-transferable shares at launch (§1.4) |
| LD5 | BTC token | cbBTC at launch in both modes; tBTC and zBTC later, term mode only, on a supply threshold (§2.2) |
| LD6 | Niara tokens | Term mode and P2P only; criteria to ever allow price mode (§2.4) |
| LD7 | Oracles | Pyth primary with the rules of §3.2; second provider to choose for cross-checks (§3.1) |
| LD8 | Risk parameters | Table of §3.3, checked by the simulations of §9.1 |
| LD9 | Liquidators | Permissionless, plus a Niara backstop without privileges (§3.5) |
| LD10 | Term mode details | Buckets 7/30/90/180 days (max 365), 3-day grace, late interest rate + 2%, free early repayment, proportional release on partial repayment (§4) |
| LD11 | Pool curve | Kink 80%, base 1%, slope1 7%, slope2 60% (§1.4) |
| LD12 | Niara fee | 10% of interest (cap 20%) in P2P; reserve factor 10% in the pool, half to insurance; no origination or liquidation fee (§5.3) |
| LD13 | Emergency pause without timelock (an exception to C1) | Allow, for new risk only, with resume through the timelock (§7.6) |
| LD14 | Lending multisig and timelocks | 3-of-5 hardware keys, separate from the wallet admin; 7 days for parameters, 14 for upgrades (§7.6; within G1, G2) |
| LD15 | Legal-hold effects | Held party's rights stop; third parties' continue; surplus stays held (§7.6, L32) |
| LD16 | Stablecoin depeg policy | Debt valued at ≥ 1 dollar per token; new loans in a currency below 0.98 pause (§3.2) |
| LD17 | Register | Terms hash on-chain; Register indexer issues credentials from events; party self-registration optional (§7.8) |
| LD18 | Minors | No borrowing; no lending until L31 (§6) |
| LD19 | Agents | No borrowing or lending by default; owner may allow repay and add collateral only (§6) |
| LD20 | Base | After Solana mainnet; USDC only; cbBTC and Niara tokens; Chainlink + sequencer feed; no SOL (§1.6) |
| LD21 | D3 vs the Exchange's no-freeze-authority rule for Niara tokens (N37 of `kyc-kyb-design.md`) | For lending, irrelevant: the legal hold works without a mint freeze authority (§2.1, §7.6). The Exchange-wide question stays N37 |
| LD22 | Partial fills | One loan per lender, collateral in proportion (§1.3) |
| LD23 | Warning channel before liquidation | In-app banners plus optional Web Push; health levels 1.25 and 1.10 (§8.3) |
| LD24 | Fallback for term-mode default if art. 1.428 applies | Collateral valued at default, only the debt's value to the lender (§4); changes LF3, so only after L27 |

---

## 11. Legal questions for the legal report (L24 to L39)

These continue the list of `docs/kyc-kyb-design.md` §13.2 (L1 to L23) and go to the same legal
audit. Where a rule is cited, its text was read on the official site (Appendix B); where it is not,
the question does not assume it exists.

| # | Question |
|---|---|
| L24 | **Lending activity.** Is matching loans between users (P2P) an activity that needs authorization in Brazil, for example as a *sociedade de empréstimo entre pessoas* (SEP)? The SEP was created by Res. CMN 4.656/2018; the BCB's consolidated text indicates that the resolution was later revoked and replaced (Res. CMN 5.050/2022 is cited for this), which we could not confirm (NL13). Which rule applies today, and does it apply when the loans are in stablecoins with crypto collateral and Niara never holds the funds? |
| L25 | **The pool.** Are pool deposits a *captação* that only financial institutions may do, or a collective investment (fund, *contrato de investimento coletivo*) under the CVM? Are pool shares securities, transferable or not? |
| L26 | **Interest limits.** Decreto 22.626/1933 (Lei de Usura) art. 1 forbids interest above twice the legal rate in any contract; Lei 14.905/2024 art. 3 lists obligations it no longer applies to (between legal entities; credit instruments or securities; financial institutions and other BCB-authorised institutions; financial and capital markets) [S11]. Does the cap apply to P2P loans between individuals on Niara? To pool loans? And Código Civil art. 591 presumes interest in a loan for economic purposes, at the legal rate of art. 406 when none is agreed (as amended by Lei 14.905/2024): is a stablecoin loan a *mútuo* of fungible things (art. 586)? |
| L27 | **Term mode and the *pacto comissório*.** Código Civil art. 1.428 makes void a clause that lets a pledge, antichresis or mortgage creditor keep the collateral if the debt is not paid at maturity; art. 1.365 does the same for fiduciary ownership [S12]. Is LF3's term mode (the lender keeps the collateral on default) void under these rules? Would a valuation at default with the excess returned (LD24) be valid? Does it matter that the collateral is a crypto token held by a program and not by the creditor? |
| L28 | **Liquidation.** Is an automatic, out-of-court sale of collateral by anyone (permissionless liquidators) at a discount valid, and is the penalty a *cláusula penal* limited by Código Civil art. 412 (not above the principal obligation) and art. 413 (equitable reduction) [S12]? Late interest in the grace period: what limits apply? Are liquidators unregistered intermediaries? |
| L29 | **Identification per role.** Which level (P0 to P3 of `kyc-kyb-design.md` §5) does each role need: borrower, P2P lender, pool lender, liquidator? Can the Wallet stay without KYC (D1) when it holds loan positions, given that the lending program checks an attestation? |
| L30 | **Consumer law and disclosures.** Is the borrower a consumer and Niara a supplier (CDC)? Which disclosures are required before contracting (total cost, schedule, risks), in what form, and is the plain-words text of §8 enough? |
| L31 | **Minors.** May a minor of 8 to 17 (D4) borrow, deposit in the pool or make P2P offers, with or without the guardian's consent? Our proposal is no borrowing at all. |
| L32 | **Legal hold on a loan.** Under Lei 13.810 (and other orders), when the borrower's assets are frozen, may the lender still be repaid, liquidate or claim the collateral (third-party rights), and what happens to the surplus? The reverse when the lender is the frozen party. Is LD15 acceptable? |
| L33 | **Agents.** May an AI agent acting within limits a user set on-chain enter, repay or add to a loan on the user's behalf (mandate), and who is liable? Our proposal is no borrowing or lending by agents (LD19). |
| L34 | **Collateral that is a security or a closed token.** When a Niara token changes hands on default, is that a transfer of a security that needs the issuer's or a registrar's involvement? For closed tokens (D5), who must identify the lender who receives them, and before when? |
| L35 | **Issuer freezes.** Who is liable when an issuer (Coinbase for cbBTC, Tether, Circle) freezes a loan's escrow, so that a repayment, liquidation or claim cannot happen? Is disclosure (C4) enough? |
| L36 | **Tax.** Does IOF on credit operations apply, and who would collect it when Niara does not hold the funds? Income tax on interest received by lenders: who withholds or reports? Crypto-transaction reporting duties to Receita Federal for loans? (No rule is assumed here.) |
| L37 | **Credit records.** Are loan and default records credit information under the *cadastro positivo* rules, and may or must Niara report them? LGPD basis for keeping loan records tied to an attestation. |
| L38 | **Other countries.** Offering loans to residents of the US, the EU and Argentina: licensing (for example US state lending licenses), consumer-credit rules, and whether geographic limits are needed at launch. |
| L39 | **Advertising.** Can the app show a "Loans" area and say what the product will do (the `/loans` page) before any authorization, and with which wording? (The page today offers nothing and shows no numbers.) |

---

## Appendix A: NOT CONFIRMED register

| # | Item | How to check |
|---|---|---|
| NL1 | cbBTC custody, mint/redeem rules, freeze or blocklist terms, audits: coinbase.com/cbbtc, its proof-of-reserves page and the help pages returned HTTP 403 to our reader; their content was seen only through search results | Read coinbase.com/cbbtc, coinbase.com/cbbtc/proof-of-reserves and Coinbase's terms in a browser; ask Coinbase who holds `DSFAkP…` and under what policy it is used |
| NL2 | BiT Global's role in WBTC custody (not named on wbtc.network) | wbtc.network/about; BitGo announcements |
| NL3 | cbBTC contract address on Base | coinbase.com/cbbtc |
| NL4 | Chainlink feeds on Base for cbBTC/USD and USDC/USD (names, heartbeat, deviation) | docs.chain.link feed addresses page for Base |
| NL5 | Content of the WBTC Solana audit by ChainSecurity (PDF linked from wbtc.network, not text-readable here) | Open the PDF |
| NL6 | How LBTC reaches Solana (native or bridged) and its Solana audits | docs.lombard.finance Solana SDK pages and audits page |
| NL7 | zBTC's Solana mint address as an official statement (seen only inside a swap link), Guardian count, freeze powers | docs.zeusnetwork.xyz (redirects to GitBook) |
| NL8 | DEX depth for cbBTC, SOL and the other BTC tokens on Solana | Measure quotes for large sizes on the main Solana DEXes before setting §3.3 |
| NL9 | Pyth data access: whether posting fresh updates needs a paid plan or API key (Hermes price endpoint answered 401 without one), and its terms and cost | docs.pyth.network pricing and access pages; Pyth Data Association |
| NL10 | Chainlink Data Feeds on Solana mainnet: availability, addresses, read method (docs pages returned 404) | docs.chain.link Solana section |
| NL11 | Switchboard On-Demand on Solana: parameters (`max_stale_slots`, `min_samples` and variance), who configures a feed (docs host did not resolve; only the crate's docs.rs pages were seen) | Switchboard's official docs and the `switchboard-on-demand` crate docs |
| NL12 | Pyth sponsored feeds on Solana devnet | Read the shard-0 PDAs on devnet |
| NL13 | Res. CMN 5.050/2022 and the current status of Res. CMN 4.656/2018 for SEPs (BCB search pages need JavaScript) | normativos.bcb.gov.br in a browser |
| NL14 | Threshold's November 2026 tBTC bridge pause post-mortem and "exit-only" notice (headlines only) | threshold.network blog |
| NL15 | Full vs partial Pyth verification: the security trade-off (deferred by the docs to the Rust SDK) | Pyth Solana receiver SDK docs |

---

## Appendix B: Sources

On-chain reads (Solana mainnet, `api.mainnet-beta.solana.com`, `getAccountInfo` / `getMultipleAccountsInfo`,
finalized, 2026-12-13): mints of §2.1 (slots 481,076,118 to 481,076,160), their authorities, the
wrapped SOL mint (slot 481,077,724), and the Pyth shard-0 price accounts derived from the push-oracle
program `pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT` (slot 481,076,755). Pyth feed names and ids from
Hermes `GET /v2/price_feeds` (official Pyth API).

- [S1] Coinbase, cbBTC: https://www.coinbase.com/cbbtc ; proof of reserves: https://www.coinbase.com/cbbtc/proof-of-reserves ; help: https://help.coinbase.com/en/coinbase/trading-and-funding/sending-or-receiving-cryptocurrency/coinbase-wrapped-btc (content seen through search results only, NL1)
- [S2] WBTC: https://wbtc.network/ ; https://wbtc.network/transparency ; https://wbtc.network/faq
- [S3] Threshold: https://docs.threshold.network/ ; contract addresses: https://docs.threshold.network/contract-addresses/tbtc.md ; audits: https://docs.threshold.network/resources/security-audits.md
- [S4] Zeus Network: https://zeusnetwork.xyz/ ; https://zeusnetwork.xyz/zbtc
- [S5] Lombard: https://docs.lombard.finance/learn/security ; https://docs.lombard.finance/learn/products/assets
- [S6] OKX: https://www.okx.com/xbtc ; https://www.okx.com/pt-br/x-rwa
- [S7] Pyth, Solana integration: https://docs.pyth.network/price-feeds/use-real-time-data/solana
- [S8] Pyth, best practices: https://docs.pyth.network/price-feeds/best-practices ; price data: https://docs.pyth.network/pro/understanding-price-data
- [S9] Pyth Hermes API: https://hermes.pyth.network/v2/price_feeds
- [S10] Chainlink, L2 Sequencer Uptime Feeds: https://docs.chain.link/data-feeds/l2-sequencer-feeds
- [S11] Decreto 22.626/1933: https://www.planalto.gov.br/ccivil_03/decreto/d22626.htm ; Lei 14.905/2024: https://www.planalto.gov.br/ccivil_03/_ato2023-2026/2024/lei/l14905.htm
- [S12] Código Civil (Lei 10.406/2002), compiled text, arts. 412, 413, 586, 587, 591, 1.365, 1.428: https://www.planalto.gov.br/ccivil_03/leis/2002/l10406compilada.htm
- [S13] Solana, cross-program invocation and execution: https://solana.com/docs/core/cpi ; https://solana.com/docs/core/cpi/cpi-execution ; deeper CPI nesting (SIMD-0268): https://solana.com/upgrades/cpi-nesting-depth
- [S14] Res. CMN 4.656/2018 (BCB normativos): https://normativos.bcb.gov.br/Lists/Normativos/Attachments/50579/Res_4656_v8_P.pdf (status, NL13)
