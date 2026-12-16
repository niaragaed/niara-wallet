# Niara Loans (Empréstimos): design (2026-12-13; second pass 2026-12-14; third pass 2026-12-16)

Status: **L0c design, TESTNET ONLY.** Nothing here is built: there is no lending program, no EVM
lending contract, no engine code and no loan in the app (the `/loans` page only says the product is
under construction). This document proposes; the founder decides the open decisions (§10, LD1 to
LD52). The legal questions (§11, L24 to L43, which continue the list in `docs/kyc-kyb-design.md`
§13.2) belong to the legal report only: the design does not weigh them (LF6).

External facts come from official sources and are cited (Appendix B). On-chain facts were read by us
from Solana mainnet and devnet on 2026-12-13 and 2026-12-14, from Ethereum mainnet (Aave) on
2026-12-14, and from Base, Robinhood Chain, HyperEVM and Tempo mainnets and testnets on 2026-12-16
(blocks and times in Appendix B). Anything that could not be confirmed from an official source says
**not confirmed** and is listed in Appendix A. Numbers in this document that are not cited (LTVs,
rates, spreads, limits, delays) are **proposals**, not facts, and each one is an open decision.

**What the third pass (2026-12-16) changed.** The founder's decisions of 2026-12-16 are recorded as
LF13 to LF22 (§0.1). New: three loan types (§1.0), the per-chain architecture with one Solana
program and one EVM contract set (§1.6), Niara-direct lending from the treasury (§1.7), P2P direct
loans between people who know each other with a 0.5% fee (§1.8), the assets of each chain with
official addresses and testnet availability (§2.8), oracles per chain with a free testnet path
(§3.1.6), the interest accrual rule for early repayment and overdue loans with worked examples
(§5.5), and NCR ratings for HYPE and XAUT0 (§2.7.7). Rewritten to follow the decisions: the NCR has
no caps any more (§2.7.3: SOL moves from A to AA), timelocks and unpause (§7.6), minors and agents
(§6), fees (§5.3) and the decision list (§10). Superseded: the open P2P book matched by the Exchange
engine (§1.3) is no longer a launch venue (LF22); it stays described as a possible later venue
(LD39).

**What the second pass (2026-12-14) changed.** The founder's decisions of 2026-12-14 are recorded
as LF6 to LF12 (§0.1). New: the Niara Collateral Rating (§2.7), the rate formula with today's
benchmark (§5.1), the oracle design for testnet and mainnet (§3.1) and the fee assets (§5.4).
Rewritten to follow the decisions: isolated markets instead of one pool per currency (§1.4), term
mode (§4), price rules (§3.2), risk parameters (§3.3), roles (§6), pause (§7.6) and the decision
list (§10). Corrected: Pyth does **not** sponsor CBBTC/USD or BTC/USD on Solana (the first pass read
fresh accounts and took them for sponsored ones, §3.1.1).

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
10. Decisions (LD1 to LD52)
11. Legal questions for the legal report only (L24 to L43)

Where to find the third pass's subjects: loan types §1.0; chains §1.6; Niara-direct §1.7; P2P
direct §1.8; NCR without caps §2.7.3 and §2.7.7; assets per chain §2.8; oracles per chain §3.1.6;
interest accrual §5.5; open decisions §10.
- Appendix A: NOT CONFIRMED register
- Appendix B: Sources

---

## 0. Inputs

### 0.1 Founder decisions for Loans (fixed, not re-argued)

Decided 2026-12-13 (LF1 to LF5), 2026-12-14 (LF6 to LF12) and 2026-12-16 (LF13 to LF22). Where a
later decision changes an earlier one, the earlier row says so.

| # | Decision |
|---|---|
| LF1 | **Two venues.** P2P: a lender offers, a borrower accepts; matched by the Niara Exchange engine. Pool: lenders deposit, borrowers draw. (Since 2026-12-14 the pool is a set of isolated markets, LF9.) *Since 2026-12-16 the venues are the three loan types of LF22; P2P is between people who know each other, not an open book matched by the engine.* |
| LF2 | **Collateral:** BTC, SOL and Niara's tokenized investment products (Exchange tokens). (Since 2026-12-14: of good provenance only, LF12. Since 2026-12-16: also HYPE and XAUT where native or official, LF19.) |
| LF3 | **Liquidation chosen per loan:** price-based (oracle, LTV, liquidation) or term-based (no price liquidation during the term). *The 2026-12-13 rule "at maturity an unpaid loan gives the collateral to the lender" is replaced by LF10.* |
| LF4 | **Loans in USDT and USDC only.** *The fee part ("USDT preferred, USDC accepted") is replaced by LF11.* |
| LF5 | **Collateral sits in native on-chain escrow.** Niara never freezes funds on its own (D3). A freeze on a legal order follows C1: the multisig freezes without timelock; unfreezing and every other admin action go through the timelock (on mainnet; timelock lengths pending founder confirmation, LF7). |
| LF6 | **Decentralized, with Aave as the benchmark.** The design does not weigh the Civil Code or any other law; the legal questions L24 to L43 stay only in the legal report (§11). |
| LF7 | **Pause without timelock.** The pause of new risk needs no timelock (LD13, decided). For mainnet, the timelock itself (which actions, how long) is **pending founder confirmation** of the founder's timelock note. *Lengths and unpause decided by LF15.* |
| LF8 | **Oracles:** the free on-chain path on testnet; the paid low-latency API on mainnet (§3.1). *The mainnet tier is settled at the audit phase, LF14.* |
| LF9 | **Interest** = a USD risk-free benchmark (SOFR, Fed Funds or the 3-month T-bill) + a risk spread set by the collateral's rating, in **isolated markets** (Morpho-style, one market per collateral/loan pair), + a **utilization curve per market** (§1.4, §5.1). |
| LF10 | **Term mode at an unpaid maturity:** the lender receives collateral worth the debt plus the penalty; the excess returns to the borrower (§4). |
| LF11 | **Niara's fees** are accepted in **USDT (always first priority)** or XAUT, USDC, BTC, SOL, HYPE, EURC (§5.4). |
| LF12 | **P2P + pool; price or term mode chosen per loan; loans in USDT and USDC only; collateral BTC, SOL and Niara tokenized products of good provenance only** (good provenance is measured by the rating, §2.7). |
| LF13 | **Proposals accepted (2026-12-16):** cbBTC starts at **BBB**; pool markets for cbBTC open once its measured depth reaches the threshold (`D2` ≥ $2M at 2% price impact, which makes it A, §2.7.7). |
| LF14 | **Pyth mainnet tier settled at the audit phase.** Before that, Niara asks Pyth whether a lending program's liquidations and settlements are "non-display" use (NL16). |
| LF15 | **Mainnet timelocks: 1 day for parameters, 7 days for upgrades. Unpause without timelock** (§7.6). |
| LF16 | **Agents never take a loan on their own.** The Nia-Orb explains and proposes; the user approves with the passkey (§6). |
| LF17 | **Minors cannot borrow. They may lend only with the guardian's approval** (§6). |
| LF18 | **No BB cap and no hard caps for Niara tokenized products.** Each product's grade comes only from its own risk scorecard; history, liquidity and oracle quality stay scoring factors, not caps (§2.7.3). |
| LF19 | **HYPE and XAUT accepted, as collateral and as fee assets,** on the chains where they exist natively or officially: HYPE on Hyperliquid; XAUT/XAUT0 where Tether or its official infrastructure issues it; each with its freeze and mint authority disclosed (§2.8). |
| LF20 | **Interest accrues only until the debt is repaid** (a 4-month loan repaid in month 3 pays 3 months of interest). **After an unpaid maturity it keeps accruing until repayment or settlement** (§5.5). |
| LF21 | **Multichain: Solana, Base, Robinhood Chain, Hyperliquid (HyperEVM) and Tempo.** Users connect the Niara Wallet or any wallet of the ecosystem compatibility list (§1.6). |
| LF22 | **Three loan types, all smart contracts with collateral:** (1) Aave-style liquidity pools in isolated markets; (2) Niara lends directly from its treasury; (3) P2P between users who know each other, at a rate they agree freely, with a **0.5% Niara fee on the principal** (who pays it: **pending founder answer**, LD43) (§1.0). |

### 0.2 Earlier decisions this design must respect

| Source | Decision | What it means here |
|---|---|---|
| `kyc-kyb-design.md` D1 | The Wallet has no KYC; Exchange, Register and SME open accounts in at most 10 minutes. | Lending does not require it either: every role is permissionless (LF6, LD38); the program keeps an attestation gate, off at launch (§6). |
| `kyc-kyb-design.md` D3 | Niara never freezes on its own; only on an order from a body with legal power. | The lending program has no admin path that moves, seizes or holds user funds, except the C1 legal hold (§7.6). |
| `kyc-kyb-design.md` D4 | Minors from 8, under a guardian at P2. | Decided by LF17: minors' accounts cannot borrow; they lend only with the guardian's approval (§6, LD18). |
| `kyc-kyb-design.md` D5 | Closed tokens: every holder goes through KYC. | A closed token that changes hands at default must land with an eligible holder; closed tokens are not eligible as collateral until that check exists (§2.4, §2.5, §6). |
| `kyc-kyb-design.md` C1 | Freeze by the multisig without timelock; unfreeze and everything else with timelock; the order's hash on-chain. | §7.6. |
| `kyc-kyb-design.md` C4 | "Niara cannot move your funds", not "no one can freeze them". | Collateral and loan tokens whose issuers can freeze them are disclosed per token (§2.1, §2.6, §8). |
| `program-v2-spec.md` §2 (D1) | Multisig + on-chain timelock for upgrades and config, after the legal audit, before mainnet. | §7.6. Open there: G1 (timelock length) to G4 (immutability). |
| `program-v2-spec.md` §4, §15.3 (D3) | SPL delegation only to a compiled allowlist of Exchange, Register and SME settlement authorities. | The lending program is not on it; §1.2 proposes how a wallet drives the lending program instead. |
| `program-v2-spec.md` §15.4 | Card: native program-owned escrow; no real credit extension until the legal audit. | Loans are real credit extension: nothing is offered before the legal audit (§9.3). |
| `unified-account-design.md` F2, F7, F10 | Wallets: Solana first, EVM (Base by default; the same address on Base, Robinhood Chain and HyperEVM) second, Tempo third. Base is USDC only (USDT on Base is not issuer-official). Order: legal audit → program audit → multisig/timelock → mainnet. | §1.6, §2.8, §9.3. The chain facts of its §4 (read 2026-12-05) were re-read here on 2026-12-16. |
| Exchange design §1, §3.5, §3.8, §9.1 (`niara-exchange-solana/EXCHANGE-MULTICHAIN-DESIGN.md`) | Off-chain matching, atomic on-chain settlement; escrow for P2P; asset mints must have no freeze authority and only metadata extensions; "pause fast, resume slow". | §1.3, §2.4, §7.6. |
| `crypto-policy.md` | Post-quantum first for confidentiality; ES256 and Ed25519 signatures until the ecosystem moves; algorithm ids. | §7.7. |

---

## 1. Architecture

### 1.0 Three loan types (LF22)

Every loan of every type is a smart contract with collateral in escrow: the Solana program
`niara_lending` or the EVM contract set (§1.6). The three types share the collateral rating and its
parameters (§2.7), the price rules (§3.2), liquidation (§3.4), term-mode settlement (§4), the
interest accrual rule (§5.5), the legal hold and the pause (§7.6). They differ in who lends and how
the rate is set.

| | (1) Pool: isolated markets | (2) Niara-direct | (3) P2P direct |
|---|---|---|---|
| Who lends | many depositors in one market (one loan currency, one collateral) | Niara's treasury, under the treasury multisig | one user the borrower knows |
| How the parties meet | the borrower draws from the market | the app shows Niara's offer next to the pool's | the lender invites the borrower (link, QR or contact), §1.8 |
| Rate | variable: benchmark + rating spread + utilization curve (§5.1) | fixed at origination, from the same formula, never below the pool's rate for the pair (§1.7) | fixed, agreed freely by the two, inside on-chain sanity bounds (§1.8) |
| Maturity | none in price mode; a maturity for term-mode positions (§1.4) | always a maturity | always a maturity |
| Modes (price or term) | both; term-mode debt capped per market (LD35) | both | both |
| Collateral (minimum grade, §2.7.4) | A | as P2P: BBB for price mode, BB for term mode | BBB for price mode, BB for term mode |
| Niara's income | the market's reserve factor (§5.3) | the interest | 0.5% of the principal (§5.3; payer pending, LD43) |
| Who bears a loss beyond the collateral | the market's insurance reserve, then that market's lenders | Niara's treasury | the lender |
| Accounts (Solana) | `Market`, `MarketDeposit`, `MarketPosition` (§1.4) | `Loan` with the treasury vault as lender (§1.5, §1.7) | `Loan` (§1.5) with an invite (§1.8) |

The open P2P venue of the first two passes (an offer board and an auto-matching book run by the
Exchange engine, §1.3) is not one of the three types. It is kept below as a possible later venue
(LD39), because the program accounts it needs are the same as P2P direct's.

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

### 1.3 Open P2P book matched by the Exchange engine (LD3; deferred by LF22, LD39)

> **Not a launch venue since 2026-12-16.** LF22 makes P2P a loan between people who know each other
> (§1.8). This section stays as the design of a possible later open venue (LD39). Its on-chain
> rules (offers with their money in escrow, every limit re-checked by the program, cancel always
> works, partial fills as separate loans) also hold for P2P direct.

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

### 1.4 Pool: isolated markets, shares, utilization (LF9, LF12; LD4, LD11, LD35)

**One market per (loan mint, collateral mint) pair**, as Morpho does [S21]: a USDT/cbBTC market, a
USDC/cbBTC market, a USDT/SOL market, and so on. A lender deposits into one market, and only the
borrowers of that market, against that one collateral, can draw the money. A loss in one market
never reaches the lenders of another (the first pass had one pool per loan currency, where a bad
collateral hurt every lender). Each loan in a market chooses price mode or term mode (LF12, §4).

Morpho fixes a market's loan token, collateral token, oracle, interest model and liquidation LTV
for the market's lifetime [S21]. Niara fixes the market's **identity** (loan mint and collateral
mint) the same way; the oracle source, the curve and the rating-driven parameters can change,
because the rating review must be able to act (§2.7.6), but a change **never lowers the
liquidation threshold of an open position** (I4).

| Account | Seeds (proposal) | Holds |
|---|---|---|
| `Market` | `["market", loan_mint, collateral_mint]` | cash vault (token account owned by the market PDA), `total_shares`, scaled debt (price mode and term mode), `borrow_index` (u128, fixed point), `last_accrual_ts`, curve parameters (§5.1), reserve factor, `insurance_reserve`, `bad_debt`, term-mode debt and its cap, paused flags |
| `MarketDeposit` | `["mkt-dep", market, owner]` | the lender's shares (non-transferable at launch, LD4) |
| `MarketPosition` | `["mkt-pos", market, owner, nonce]` | collateral vault and amount, scaled debt, mode; for term mode the maturity and grace end; the max LTV, liquidation threshold and bonus in force at the position's last debt increase; legal-hold flag |
| `RiskConfig` | `["risk", collateral_mint]` | the collateral's NCR grade, score, review date and report hash (§2.7); max LTV, liquidation threshold, liquidation bonus, close factor; stress values `M1` and `M_T` per term bucket; oracle source ids; supply cap and debt ceiling |
| `BenchmarkRate` | `["benchmark"]` | the benchmark rate, its source id, effective date and posting time (§5.1) |

- **Shares.** A deposit of `a` mints `a × total_shares / market_value` shares (rounded down), where
  `market_value = cash + debt − insurance_reserve − bad_debt`. A withdrawal burns shares for
  `shares × market_value / total_shares` (shares rounded up for the amount asked). Withdrawals are
  limited by the cash in the vault: when most of the market is lent out, a lender may have to wait
  for repayments. This is said in plain words before depositing (§8).
- **Utilization (per market).** `U = debt / (cash + debt − insurance_reserve)`.
- **Interest (per market).** The borrow rate is the benchmark plus the collateral's NCR spread plus
  the market's utilization curve (§5.1). Supply rate `= r(U) × U × (1 − reserve_factor)`.
- **Accrual.** Each instruction that touches the market first accrues:
  `borrow_index ← borrow_index × (1 + r(U) × Δt / year)`, with `Δt` in seconds since
  `last_accrual_ts` (simple within one step, compounding across steps). A position's debt is
  `scaled_debt × borrow_index`.
- **Term mode in a market (LD35, proposal).** Allowed per loan (LF12), at the term-mode LTV of
  §2.7.5, with a variable rate like any position in the market. Term-mode debt in a market is
  capped at **30% of the market's deposits** (proposal), so lenders' withdrawals do not wait on
  long terms. At an unpaid maturity the market is the lender and settles by a maturity
  liquidation (§4): the market is paid in dollars, the borrower gets the excess back.
- **Exposure limits per collateral, not per market.** The supply cap and the debt ceiling of the
  collateral's grade (§2.7.5) count every market, every P2P loan and every Niara-direct loan that
  uses that collateral on that chain. They limit how much Niara's protocol lends against a token;
  they never cap the token's grade (LF18).

### 1.5 P2P accounts

| Account | Seeds (proposal) | Holds |
|---|---|---|
| `LendOffer` / `BorrowRequest` | `["offer", owner, nonce]` | the limits of §1.3 and a vault; for P2P direct also the invitee address or the invite public key, and the invite's expiry (§1.8) |
| `Loan` | `["loan", loan_id]` | lender, lender kind (`User` or `Treasury`, §1.7), borrower, loan mint, collateral mint, principal outstanding, rate (bps, fixed), start, maturity, grace end, mode, collateral vault and amount, interest paid, origination fee paid and by whom (§5.3), `terms_hash` (SHA-256 of the canonical terms document, §7.8), status, legal-hold flag and order hash |
| `TreasuryLender` (§1.7) | `["treasury"]` | the treasury vault per loan mint, the lending allocation, the exposure limits, the offer key, totals lent per collateral and per borrower |
| Repayment vault | owned by the `Loan` PDA | what the borrower repaid and the lender has not claimed yet |

**Repayment never depends on the counterparty's account (invariant I6, §7.1).** The borrower repays
into the loan's own vault; the lender claims from it. A lender whose token account is closed or
frozen cannot block a repayment and push the borrower into default.

### 1.6 Multichain: one Solana program and one EVM contract set (LF21; LD20, LD40 to LD42)

#### 1.6.1 Code: two implementations, five chains

- **Solana:** the program `niara_lending` (§1.1), on devnet first, then mainnet.
- **EVM:** one Solidity contract set, the **same bytecode** on Base, Robinhood Chain, HyperEVM and
  Tempo, kept in `niara-contracts` next to the Exchange's EVM contracts, which already reuse one
  Solidity set on these four chains (Exchange design §4, §9.9). Proposed contracts: `LendingCore`
  (markets, positions, loans, liquidation, settlement), `RiskRegistry` (the `RiskConfig` of §1.4
  per collateral), `OracleAdapter` (§3.1.6), `BenchmarkRate` (§5.1), `TreasuryLender` (§1.7), a
  timelock and a Safe (§7.6). Same rules, invariants I1 to I7 (§7.1) and event names as on Solana.
- **Differences are configuration, not forks.** What differs per chain (oracle sources, the L2
  sequencer check, HyperEVM's oracle precompile, Tempo's TIP-20 role checks, gas limits) is chosen
  by constructor flags of the one contract set; the audit covers every flag that a deployment uses.
- **Same addresses.** Deployed with CREATE2 from one salt, so the contracts have one address on
  every EVM chain where the CREATE2 factory exists (Tempo's deploy guide covers choosing an address
  with CREATE2 [S34]). A user then checks one address, not four.
- **Ratings per chain.** A token's NCR is per contract on its chain: cbBTC on Solana and cbBTC on
  Base are two ratings, because their authorities, depth and oracles differ (§2.7.7, §2.8).

#### 1.6.2 The five chains

Chain ids, gas tokens and stacks from `unified-account-design.md` §4.1, re-read on 2026-12-16
(`eth_chainId` on every RPC, blocks in Appendix B); the rest from each chain's docs.

| | Solana | Base | Robinhood Chain | HyperEVM | Tempo |
|---|---|---|---|---|---|
| Mainnet / testnet | mainnet-beta / devnet | 8453 / 84532 (Base Sepolia) | 4663 / 46630 | 999 / 998 | 4217 / 42431 (Moderato) |
| Gas | SOL | ETH | ETH | HYPE | none: fees in USD stablecoins [S34] |
| Ordering and finality | slots, leader schedule | L2 with one sequencer: Chainlink publishes an L2 Sequencer Uptime Feed [S10, S30] | Arbitrum Nitro L2: sub-second soft confirmation by the sequencer, posted to Ethereum within minutes, Ethereum finality about 13 minutes after posting; first come, first served, no priority-fee auction [S33] | HyperBFT, no sequencer; small blocks every 1 s (3M gas), big blocks every minute (30M gas) [S32] | its own chain and validators [S34] |
| What matters for lending | §1.1 to §1.5 | sequencer check before any price-dependent action (§3.1.6) | the sequencer **excludes "any transaction associated with a sanctioned address"** [S33]: a liquidation of such a borrower's position could be excluded too; no sequencer uptime feed listed for Robinhood in Chainlink's directory (NL25) | a liquidation must fit a 3M-gas small block; deployment needs big blocks (Exchange design §9.9); HYPE's oracle leans on Hyperliquid's own market (§3.1.6) | tokens are TIP-20 precompiles with issuer roles: pause, burn from blocked senders, and `burnAt` from any address that is not protocol custody, which includes a lending contract (§2.8.5) |
| Launch status (v1) | loans in USDT and USDC | loans in USDC | **contracts deployed, no market opens**: no issuer-official USDT or USDC on Robinhood (§2.8, LD41) | loans in USDC (and USDT0 if LD40 accepts it) | loans only in USDT0, and only if LD40 accepts it; collateral: Niara tokens only (§2.8) |

#### 1.6.3 Wallets (LF21)

- **Any signer.** The program and the contracts accept any account as borrower, lender or
  liquidator: a Niara Wallet or any wallet of the ecosystem compatibility list (today the wallets
  of `unified-account-design.md` §4.3; that list still marks most per-chain support as unverified,
  so a wallet that cannot add a chain cannot use Loans there).
- **Niara Wallet.** On Solana through `InvokeAllowlisted` (§1.2). On Base, Robinhood and HyperEVM
  the Niara account is a Safe controlled by passkeys (`unified-account-design.md` §3), which calls
  the lending contracts in a Safe transaction the passkey approves; on Tempo, a Tempo account with
  its native P256/WebAuthn signature (`unified-account-design.md` §6). In both, the device decodes
  the call and shows the terms in words before the passkey prompt (readable approval).
- **Other wallets.** They sign ordinary transactions. Offers and invites use EIP-712 typed data on
  EVM, so the wallet shows named fields instead of raw bytes; the app shows the same terms in plain
  words first (§8), because only the Niara Wallet guarantees the readable approval.

#### 1.6.4 Collateral and loan on the same chain in v1, and why (LD20)

Every loan has its collateral and its loan currency on **one chain**. The reasons:

1. **Liquidation is one atomic transaction.** Reading the price, repaying the debt and moving the
   collateral happen in one state machine. With collateral on another chain, every liquidation
   waits for a message while the price keeps falling, and the wait becomes bad debt.
2. **No bridge in the trust path.** A bridge or messaging failure (exploit, halt, wrong
   configuration) cannot strand collateral or forge a repayment, and "Niara cannot move your funds"
   stays checkable on one chain.
3. **One oracle and one finality model per loan.** No mismatch between chains; for example a
   message from Robinhood Chain to Ethereum waits for a 7-day challenge period [S33].
4. **A smaller audit**, and the benchmark does the same: Aave runs separate markets per chain.
5. **Users can still move money.** After borrowing, a user can move the loan currency to another
   chain on their own, for example USDC with Circle's CCTP between Solana (domain 5), Base
   (domain 6) and HyperEVM (domain 19) [S36]. That is outside the loan's contracts and does not
   touch the collateral.

#### 1.6.5 What cross-chain loans would need later (LD42)

- **A messaging layer, rated like an oracle.** Candidates: Chainlink CCIP (listed by Tempo
  [S34]), LayerZero (which carries USDT0 and XAUT0, [S26]), Wormhole; CCTP moves USDC but carries
  no loan state. Each brings its own verifier set; the question for each is who could forge a
  message, and that becomes a factor of the loan's risk.
- **Liquidation on the collateral chain alone.** The collateral chain must be able to liquidate
  with its own oracle, without waiting for the loan chain; so it keeps a copy of the debt, updated
  by messages, and values it conservatively (debt plus the most interest that can accrue during the
  longest message delay).
- **Release only by proof.** Collateral leaves escrow only on a verified message that the debt was
  repaid on the loan chain, sent after the source chain's finality.
- **Wider parameters.** The liquidation threshold and max LTV get a buffer for the price move
  during the message delay, as the testnet heartbeat buffer does (§3.1.3).
- **A halt freezes collateral.** If the messaging layer stops, collateral cannot be released or
  liquidated until it resumes; this cannot be engineered away, only disclosed.
- **Costs and audit:** a messaging fee on every action; an audit of the integration and an economic
  review of the delay buffers.
- **Proposal:** not before the single-chain deployments have run on mainnet for six months.

### 1.7 Niara-direct lending from the treasury (LF22; LD44 to LD46)

**Custody under the multisig.**
- The money Niara lends sits in a **treasury vault** per chain and loan currency, owned by the
  lending program or contract (`TreasuryLender`), never by an operator's key. Only the **treasury
  multisig** funds the vault or takes unlent cash back to Niara's treasury (Squads on Solana, Safe on
  EVM; signers and threshold G2; proposal: 3 of 5 hardware keys, separate from the lending admin
  multisig of §7.6). Taking Niara's own unlent cash back needs no timelock; raising the allocation
  or loosening a limit goes through the parameter timelock (1 day, LF15).
- An **offer key** (a hot key, rotated by the multisig) can only post and cancel Niara-direct offers
  within the on-chain limits below. Repayments, interest and settlement proceeds go only to the
  treasury vault. A stolen offer key can at worst make loans within the limits, at the formula rate,
  to borrowers who lock collateral.
- Each loan is a `Loan` with lender kind `Treasury` and the treasury vault as lender; every rule of
  a P2P loan applies unchanged (I1 to I7).

**Exposure limits (on-chain, proposal).** `A` = the lending allocation the treasury multisig sets
per chain, from treasury money not needed for operations (pre-revenue rule F9).

| Limit | Value |
|---|---|
| Total Niara-direct principal outstanding | ≤ `A` |
| Per borrower address | ≤ 2% of `A` |
| Per collateral graded AAA to A | ≤ 25% of `A`, and ≤ 50% of the collateral's debt ceiling (§2.7.5) |
| Per collateral graded BBB | ≤ 10% of `A`, and ≤ 50% of the debt ceiling |
| Per collateral graded BB (term mode only) | ≤ 5% of `A`, and ≤ 50% of the debt ceiling |
| Term-mode loans | ≤ 50% of the Niara-direct book |
| Per Niara tokenized product used as collateral | ≤ 5% of `A`, whatever its grade |

The last row is a limit on **Niara's own book**, for a conflict of interest (Niara would be lending
against a product it lists); it does not touch the product's grade or what pools and other lenders
may do (LF18). It is an open decision (LD45).

**How the rate follows the formula.** Fixed at origination:

`r_direct = max(B + S(grade) + curve(U_T), r_pool)`

- `B`, `S` and `curve` are those of §5.1; `U_T` = Niara-direct principal outstanding on that chain
  divided by `A` (the treasury's own utilization), so Niara's rate rises as its book fills, as a
  market's does;
- `r_pool` = the current borrow rate of the pool market for the same loan currency and collateral on
  that chain, where one exists. The floor means **Niara never undercuts its own pool lenders**.
- Examples with today's benchmark (3.97%, §5.1): USDC against cbBTC on Solana (BBB, no pool market
  yet) at `U_T` = 50%: 3.97% + 3.50% + 1.11% = **8.58%**. USDT against SOL (AA): the formula at
  `U_T` = 20% gives 5.91%, below the pool's 7.14% at 75% utilization, so the rate is **7.14%**.

**Conflict-of-interest rules toward pool lenders (proposal, LD46).**
1. **Same rules.** Niara-direct loans use the same ratings, `RiskConfig`, oracle, liquidation,
   settlement and accrual as everyone; no parameter exists only for the treasury.
2. **No undercutting:** the floor `r_pool` above.
3. **No steering.** The app lists the pool and Niara's offer for the same collateral side by side,
   cheapest first, and never preselects Niara's; the Nia-Orb proposes in the same order (§6).
4. **Information barrier on ratings.** The treasury neither deposits into nor withdraws from a pool
   market while a rating review of its collateral is open, nor in the 24 hours before a downgrade is
   published. The risk function that scores the NCR does not report to whoever runs the treasury
   book. A rating decision on a collateral where Niara-direct exposure exceeds 10% of `A` needs a
   second reviewer, named in the rating report (§2.7.6).
5. **No priority.** Niara's backstop liquidator works by health, lowest first, whoever the lender is.
   A Niara-direct loss is the treasury's alone and is never written off against a pool. Treasury
   deposits in a pool wait in the same withdrawal queue as anyone's.
6. **Room for pools.** Niara-direct uses at most half of a collateral's debt ceiling (table above).
7. **Public book.** Niara-direct loans are on-chain (`Loan` accounts with lender kind `Treasury`); a
   public dashboard sums them per collateral and chain.

### 1.8 P2P direct: loans between people who know each other (LF22; LD43, LD47, LD48)

**Invite flow (proposal, LD48).**
1. **The lender sets the terms:** chain, loan currency, amount, rate, term, mode, accepted collateral
   and, in term mode, the collateral per unit of principal (price mode uses the protocol's max LTV;
   a lender may ask for more collateral, never less), and an expiry (proposal: at most 7 days).
2. **The app posts a `LendOffer`** with the principal (and the fee if the lender pays it, LD43) in
   escrow, bound to one borrower in one of two ways:
   - **by address:** the lender enters or picks the borrower's address (for example from the
     device-local contacts of W6); only that address can accept;
   - **by invite key:** the app makes a one-time key pair, stores the public key in the offer and
     puts the private key in the invite link or QR code, after the `#` so it never reaches a server.
     Acceptance must carry a signature by the invite key over (offer, borrower address, chain id),
     so a copy of the acceptance cannot be replayed by another address. Whoever holds the link can
     accept: the app says so, and the lender can cancel at any time (I7).
   The lender sends the link by any channel; inside Niara, through the contacts' end-to-end
   encrypted channel (W7), so no server stores it in clear.
3. **The borrower opens the invite,** sees the terms and the reference rate in plain words (§8),
   locks the collateral and accepts in one transaction, which checks every limit and creates the
   `Loan`. Declining leaves nothing on-chain.
4. **Other terms:** the borrower asks the lender for a new offer; there is no on-chain negotiation in
   v1 (proposal). One offer makes one loan; no partial fills.

**A rate agreed freely, inside sanity bounds (LD47, proposal).**
- **On-chain:** 0% ≤ rate ≤ 60% per year, a compiled constant like the Exchange's `MAX_FEE_BPS`
  (a change is an upgrade, behind the 7-day timelock).
- **In the app:** next to the agreed rate, the reference rate `B + S(grade)` (§5.2). Below `B` (the
  lender earns less than the risk-free rate) or above twice the reference, both sides see a warning
  and confirm again. A 0% loan between family members is allowed; the app notes that Niara's fee
  still applies.
- Whether any legal limit on interest applies is a question for the legal report only (L26).

**The 0.5% fee (LF22).** `fee = ceil(principal × 50 / 10,000)` in the loan currency, paid to
Niara's treasury in the acceptance transaction and recorded in the `Loan` (50 USDT on a 10,000 USDT
loan). **Who pays is pending (LD43).** The two mechanics the program can support:
- **Borrower pays:** the borrower receives `principal − fee` and owes the full principal. The app
  shows the effective rate including the fee.
- **Lender pays:** the lender escrows `principal + fee`; the borrower receives the full principal.

Proposal: the fee is not refunded on early repayment (it is a charge on the principal, not
interest), and P2P direct carries no other Niara fee: the second pass's 10% share of interest
(LD12) is replaced for this type.

**Collateral and liquidation: the same as the other types.** Eligibility by grade (§2.7.4);
parameters of the grade stored in the loan at origination (I4); price-mode liquidation by anyone
(§3.4, §3.5); term-mode settlement at maturity (§4); interest by §5.5. Knowing each other changes
who meets whom and the rate, never the collateral rules.

**Minors (LF17).** A minor's account may post a P2P direct lend offer only with the guardian's
approval, and never borrows (§6).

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
| In Pyth's sponsored list for Solana mainnet (2026-12-14, §3.1.1) | **no** (the account was fresh when read: others push it) | no (account **26 days stale**) | no (**no account**) | no (account fresh when read, wider confidence) | **yes** | no |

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
- **A token-specific oracle.** Pyth publishes a CBBTC/USD feed; the token's own feed, not BTC/USD,
  is what catches a depeg. *Correction (2026-12-14):* the first pass called the Solana account
  "sponsored"; it is **not** in Pyth's sponsored list (§3.1.1). It was fresh when read (130 s on
  2026-12-13, 219 s on 2026-12-14) only because someone else pushes it. On mainnet this does not
  matter, because the paid API delivers a fresh signed price in each transaction (§3.1.4); on
  testnet the mirror of §3.1.2 handles it.
- **Its rating** starts at **BBB** (decided, LF13) and becomes A once measured depth reaches $2
  million at 2% price impact (§2.7.7, NL8). Until then cbBTC is a collateral for P2P direct and
  Niara-direct loans only; its pool markets open at A (§2.5). The same applies per chain: cbBTC on
  Base is rated on its own (§2.8).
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
- Pyth SOL/USD on Solana: in the sponsored list (1-minute heartbeat, 0.5% deviation), fully
  verified; 49 s old on 2026-12-13 and 12 s old on 2026-12-14 (§3.1.1). Chainlink also publishes
  SOL/USD on Solana (§3.1.1).
- SOL is more volatile than BTC. Without caps (LF18) its score gives **AA**; its stressed one-day
  fall still lowers its max LTV, through the stress limits of §2.7.5 (§2.7.7).
- Both modes, all three loan types. Solana only: there is no native SOL on the EVM chains, and a
  bridged SOL is not accepted (§2.8).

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
the issuer's eligibility attestation, checked by the program at acceptance (D5).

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

**So the scorecard decides, with no caps (LF18, decided 2026-12-16).** A Niara token is rated like
any collateral (§2.7), and its grade comes only from its own score. The four risks above are
scored, not capped: thin depth lowers L, a short history lowers V (one year or less scores 1), a
price only from the Niara Exchange lowers O (it scores 1), concentration lowers K. A product that
scores well despite one weak factor gets the grade its score gives. The second pass's caps (BBB for
an Exchange-only price, BB in the first 90 days, A for a NAV-only price) are gone.

What stays is how the price is read, because that is a rule of the price, not of the grade: a token
priced by the Niara Exchange uses the on-chain TWAP with its validity tests and the lower of two
windows (§3.1.5), and its debt ceiling is at most a third of the cost of moving that TWAP (§2.7.5).
A price source that is not Niara (an independent administrator's NAV, a third-party feed) raises O
and so the score; Pyth already sponsors NAV feeds of tokenized Treasury-bill funds on Solana, for
example NAV.USTB/USD [S15], so the path exists. The same holds for Niara tokens on the EVM chains,
issued by the `niara-contracts` factory, once the EVM Exchange keeps the same settlement
accumulators (§3.1.5). Model examples: §2.7.7.

### 2.5 Which mode each collateral may use (from the rating, LD5, LD6, LD26)

"P2P and Niara-direct" covers loan types 2 and 3 (§1.0); "pool" is type 1.

| Collateral (chain) | NCR (§2.7.7) | P2P and Niara-direct, price mode | P2P and Niara-direct, term mode | Pool market (either mode) |
|---|---|---|---|---|
| cbBTC (Solana) | BBB (LF13); A once depth ≥ $2M at 2% (NL8) | yes | yes | after A |
| cbBTC (Base) | BBB, provisional (§2.7.7) | yes | yes | after A |
| SOL, wrapped (Solana) | AA (A before LF18) | yes | yes | yes |
| HYPE as WHYPE (HyperEVM) | A, provisional on depth (§2.7.7) | yes | yes | yes, once confirmed |
| XAUT0 (HyperEVM, Solana) | BBB, provisional (§2.7.7) | yes | yes | no |
| tBTC, zBTC, WBTC, LBTC, xBTC; cbBTC on Tempo; any token on Robinhood Chain | not rated | no | no | no |
| Niara token (any chain) | as its score gives, no cap (LF18) | if ≥ BBB | if ≥ BB | if ≥ A |
| Niara closed token (D5) | not eligible until the compliance layer | no | then, eligible lenders only | no |

A collateral that is not rated is not eligible. The first pass's "tBTC and zBTC later, term mode
only" (LD5) becomes: rate them when their Solana supply and depth grow.

### 2.6 Loan currencies: USDT and USDC

Both mainnet mints are classic SPL Token mints with a **freeze authority** held by their issuers:
USDT's is an SPL multisig 2-of-3 (`unified-account-design.md` §10, read again on 2026-12-14) and
USDC's is an SPL multisig 2-of-4 (`7dGbd2…`, read on 2026-12-14, §5.4). Tether or Circle can freeze a loan's repayment vault, the pool's cash
vault or a user's account. The Exchange accepts this as a curated risk for currencies (Exchange
design §3.8); lending does the same, disclosed in plain words (§8). On devnet the test USDT is a
Token-2022 mint (`program-v2-spec.md` §15.7), so the program supports both token programs.

### 2.7 Niara Collateral Rating (NCR) (LD25 to LD27)

The NCR grades **how safely a collateral token secures a USD loan on Niara**: how likely a lender
is to lose money because the price fell faster than a liquidation, the collateral could not be
sold, the price source failed, or the issuer froze, diluted or stopped redeeming it. The letter
scale has the shape of S&P's long-term scale (AAA down to D), so readers know the order at once.
It is **Niara's own internal measure**: not a credit rating by S&P or by anyone else, and not an
opinion on an issuer's creditworthiness. (S&P's definitions page returned HTTP 403 to our reader,
so only the scale's shape is borrowed, NL18.) One rating per collateral token **on each chain** (a
mint on Solana, a contract on an EVM chain), kept on-chain in its `RiskConfig`: grade, score,
review date and the SHA-256 of the rating report, whose text sits in the Register (§7.8) so anyone
can recompute the score. Since LF18 (2026-12-16) the grade comes **only from the score**: there are
no caps (§2.7.3).

#### 2.7.1 Scale

| Grade | Score | In words | Use (§2.7.4) |
|---|---|---|---|
| **AAA** | ≥ 85 | Loss to lenders only in extreme events: deep market, independent fresh price, no single key can mint or freeze | all venues |
| **AA** | 75–84 | Very strong; one minor weakness | all venues |
| **A** | 65–74 | Strong; a clear weakness in one area (one custodian, very volatile, Niara-independent but non-market price) | all venues |
| **BBB** | 55–64 | Adequate; weaknesses in several areas | P2P only |
| **BB** | 45–54 | Speculative; the lender decides with the price risk in view | P2P term mode only |
| **B** | 35–44 | Weak | not eligible |
| **CCC** | 25–34 | Very weak | not eligible; existing loans run off |
| **CC** | 15–24 | Near a collateral event | not eligible; existing loans run off |
| **C** | < 15 | Unknown provenance or a refused feature | not eligible |
| **D** | event | A collateral event happened (below) | no new loans; settlement rules |

**D (collateral event):** the issuer stops redemptions or defaults (fixed income); a wrapped
token trades more than 5% below its underlying for 24 hours; the issuer freezes a Niara escrow or
the whole mint; unbacked minting is shown; the price source is gone with no replacement.

#### 2.7.2 Methodology: factors and scores

Each factor gets a score from 0 to 5 by the anchors below. The rating score is
`Σ weight × factor / 5` (0 to 100), and the grade is the one of §2.7.1 for that score. Every
factor is measured on the chain of the rated token.

| Factor | Weight, variable income (crypto, equity) | Weight, fixed income |
|---|---|---|
| P Provenance and issuer attestation | 15 | 10 |
| A Mint/freeze authority and upgradeability | 15 | 10 |
| L Liquidity and depth (on-chain and Niara Exchange) | 20 | 10 |
| V Stressed volatility and drawdown | 20 | 10 |
| O Oracle quality | 15 | 10 |
| K Concentration | 10 | 5 |
| U USD correlation (currency match with the debt) | 5 | 5 |
| I Issuer or obligor | — | 15 |
| M Maturity | — | 5 |
| R Redemption | — | 10 |
| N NAV source | — | 10 |
| **Total** | **100** | **100** |

Anchors (a score between two anchors is allowed when the evidence sits between them):

- **P Provenance and issuer attestation.** 5: a native asset, or an identified issuer with
  on-chain or real-time proof of backing and named audits; for a Niara token, the issuer's KYB and
  its Register record. 4: identified issuer, periodic proof of backing by a third party. 3:
  identified issuer, self-reported backing. 2: identified issuer, no proof of backing. 1:
  pseudonymous issuer. 0: unknown → not eligible ("good provenance only", LF12).
- **A Mint/freeze authority and upgradeability** (read on-chain). 5: no freeze authority; no mint
  authority, or minting only by program rules; no upgradeable program in the token's path. 4:
  authorities held by an on-chain multisig of at least 2 signers. 3: an authority held by one key
  of an identified, supervised issuer, disclosed. 2: a 1-of-N multisig, or an upgradeable bridge or
  issuer program controlled by one key. 1: mint by one key with no proof of backing. 0: a mint
  extension refused by §7.2 → not eligible. On EVM chains the same anchors read: a blacklist or
  pause role is a freeze authority; an upgradeable proxy's admin is an upgrade authority; a plain
  key is an externally owned account (no code). On Tempo, a TIP-20 role that can pause, burn from
  blocked senders or `burnAt` any non-protocol address counts as a freeze authority over the
  lending contract's escrow (§2.8.5).
- **L Liquidity and depth.** `D2` = the USD amount that can be sold within 2% price impact, summed
  over that chain's DEX routes and the Niara Exchange book (for HYPE on HyperEVM, also the HyperCore
  spot book a liquidator reaches from HyperEVM), the median of daily measurements over 30
  days. 5: ≥ $10M. 4: ≥ $2M. 3: ≥ $500k. 2: ≥ $100k. 1: ≥ $20k. 0: less. For fixed income,
  redemption at NAV open to any holder counts as depth: T+0 on-chain = 5, T+1 = 4.
- **V Stressed volatility and drawdown.** `σ99` = the 99th percentile of 30-day realised volatility
  (annualised) and `M1w` = the worst one-day fall (previous close to the next day's intraday low),
  both over 5 years or since launch. 5: σ99 ≤ 10% and M1w ≤ 5%. 4: ≤ 40% and ≤ 15%. 3: ≤ 90% and
  ≤ 25%. 2: ≤ 150% and ≤ 40%. 1: ≤ 250% and ≤ 60%, or less than one year of history. 0: worse.
- **O Oracle quality.** 5: token-specific feeds from two independent third-party providers on
  that chain, fresh within the chain's limit (§3.2, §3.1.6), confidence ≤ 0.1%. 4: a token-specific feed from
  one provider plus an underlying-asset feed from a second. 3: an underlying-asset feed only
  (BTC/USD for a BTC wrapper). 2: a NAV computed daily by an independent administrator and posted
  on-chain. 1: the issuer's own NAV, or the Niara Exchange TWAP only (§3.1.5). 0: none.
- **K Concentration.** How much of the asset's float on that chain Niara's exposure limits allow,
  and single points of failure. 5: caps ≤ 1% of the float, no single custodian. 4: ≤ 3%. 3: ≤ 10%, or a single
  custodian. 2: ≤ 25%. 1: ≤ 50%, or the top 10 holders hold more than half. 0: more.
- **U USD correlation.** The debt is in dollars; collateral whose value is in dollars moves with
  it. 5: a USD claim (Treasury bills, USD credit). 3: another major currency (EUR). 2: gold.
  1: crypto or equity.
- **I Issuer or obligor** (fixed income). 5: US Treasury (or equivalent) through a
  bankruptcy-remote vehicle. 4: an obligor of investment-grade quality with audited statements, or
  a T-bill vehicle with operational risk. 3: an SME with audited statements and Niara KYB. 2:
  unaudited. 1: a first issuance with no record. 0: in default → D.
- **M Maturity.** 5: ≤ 3 months (or a fund rolling such paper). 4: ≤ 1 year. 3: ≤ 3 years. 2: ≤ 10
  years. 1: longer or perpetual. Rule: a loan's maturity plus grace must end at least 7 days
  before the token's maturity or redemption date.
- **R Redemption.** 5: on-chain at NAV, T+0, any holder. 4: at NAV, T+1, any holder, no gate. 3: up
  to T+5, or eligible holders only. 2: gated or at the issuer's discretion. 1: none before
  maturity. 0: suspended → D.
- **N NAV source.** 5: an independent administrator, daily, delivered by a third-party feed. 4: an
  independent administrator, daily, posted by the issuer. 3: the issuer, daily. 2: weekly. 1:
  monthly. 0: none.

#### 2.7.3 No caps (LF18, decided 2026-12-16)

The second pass capped the grade after the score (a plain-key authority at AA; a bridge, an
underlying-only feed, a NAV-only price or V ≤ 1 at A; an Exchange-only price at BBB or BB; under a
year of history at BB). **All those caps are removed.** The grade is the score's grade (§2.7.1).
Each condition still lowers the score through its factor: authorities through A, bridges through A
and P, feeds and NAVs through O and N, volatility and short history through V, depth through L.

The founder's decision names Niara's tokenized products. This design removes the caps for **every**
collateral, so that Niara's own products are never rated more leniently than third-party tokens
(one methodology, no conflict of interest). The visible effect is on SOL, which rises from A to AA
(§2.7.7). This reading is open for the founder to confirm (LD49).

**What remains are three eligibility rules that come from other decisions, not caps on a grade:**

| Rule | Source | Effect |
|---|---|---|
| Unknown provenance (P = 0) | LF12, "good provenance only" | not eligible |
| A mint extension or token feature the program cannot escrow safely (§7.2) | escrow safety (I1 to I3) | not eligible |
| A closed token before the Exchange's compliance layer exists (§2.4) | D5 | not eligible |

The **stress limits** of §2.7.5 also stay: they lower a grade's LTV and threshold for one asset from
its own measured falls, so a position survives a 1-in-100 day. They never change the grade.

#### 2.7.4 Eligibility (minimum rating)

| Grade | Pool market (price or term mode) | P2P direct and Niara-direct, price mode | P2P direct and Niara-direct, term mode |
|---|---|---|---|
| AAA, AA, A | yes | yes | yes |
| BBB | no | yes | yes |
| BB | no | no | yes |
| B to D | no | no | no |

The minimum for any listing is **BB** (term mode); the minimum for the pool is **A**. The second
pass's rule that a BBB collateral needs a third-party feed for price mode is removed with the caps
(oracle quality is scored by O). A price mode loan still needs a valid on-chain price (§3.2): a
token with none can only be lent against in term mode.

#### 2.7.5 Rating → parameters (proposal, LD26)

| Grade | Max LTV | Liquidation threshold (LT) | Liquidation bonus (LB) = term-mode penalty | Supply cap (× `D2`) | Debt ceiling (USD) | Spread over the benchmark (§5.1) |
|---|---|---|---|---|---|---|
| AAA | 75% | 80% | 5.0% | 5 × | 50 M | 1.00% |
| AA | 70% | 77% | 6.0% | 3 × | 20 M | 1.50% |
| A | 62% | 72% | 7.5% | 2 × | 10 M | 2.25% |
| BBB | 50% | 62% | 10.0% | 1 × | 2 M | 3.50% |
| BB | term mode only, by the formula below, at most 35% | — | 12.5% | 0.5 × | 0.5 M | 5.00% |
| B to D | — | — | — | 0 | 0 | — |

Close factor 50% for every grade; full liquidation below a health of 0.95 (§3.4). In every row
`LT × (1 + LB) < 1`, so a position at the threshold still holds enough collateral to pay the
liquidator. The **supply cap** limits the collateral deposited (in tokens, converted from USD at
each review); the **debt ceiling** limits the debt, in USD, across every market and P2P loan that
uses that collateral. For a token priced by the Niara Exchange, the debt ceiling is also at most a
third of the cost of manipulating its TWAP (§3.1.5): an exposure limit against a price attack, not a
cap on the grade (LF18), and the same for any collateral priced from one venue's TWAP.

**Asset stress limits (can only lower the grade's values; called "stress caps" in the second
pass).** With `M1` = the 99th-percentile one-day
fall (previous close to the next day's intraday low, 5 years):

- `LT ≤ (1 − M1) / (1 + LB)`: a position at the threshold survives a 1-in-100 day and still pays
  the bonus;
- `max LTV ≤ LT × (1 − M1)`: from the max LTV, the same day does not reach the threshold.

**Term-mode max LTV at origination.** No liquidation happens during the term, so the collateral at
maturity must still cover the debt, the interest and the penalty after a stressed fall:

`LTV_term ≤ min(max LTV, (1 − M_T) / ((1 + r × T / 365) × (1 + LB)))`

with `T` = term + grace in days, `r` = the loan's own rate, and `M_T` = the 99th-percentile fall
from the start to day `T` (point to point: a dip during the term does not matter, only the value at
the end). The program checks this at origination with the loan's own rate and term. Two rules added
in the third pass: a term that is not a bucket (for example 120 days) uses the `M_T` of the next
bucket up (180 + 3 days), and `M_T` is the largest fall over any horizon up to `T`, so a longer
term never allows a higher LTV (a short history can show a smaller 180-day fall than a 90-day one,
as HYPE's does, §2.7.7).

**Benchmark: Aave.** Aave v3 on Ethereum, read on-chain on 2026-12-14 (block 26,631,003) from
Aave's own data-provider contract [S23]: **cbBTC** max LTV 81%, liquidation threshold 85%, bonus
7.5%, supply cap 30,000 cbBTC, borrow cap 250 cbBTC, no debt ceiling; **WBTC** 81%, 85%, 5.0%,
supply cap 40,000, borrow cap 1,000. Niara's best grade stays below Aave's cbBTC values at launch,
on purpose: the protocol is new, its depth on Solana is not measured (NL8), and its oracle path is
new. The gap is reviewed with the first year's data.

#### 2.7.6 Review cadence and how a downgrade takes effect (LD27)

**Who.** Niara's risk function scores; the lending multisig publishes the rating on-chain. The
rating report (factor scores, evidence, data and their hashes) goes to the Register; its SHA-256
sits in `RiskConfig`. Methodology changes follow the same path as parameter changes. The risk
function is separate from whoever runs Niara-direct lending, and a rating that touches a large
Niara-direct exposure needs a second reviewer (§1.7 rule 4).

**When.**
- **Daily, automated:** `D2`, volatility, one-day falls, oracle age and confidence, depeg against
  the underlying, supply, and every authority of the mint and of the programs in its path (read
  on-chain). A breach of a cap condition (§2.7.3), or `D2` below the factor's current threshold for
  7 days, opens an event review.
- **Scheduled full review:** AAA to A every quarter; BBB and BB every month; Niara tokens every
  month and at each NAV, coupon, redemption or corporate event.
- **Event review within 24 hours:** issuer incident or freeze; depeg over 2% for an hour; oracle
  outage or confidence over 2% for an hour; any authority change; bridge incident; audit finding;
  a NAV more than one business day late; a redemption gate.

**How a downgrade takes effect.**
1. **At once, without timelock, on new risk only** (the pause path of LF7, because it cannot hurt
   an existing user): caps drop to current usage; the max LTV for new borrowing and for collateral
   withdrawals becomes the new grade's; new P2P offers and acceptances are checked against the new
   grade's eligibility. Below a venue's minimum, the venue stops new risk for that collateral.
2. **Existing P2P loans:** unchanged (I4).
3. **Existing pool positions:** keep the liquidation threshold and bonus in force at their last
   debt increase; the threshold of an open position never falls, as Morpho never changes a
   market's liquidation LTV [S21]. A position that borrows more takes the current parameters. The
   market's spread (part of a variable rate) changes to the new grade's after a notice: on mainnet
   the parameter timelock (1 day, LF15), on testnet 1 hour (§7.6).
4. **D:** new risk stops at once. Price-mode positions stay liquidatable while a valid price exists;
   without one, price-dependent actions stop and repaying and adding collateral stay open (§3.2
   rule 7). Term loans settle at maturity, by the auction fallback when there is no valid price
   (§4).
5. **Upgrades** (looser parameters) go through the parameter timelock: 1 day on mainnet (LF15), 1
   hour on testnet. Tightening is immediate, loosening waits.

#### 2.7.7 Worked examples

Price data: Coinbase Exchange daily candles, 2021-12-15 to 2026-12-14 [S29]. On-chain facts: read on
2026-12-14 (§3.1.1, §5.4). Factor scores marked *provisional* depend on a measurement not yet made.

**cbBTC (the chosen tokenized BTC, LD5).**

| Factor | Evidence | Score | Weighted |
|---|---|---|---|
| P | Coinbase; backed 1:1 by BTC it holds; a proof-of-reserves page [S1], seen only through search results (NL1) | 4 (provisional, NL1) | 12 |
| A | mint authority and freeze authority are plain accounts (`CTQE6P…`, `DSFAkP…`) | 3 | 9 |
| L | `D2` not measured (NL8) | 3 (provisional) | 12 |
| V | BTC-USD: σ99 = 89.0%; worst day −21.1% (2026-12-03, intraday) | 3 | 12 |
| O | Pyth CBBTC/USD, token-specific, through the paid API on mainnet (§3.1.4); Chainlink BTC/USD on Solana as a second, underlying feed [S24] | 4 | 12 |
| K | 3,619.83 cbBTC on Solana (about $169M at $46,577); one custodian | 3 | 6 |
| U | crypto | 1 | 1 |
| | **Score** | | **64 → BBB** |

The grade starts at **BBB** (decided, LF13). With `D2` ≥ $2M (L = 4) the score is 68 → **A**,
which opens its pool markets. Parameters at BBB: max LTV 50%, LT 62%, LB 10%. Stress limits (`M1` = 10.4%):
LT ≤ 81.5%, max LTV ≤ 55.6%, not binding. At A: 62% / 72% / 7.5% (stress limits 83.4% / 64.5%, not
binding). Term-mode max LTV at BBB with a rate of 8% (`M_T` from BTC-USD: 22.5% at 7+3 days, 33.8%
at 30+3, 51.2% at 90+3, 57.8% at 180+3): **50% / 50% / 43% / 36%** for 7 / 30 / 90 / 180 days.
Spread: 3.50%.

**SOL.**

| Factor | Evidence | Score | Weighted |
|---|---|---|---|
| P | native asset, no issuer | 5 | 15 |
| A | wrapped SOL mint: no mint authority, no freeze authority | 5 | 15 |
| L | `D2` not measured (NL8) | 4 (provisional) | 16 |
| V | SOL-USD: σ99 = 239.9%; worst day −50.3% (2022-11-08, intraday) | 1 | 4 |
| O | Pyth SOL/USD (sponsored on Solana) and Chainlink SOL/USD on Solana | 5 | 15 |
| K | native, deep float, no custodian | 5 | 10 |
| U | crypto | 1 | 1 |
| | **Score** | | **76 → AA** |

The second pass capped SOL at A for its volatility (V ≤ 1); without caps (LF18, LD49) the score
gives **AA**. Volatility still acts through the score (V = 1) and the stress limits. The grade
depends on the missing measurement: with L = 3 the score is 72 → A. Parameters at AA: LT 77%, LB
6.0%; stress limits (`M1` = 17.0%): LT ≤ (1 − 0.170) / 1.06 = 78.3% (not binding), max LTV ≤ 77% ×
0.830 = 63.9% → **63%** (was 59% at A). Term-mode max LTV with a rate of 7% (`M_T`: 36.0%, 56.9%,
68.3%, 79.1%): **60% / 40% / 29% / 19%** for 7 / 30 / 90 / 180 days. Spread: 1.50% (was 2.25%).

**A model Niara fixed-income token** (a model, not a product): an open Exchange FixedIncome token,
one token = one share of a vehicle holding US Treasury bills of up to 3 months; the issuer passed
Niara's KYB and has a Register record; an independent administrator computes the NAV daily and the
issuer posts it on-chain; any holder can redeem at NAV, T+1, in USDC, without a gate; minting by the
issuer's 2-of-3 multisig; no freeze authority (§2.4); no third-party feed yet.

| Factor | Score | Weighted (fixed-income weights) |
|---|---|---|
| P (KYB, Register record, monthly custodian statements) | 4 | 8 |
| A (no freeze; 2-of-3 mint multisig) | 4 | 8 |
| L (redemption T+1, any holder) | 4 | 8 |
| V (NAV of 3-month bills: σ99 below 1%) | 5 | 10 |
| O (administrator NAV posted by the issuer) | 2 | 4 |
| K (one issuer; caps ≤ 10% of the issue) | 3 | 3 |
| U (USD) | 5 | 5 |
| I (Treasury bills through a vehicle) | 4 | 12 |
| M (≤ 3 months) | 5 | 5 |
| R (T+1 at NAV, any holder) | 4 | 8 |
| N (independent administrator, daily, posted by the issuer) | 4 | 8 |
| **Score** | | **79 → AA** |

The second pass capped it at A (NAV-only price); without caps it is **AA**. Parameters at AA: 70% /
77% / 6.0%; the stress limits do not bind (the NAV barely moves), so here the grade, not
volatility, sets the numbers: the risk left is operational. Price: the lower of the NAV and the
Exchange's 24-hour TWAP, with new risk paused when they differ by more than 2% (§3.1.5). A
third-party NAV feed, like the ones Pyth sponsors for tokenized T-bill funds [S15], would give O = 5
and a score of 85: **AAA**. Spread at AA: 1.50%.

**A model Niara equity token** (a model): an open Exchange Equity token of an SME; the issuer
passed KYB, has audited annual statements and a Register record; it has traded only on the Niara
Exchange, for 6 months; `D2` = $25k; no third-party feed; the top 10 holders hold 70%.

| Factor | Score | Weighted |
|---|---|---|
| P (KYB, Register record, audited statements) | 4 | 12 |
| A (no freeze; minting within the Register's supply) | 4 | 12 |
| L (`D2` $25k) | 1 | 4 |
| V (less than a year of history) | 1 | 4 |
| O (Exchange TWAP only) | 1 | 3 |
| K (top 10 hold 70%) | 1 | 2 |
| U (equity) | 1 | 1 |
| **Score** | | **38 → B: not eligible** |

Its own score keeps it out; no cap is involved (LF18). After 12 months of trading with `D2` ≥
$100k (L = 2) and a stressed volatility of V = 2, the score is 46 → **BB**: term mode only (P2P
direct or Niara-direct), penalty 12.5%, term-mode LTV by the formula with its own `M_T` and at most
35%, debt ceiling the lower of $0.5M and a third of its TWAP manipulation cost. If it then gained
`D2` ≥ $500k (L = 3) and a third-party feed (O = 4), the score would be 59 → **BBB**, which the
second pass's TWAP cap would have blocked.

**cbBTC on Base** (provisional; read on Base on 2026-12-16, §2.8.2). A FiatToken-style upgradeable
proxy; its owner, master minter, pauser, blacklister and proxy admin are each an externally owned
account (no code), so one key can upgrade the contract.

| Factor | Evidence | Score | Weighted |
|---|---|---|---|
| P | as on Solana (NL1) | 4 (provisional) | 12 |
| A | blacklist and pause by plain keys; upgradeable by one key | 2 | 6 |
| L | `D2` not measured (NL8); 48,964.53 cbBTC on Base | 3 (provisional) | 12 |
| V | as BTC-USD | 3 | 12 |
| O | Chainlink cbBTC/USD on Base (1,200 s / 0.3%) and Pyth CBBTC/USD: two token-specific feeds | 5 | 15 |
| K | one custodian | 3 | 6 |
| U | crypto | 1 | 1 |
| | **Score** | | **64 → BBB** |

Same grade and parameters as on Solana (BBB: 50% / 62% / 10%); with `D2` ≥ $2M, 68 → A.

**HYPE on HyperEVM, held as WHYPE** (provisional). Price history from Hyperliquid's own daily
candles, 2024-12-05 to 2026-12-14 [S32] (Coinbase lists HYPE-USD only since 2026-02-05, too short
[S29]).

| Factor | Evidence | Score | Weighted |
|---|---|---|---|
| P | native token of the Hyperliquid L1 | 5 | 15 |
| A | WHYPE at `0x5555…5555` is a canonical, immutable system contract with WETH's code [S32]; no mint or freeze key | 5 | 15 |
| L | `D2` not measured (NL8); 2,930,864.78 WHYPE on HyperEVM | 3 (provisional) | 12 |
| V | σ99 = 165.2%; worst day −27.7% (2025-10-10, intraday) | 1 | 4 |
| O | Pyth HYPE/USD (paid API) and Chainlink HYPE/USD on HyperEVM (24 h / 0.5%); both lean on Hyperliquid's own market, whose oracle leaves out external venues for HYPE [S32] | 4 | 12 |
| K | price discovery concentrated on one venue and one validator set | 4 | 8 |
| U | crypto | 1 | 1 |
| | **Score** | | **67 → A** (63 → BBB with L = 2) |

Parameters at A: LT 72%, LB 7.5%; stress limits (`M1` = 15.7%): LT ≤ 78.4% (not binding), max LTV
≤ 72% × 0.843 = 60.7% → **60%**. Term-mode max LTV at 7% (`M_T`: 29.3%, 42.6%, 55.2%, and 55.2%
for 180 days by the largest-fall rule, the measured 48.3% being lower): **60% / 53% / 40% / 40%**
for 7 / 30 / 90 / 180 days. Spread: 2.25%. Under two years of history: reviewed monthly.

**XAUT0 on HyperEVM and on Solana** (provisional). Gold volatility from PAXG-USD on Coinbase,
2025-05-08 to 2026-12-15, as a proxy (Coinbase has no XAUT pair [S29]; Hyperliquid's PAXG candles
give the same σ99).

| Factor | Evidence | HyperEVM | Solana |
|---|---|---|---|
| P | Tether's XAUT locked in the Ethereum OFT adapter; Tether's reserve reports not read here (NL29) | 4 (provisional) → 12 | 4 → 12 |
| A | HyperEVM: upgradeable proxy, admin and owner a **3-of-5 Safe**, a blocklist (`isBlocked`), mint by LayerZero messages; Solana: mint and freeze by an SPL multisig **1-of-2** | 3 → 9 | 2 → 6 |
| L | `D2` not measured; 3,902.75 XAUT0 on HyperEVM, 2,327.31 on Solana | 2 (provisional) → 8 | 2 → 8 |
| V | PAXG-USD: σ99 = 60.3%; worst day −13.3% (2026-01-30, intraday) | 3 → 12 | 3 → 12 |
| O | HyperEVM: Chainlink XAUT/USD (24 h / 0.5%) and Pyth XAUT/USD; Solana: Pyth XAUT/USD and XAU/USD only | 5 → 15 | 4 → 12 |
| K | one custodian, small float | 3 → 6 | 3 → 6 |
| U | gold | 2 → 2 | 2 → 2 |
| **Score** | | **64 → BBB** | **58 → BBB** |

Parameters at BBB: 50% / 62% / 10%; stress limits (`M1` = 6.3%) do not bind. Term-mode max LTV at
8% (`M_T`: 11.6%, 13.9%, 21.4%, 21.4%): **50%** for every bucket. Spread: 3.50%.

### 2.8 Assets per chain: collateral, loan currencies, fee assets (LF19, LF21; LD36, LD40, LD41)

**Rules.** (1) Official only: the issuer's own contract, or its official infrastructure (F7, LF19);
no third-party bridged copy. (2) Collateral and loan on the same chain (§1.6.4). (3) Where a testnet
has no official deployment, a **Niara TEST token**, never presented as real (§2.8.6).

Addresses come from the issuer's official list (cited); supplies and authorities were read by us
on-chain on 2026-12-16 (blocks in Appendix B). "EOA" = an externally owned account (a plain key).

#### 2.8.1 Summary (mainnet)

| Asset | Solana | Base | Robinhood Chain | HyperEVM | Tempo |
|---|---|---|---|---|---|
| **USDT** | loan, fee (first priority) | none: Tether does not issue on Base, no USDT0 | none | **USDT0**: loan and fee if LD40 accepts it | **USDT0**: loan and fee if LD40 accepts it |
| **USDC** | loan, fee | loan, fee | none (not on Circle's list) | loan, fee | none: only USDC.e, bridged by Stargate |
| **EURC** | fee | fee | none (not on Circle's list) | none | none: only EURC.e, bridged by Stargate |
| **BTC** | cbBTC: collateral, fee | cbBTC: collateral, fee | none found (NL26) | none official | cbBTC listed by Tempo, issuer not confirmed: not accepted (NL24) |
| **SOL** | collateral, fee | none | none | none | none |
| **HYPE** | none | none | none | **WHYPE**: collateral, fee | none |
| **XAUT** | **XAUT0**: collateral, fee | none | none | **XAUT0**: collateral, fee | none |
| **Niara tokens** | collateral | collateral | collateral, but no loan currency | collateral | collateral |

A Chainlink price feed on a chain does not mean the token is there officially: Chainlink lists
HYPE/USD and SOL/USD on Base and CBBTC/USD on Robinhood and Tempo [S30], which are prices, not
tokens.

#### 2.8.2 Base (8453; testnet Base Sepolia, 84532)

| Asset | Contract (source) | Dec. | Supply (read) | Authorities (read) | Base Sepolia |
|---|---|---|---|---|---|
| USDC | `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` (Circle [S27]) | 6 | 4,131,290,422.92 | upgradeable FiatToken; pauser and blacklister are EOAs | Circle's USDC `0x036CbD53842c5426634e7929541eC2318f3dCF7e` [S27] |
| EURC | `0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42` (Circle [S27]) | 6 | 46,444,852.70 | upgradeable FiatToken; blacklister an EOA | Circle's EURC `0x808456652fdb597867f38412077A9182bf77359F` [S27] |
| cbBTC | `0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf` (read: symbol cbBTC; Chainlink lists cbBTC/USD and a cbBTC proof-of-reserve feed on Base [S30]; Coinbase's own page refused our reader, NL3) | 8 | 48,964.53 | upgradeable proxy; owner, master minter, pauser, blacklister and proxy admin are each an EOA | no contract at that address: **Niara TEST cbBTC** |

#### 2.8.3 HyperEVM (999; testnet 998)

| Asset | Contract (source) | Dec. | Supply (read) | Authorities (read) | Testnet |
|---|---|---|---|---|---|
| USDC | `0xb88339CB7199b77E23DB6E890353E22632Ba630f` (Circle [S27]) | 6 | 5,500,093,976.92 | upgradeable FiatToken; blacklister an EOA | Circle's USDC `0x2B3370eE501B4a559b57D449569354196457D8Ab` [S27] |
| USDT0 | `0xB8CE59FC3717ada4C02eaDF9682A9e934F625ebb` (TENET deployments [S35]) | 6 | 39,840,191.65 | upgradeable proxy; proxy admin's owner and token owner the **3-of-5 Safe** `0xb64a89ad247a2d691a728bb6822a85eedd7fc541`; a blocklist (`isBlocked`) | none listed: **Niara TEST USDT0** |
| XAUT0 | `0xf4D9235269a96aaDaFc9aDAe454a0618eBE37949` (TENET deployments [S35]) | 6 | 3,902.75 | the same 3-of-5 Safe; a blocklist (`isBlocked`); who may block not confirmed (NL27) | none listed: **Niara TEST XAUT0** |
| HYPE, as WHYPE | `0x5555555555555555555555555555555555555555` ("a canonical system contract", immutable, Hyperliquid [S32]) | 18 | 2,930,864.78 | none | the same address on testnet (104,093.60 WHYPE), wrapping testnet HYPE: Hyperliquid's own testnet token, no value, labelled as such |

HYPE also lives on HyperCore (Hyperliquid's L1 book); moving it to HyperEVM is the official path
(send it to `0x2222…2222`, [S32]). Collateral is held on HyperEVM, where the contracts run.

#### 2.8.4 Robinhood Chain (4663; testnet 46630)

- Robinhood's token page lists **WETH** `0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73` and **USDG**
  (Paxos) `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168`, and Robinhood Stock Tokens from an on-chain
  registry [S33]. USDG read: 661,388,942.78 supply, owner a contract (not a Safe).
- Circle lists no USDC and TENET no USDT0 on Robinhood Chain [S27, S35]; there is no contract at
  Coinbase's cbBTC address there (read). Chainlink publishes USDC/USD, USDT/USD, CBBTC/USD,
  WBTC/USD, LBTC/USD, BTC.B/USD and EURC/USD feeds there [S30], but which token contracts they price
  was not confirmed (NL26).
- **So Robinhood Chain has no loan currency under LF4 and F7, and none of LF11's fee assets.**
  Collateral could only be Niara tokens. Robinhood Stock Tokens are not Niara tokenized products and
  are not collateral (LF2). Proposal: deploy the contracts there with the others, open no market,
  and decide whether to accept USDG (Paxos) as a loan and fee currency there (LD41, which is the
  wallet's T12).
- **Testnet:** neither USDG nor WETH has code at those addresses on testnet (read); every asset is
  a Niara TEST token.

#### 2.8.5 Tempo (4217; testnet Moderato, 42431)

| Asset | Contract (Tempo verified list [S34]) | Dec. | Supply (read) | Status |
|---|---|---|---|---|
| USDT0 | `0x20C00000000000000000000014f22CA97301EB73` (also in TENET's deployments [S35]) | 6 | 6,644,022.76 | loan and fee currency if LD40 accepts it; transfer policy 3 (not the allow-all policy 1) |
| USDC.e | `0x20C000000000000000000000b9537d11c60E8b50`, "Bridged USDC (Stargate)" | 6 | 29,835,808.37 | not accepted: bridged, not Circle's (F7) |
| EURC.e | `0x20c0000000000000000000001621e21f71cf12fb`, "Bridged EURC (Stargate)" | 6 | 3,135,014.39 | not accepted (F7) |
| cbBTC | `0x20c000000000000000000000c412ec89d0c08be5`, "Coinbase Wrapped BTC", currency BTC | 6 | 18.24 | not accepted until Coinbase's issuance and the token's role holders are confirmed (NL24); 6 decimals, as every TIP-20 |
| pathUSD | `0x20c0000000000000000000000000000000000000` | 6 | 2,137,619.45 | Tempo's own routing stablecoin; not in LF4 or LF11 |

**TIP-20 roles reach the escrow.** Every Tempo stablecoin is a TIP-20 token with an admin, a pause
role ("stop all token movement"), a transfer policy (allowlists or blocklists in the TIP-403
registry), `burnBlocked` (burn from an address the policy blocks as a sender) and, since T12,
`burnAt`, which "burns from any unprotected account" ignoring the transfer policy. Protected are
only protocol custody addresses: the FeeManager, the Stablecoin DEX, the channel reserve, the
ReceivePolicyGuard, the token itself and Zone portals [S34]. **A lending contract is not
protected**, so a holder of `BURN_AT_ROLE` can burn collateral or a loan vault held by the
contract. Rules for Tempo (proposal, LD52):
- before listing a TIP-20 token, read every role holder from its `RoleMembershipUpdated` events
  and publish them in the rating report; score them under factor A (§2.7.2);
- watch those events daily; any change opens an event review (§2.7.6); a burn from the contract
  is a collateral event (D);
- the contract compares each vault's real balance with its records before every action; a shortfall
  pauses new risk in that token and records the loss as bad debt in that market only (§3.6).

**Testnet:** Tempo's faucet tokens (pathUSD, AlphaUSD, BetaUSD, ThetaUSD) and a testnet USDC.e
exist [S34]; there is no USDT0 and no cbBTC: **Niara TEST USDT0** and **Niara TEST cbBTC**.

#### 2.8.6 Niara TEST tokens (testnets only)

- One contract per missing (chain, asset): name "Niara TEST cbBTC (no value)", symbol `TESTcbBTC`
  (and so on), the real asset's decimals, minted by a faucet with a daily limit per address.
- Priced by the price mirror at the **real asset's mainnet price**, labelled as such (§3.1.2,
  §3.1.6), so testnet LTVs behave like mainnet's.
- The app shows a TEST badge and the text of §8.3 wherever the token appears; it never shows the
  real asset's name or logo alone.
- Never on mainnet: the mainnet `RiskConfig` cannot list a TEST token (the mainnet build refuses
  the TEST registry, tested in §9.1), as it refuses the mirror.
- Solana devnet keeps its existing test mints (§5.4) and adds TEST cbBTC and, since LF19, TEST
  XAUT0.

---

## 3. Price mode

### 3.1 Oracles (LD7, decided by LF8; LD30 to LD33)

#### 3.1.1 Pyth on Solana: what is sponsored, and on which cluster

**How Pyth works on Solana** [S7, S16]. Pyth Core stores prices in **price feed accounts**: PDAs
derived from the feed id and a shard number (up to 2^16 per feed), readable by any program. Anyone
can post a signed update from Hermes through the Pyth receiver, and the Pyth Data Association
**sponsors** (pushes) updates for a subset of feeds on shard 0. Pyth Core runs on Solana mainnet and
devnet. **Pyth Pro** instead verifies a signed price carried inside each transaction and stores
nothing; its program `pytd2yyk641x7ak7mkaasSJVXh6YYZnC7wTmtgAyxPt` has the same address on mainnet,
devnet and testnet. Pyth Core charges no verification fee on Solana; Pyth Pro charges 1 lamport per
verification. All Pyth Core contracts were upgraded on 26 August 2026; their updates come from
Hermes, which collects prices signed by the Pyth Pro routers [S16].

**The sponsored list** [S15], read on 2026-12-14, gives sponsored updates for Solana **mainnet
only**: 38 feeds; the default is a **1-minute heartbeat / 0.5% deviation** (35 feeds), two feeds use
30 s / 0.5% and one 4 min / 0.05%. Fogo has a testnet list; **Solana devnet has none**. Pyth warns
that push feeds "may occasionally experience delays" and advises running one's own price pusher,
which needs a Pyth Pro API key [S15].

**What we read on 2026-12-14.** Mainnet slot 481,546,435 and devnet slot 533,105,736, both at
20:44Z; shard-0 accounts derived from the push-oracle program, owned by the Pyth receiver, all with
Full verification where they exist. Age = read time minus publish time. Chainlink Data Feeds on
Solana mainnet from Chainlink's reference data directory, the list its docs page shows [S24].

| Feed (Pyth id prefix) | Sponsored on Solana mainnet [S15] | Mainnet account age | Devnet account age | Chainlink Data Feed on Solana mainnet (heartbeat / deviation) | Testnet source (§3.1.2) |
|---|---|---|---|---|---|
| BTC/USD (`e62df6…`) | **no** | 16,378 s (4.5 h) | 16 s | BTC/USD `4NSNfk…` (180 s / 0.5%) | for test cbBTC, when CBBTC/USD is not fresh: Chainlink BTC/USD |
| CBBTC/USD (`2817d7…`) | **no** | 219 s | 147 days | none | mirror, when ≤ 120 s old |
| SOL/USD (`ef0d8b…`) | yes | 12 s | 16 s | SOL/USD `B4vR6B…` (180 s / 0.5%) | mirror |
| USDC/USD (`eaa020…`) | yes | 12 s | 652 s | none | mirror |
| USDT/USD (`2b89b9…`) | yes | 12 s | 652 s | none | mirror |
| XAUT/USD (`44465e…`) | **no** | 130 days | 125 days | none | none (§5.4) |
| XAU/USD (`765d2b…`, spot gold) | yes | 26 s | 652 s | none | mirror |
| HYPE/USD (`4279e3…`) | **no** | 27 days | 8.9 days | none | none (§5.4) |
| EURC/USD (`76fa85…`) | yes | 26 s | 214 days | EURC/USD `5S3cJK…` (180 s / 0.3%) | mirror |
| SOFR, EFFR (`0f5fd5…`, `7b4dec…`) | **no** | no account | no account | none | the benchmark keeper (§5.1) |

Confidence / price on mainnet in the same read: BTC 0.057%, CBBTC 0.038%, SOL 0.024%, USDC 0.009%,
USDT 0.014%, XAU 0.003%, EURC 0.037%.

**Devnet over six minutes.** Twelve reads 30 s apart (about 20:45Z to 20:51Z): BTC/USD and SOL/USD
stayed between 2 and 63 s old (someone pushes them about once a minute, with real prices: devnet
BTC/USD read 46,582.64 when mainnet CBBTC/USD read 46,576.52); USDC, USDT and XAU aged from 683 s to
1,026 s without an update. **Nothing guarantees a devnet account**: unknown parties push them and
can stop at any time.

**The answer, and a correction of the first pass.**
- Sponsored on Solana mainnet: **SOL/USD, USDC/USD, USDT/USD, EURC/USD**, and XAU/USD (spot gold,
  not XAUT).
- Not sponsored: **BTC/USD, CBBTC/USD, XAUT/USD, HYPE/USD**, and **no USD rate feed**: Hermes lists
  `InterestRate.SOFR` and `InterestRate.EFFR` [S9], but no Solana account exists for them.
- Devnet: **no sponsored feed**.
- The first pass called CBBTC/USD "sponsored" because its account was fresh on 2026-12-13. That was
  wrong: other parties push it.
- Noted, not adopted: LBTC/USD is sponsored, and Chainlink publishes an LBTC-BTC exchange rate on
  Solana; LBTC stays out for the reasons of §2.2.

#### 3.1.2 Testnet: the free on-chain path, a mirror of mainnet prices (LD30)

Devnet has no sponsored feed, so testnet uses a **price mirror**: real mainnet prices, copied to
devnet, labelled as mainnet prices, never invented.

- **Source.** A Niara relayer reads mainnet price feed accounts through public mainnet RPC (free):
  Pyth's sponsored shard-0 accounts (SOL, USDC, USDT, EURC, XAU), and for test cbBTC the Pyth
  CBBTC/USD account when it is at most 120 s old, otherwise Chainlink's BTC/USD Data Feed on Solana
  (free to read, 180 s heartbeat) [S24]. It checks each account's owner (the Pyth receiver, or
  Chainlink's store program) and, for Pyth, Full verification.
- **Copy.** It posts what it read to a devnet program, `niara_price_mirror`, into a `MirroredPrice`
  PDA `["mirror", feed_id]`: price, confidence, exponent, publish time, EMA price and confidence
  (Pyth), the **mainnet account address**, the **mainnet slot** of the read, and a source label
  (`PYTH_SPONSORED`, `PYTH_UNSPONSORED`, `CHAINLINK`). The mirror refuses a publish time that is not
  later than the stored one. No instruction writes a value by hand.
- **Checkable.** Each value names the mainnet account and slot it came from. A public checker script
  compares a sample with the mainnet transaction that wrote that account (found with
  `getSignaturesForAddress`); a mismatch gets the relayer key revoked by the multisig.
- **Labelled.** The app and the API say "Mainnet price (Pyth), copied to the test network" (PT:
  "Preço da mainnet (Pyth), copiado para a rede de teste"), with its age; never "live" (§8).
- **Never on mainnet.** The mirror exists only in a build with the `devnet-mirror` feature; the
  mainnet build cannot read a mirror account (tested, §9.1).
- **Gaps stay gaps.** No fresh source means no price. The second pass left XAUT unpriced on
  Solana (Pyth's Solana XAUT/USD account is not sponsored); since XAUT0 is accepted (LF19), the
  mirror copies **Chainlink XAUT/USD from HyperEVM mainnet** (free to read, 24 h heartbeat, 0.5%
  deviation, §3.1.6), labelled with that source. HYPE is not on Solana (§2.8). cbBTC and XAUT0 have
  no devnet mint, so testnet uses Niara TEST mints (§2.8.6).
- **The same mirror on the EVM testnets** (§3.1.6): one `NiaraPriceMirror` contract per testnet,
  fed from the same chain's mainnet.
- **Cost.** Devnet fees only, paid from devnet SOL.

Why not post Pyth's own signed updates to devnet: the Pyth programs are deployed there [S16] and the
devnet BTC/USD account carries real prices, but signed updates come from Hermes, whose price
endpoint needs a key (HTTP 401 without one, on 2026-12-13 and 2026-12-14), and Pyth's pusher needs a
Pyth Pro key [S15]: not free. Once Niara buys the mainnet plan (§3.1.4), the same key can run Pyth's
pusher on devnet on a Niara shard, and verified Pyth prices replace the mirror.

#### 3.1.3 What the 1-minute heartbeat means for testnet LTV and thresholds (LD32)

A sponsored account is updated every 60 s, or sooner when the price moves 0.5% [S15]. So:

1. **Age.** A correct price is routinely up to 60 s old, plus the mirror's delay. The testnet
   staleness limit is **120 s** (two heartbeats); the first pass's 30 s would refuse most testnet
   prices.
2. **Gap to the market.** Between updates the on-chain price can sit up to about 0.5% from the
   market, plus whatever moves within the 120 s. Testnet lowers the threshold and the max LTV by
   `buffer = 0.5% + 3 × σ99 × √(120 s / 1 year)`:
   cbBTC 0.5% + 3 × 89.0% × 0.00195 = **1.0 point**; SOL 0.5% + 3 × 239.9% × 0.00195 = 1.9, so
   **2 points**; HYPE 1.5, so **2 points**; XAUT0 0.85, so **1 point**. Testnet values: cbBTC
   (BBB) max LTV 49%, LT 61%; SOL (AA since LF18) max LTV 61%, LT 75%; HYPE (A) 58%, 70%; XAUT0
   (BBB) 49%, 61%. The same buffers apply on the EVM testnets, whose mirror follows the mainnet
   feeds' own heartbeats (§3.1.6).
3. **Liquidations lag.** In a fast fall a testnet liquidation acts on a price up to two minutes
   old, so testnet makes more bad debt than mainnet would. Testnet results are not used to
   calibrate mainnet parameters.
4. **Mainnet carries no such buffer:** the paid API puts a signed price, updated every second or
   faster, inside the transaction (§3.1.4), with a 10 s staleness limit (§3.2).

#### 3.1.4 Mainnet: the paid low-latency API (LD31)

| | Pyth Pro, Business plans [S17] | Switchboard Surge [S25] | Chainlink Data Streams [S24] | Chainlink Data Feeds (cross-check only) [S24] |
|---|---|---|---|---|
| Price (official) | **Starter $500/month**: crypto symbols, updated every second, Hermes-compatible API, 1,200 lookups a minute, display rights, commercial licence. **Pro from $2,500/month**: every 200 ms; equities, commodities, rates and crypto; display and non-display rights; SLAs. KYB before the first payment | Plug free (10 s quotes, 2 feeds); **Pro about $3,000/month** (450 ms, 100 feeds); Enterprise about $7,500/month; paid in SWTCH tokens | subscription; mainnet prices only on request: **not confirmed** (NL17) | no price for reading shown in the docs |
| On Solana | the Pyth Pro program verifies the signed price inside the transaction (1 lamport) [S16] | Surge quote program `orac1e…`; a devnet program exists | reports verified by CPI to the verifier program | store accounts, 180 s heartbeat |
| Our feeds | CBBTC, BTC, SOL, USDC, USDT, EURC, XAUT, HYPE (crypto: Starter); SOFR and EFFR on Pro only | not checked feed by feed | not checked | BTC, SOL, EURC (and WBTC); no USDC, USDT, cbBTC, XAUT, HYPE |
| Same code path as testnet | yes: same feed ids and price format as the mirrored Pyth accounts | no | no | partly (testnet fallback for BTC) |

**Recommendation: Pyth, through the Pyth Pro program on Solana, with Chainlink Data Feeds as a free,
independent cross-check** (§3.2 rule 8). Reasons: the token-specific CBBTC/USD feed; the same feed
ids and maths as the testnet path; a documented verification program on Solana; the lowest
published price for our crypto feeds. Switchboard costs more and is paid in a volatile token;
Chainlink Data Streams publishes no price. **The tier is settled at the audit phase (LF14):**
Starter lists display rights only, Pro lists display **and non-display** rights; whether a lending
program's liquidations are a non-display use that needs Pro is **not confirmed** (NL16), and Niara
asks Pyth before the audit. Rates are on Pro only, so at Starter the benchmark keeps its keeper
path (§5.1). This is a paid component under the pre-revenue rule F9. **One provider for every
chain:** the Pyth Pro contract has the same address, `0xACeA761c27A909d4D3895128EBe6370FDE2dF481`,
on Base, HyperEVM, Robinhood Chain and Tempo [S31], so one plan and one licence cover the five
chains (§3.1.6).

#### 3.1.5 Niara tokens: price from the Niara Exchange (LD33)

A Niara token has no third-party feed at listing, and its only market is the Niara Exchange, which
Niara runs. So its price comes only from what the chain can prove. Its rating is not capped (LF18, §2.7.3):
the TWAP lowers its factor O, and the TWAP debt ceiling (§2.7.5) limits what it can secure.

- **Source: on-chain settlements only**, never the engine's off-chain book. The Exchange program
  keeps, per market, a cumulative price × time, a cumulative volume and a trade count, updated by
  every settlement (an accumulator like Uniswap v2's). This is a change to the Exchange program, and
  a dependency of this design.
- **TWAP** = `(cumulative₂ − cumulative₁) / (t₂ − t₁)`, over **24 hours** for daily checks; a
  valuation at default uses the lower of the 24-hour and 7-day TWAPs (the borrower in default has a
  reason to push the price up, §4).
- **Validity tests** (on-chain, from the accumulators): at least 20 settlements, a settled volume of
  at least 2% of the debt against the token, and no gap over 6 hours in the window. A TWAP that
  fails is no price (§4 then uses the auction).
- **Minimum depth** (off-chain, for the rating): `D2` from the engine's book snapshots, both sides,
  as in §2.7.2. Depth cannot be proven on-chain, so it feeds the rating, not an on-chain gate.
- **Manipulation cost.** To move a 24-hour TWAP up by 10%, an attacker must buy the asks up to +10%
  and hold the price there for the window while anyone can sell into it. `C10` = that cost,
  estimated from the depth snapshots. **Debt ceiling ≤ C10 / 3** (§2.7.5): pushing the price to
  gain on a loan costs more than it pays.
- **Fixed income with a NAV:** price = min(NAV, TWAP); new risk pauses when they differ by more
  than 2%.
- **Rating:** no cap (LF18, §2.7.3). A TWAP-only price scores low on factor O and a short TWAP
  history low on V, so the scorecard itself lowers the grade; the TWAP debt ceiling still applies
  (§2.7.5). The second pass's BBB / BB cap is removed.

**Pyth's guidance, kept from the first pass** [S7, S8]: read prices with a maximum age; an attacker
can choose an older update that still passes a staleness limit; the confidence interval measures
publisher dispersion; pause activity that depends on the price when confidence / price exceeds a
threshold; use the lower bound against downward manipulation; the EMA price averages about one
hour.

#### 3.1.6 Oracles per chain, and the free testnet path (LF8, LF14, LF21; LD31, LD50)

**One rule set everywhere.** On mainnet the primary price is a **Pyth Pro** message verified inside
the transaction (the paid low-latency API of LF8; tier at the audit phase, LF14), on every chain:
the Solana program `pytd2yyk641x7ak7mkaasSJVXh6YYZnC7wTmtgAyxPt` [S16] and the EVM contract
`0xACeA761c27A909d4D3895128EBe6370FDE2dF481` on Base, HyperEVM, Robinhood Chain and Tempo [S31].
Free on-chain feeds are **cross-checks** (§3.2 rule 8). On testnets the price is a **mirror of the
same chain's mainnet**, labelled, as on Solana (§3.1.2). Feed addresses from Chainlink's directory
[S30] and Pyth's contract and sponsored-feed pages [S31]; ages and prices read by us on 2026-12-16
at about 09:10Z.

| Chain | Mainnet: cross-checks (free) | Mainnet: chain guard | Testnet: what exists for free | Testnet path (proposal) |
|---|---|---|---|---|
| Solana | Chainlink BTC/USD, SOL/USD, EURC/USD (§3.1.1) | — | no sponsored Pyth feed on devnet (§3.1.1) | mirror of mainnet Pyth and Chainlink (§3.1.2) |
| Base | Chainlink cbBTC/USD `0x07DA0E54543a844a80ABE69c8A12F22B3aA59f9D` (1,200 s / 0.3%; 234 s old, 44,028.44), USDC/USD `0x7e860098F58bBFC8648a4311b374B1D669a2bc6B`, EURC/USD `0xDAe398520e2B67cd3f27aeF9Cf14D93D927f8250` (24 h / 0.3%) | L2 Sequencer Uptime Feed `0xBCF85224fc0756B9Fa45aA7892530B47e10b6433` (read: 0, up) [S10] | Chainlink on Base Sepolia lists only BTC/USD, ETH/USD, USDC/USD and USDT/USD (BTC/USD 82 s old); no cbBTC or EURC feed. Pyth Core `0xA2aa501b19aff244D90cc15a4Cf739D2725B5729` and Pyth Pro exist, with no sponsored updates on Base | mirror of Base mainnet Chainlink cbBTC/USD, EURC/USD, USDC/USD; Base Sepolia's own BTC/USD as a check on the mirror |
| HyperEVM | Chainlink HYPE/USD `0xa5a72eF19F82A579431186402425593a559ed352` (1,362 s old, 63.88), XAUT/USD `0x8908213aaFCaD07d928288e6DF1635720fe3F456` (1,900 s, 3,650.66), USDC/USD `0xA0Adc43ce7AfE3EE7d7eac3C994E178D0620223B`, USDT/USD `0x9114446540B4f8E0E310041981f7c1Be6181Ed07` (all 24 h / 0.5%); **HyperCore oracle precompile** `0x…0807` (HYPE read 63.941) | none (no sequencer) | the precompile works on testnet, but quotes **testnet's own market**: HYPE read **101.0 on testnet against 63.941 on mainnet** (BTC, SOL and PAXG agreed within 0.01%); Pyth Core `0x2880aB155794e7179c9eE2e38200202908C17B43`, no Pyth Pro; Pyth's HyperEVM push list has only KHYPE/HYPE, KHYPE/USD and USDT0/USD | mirror of HyperEVM mainnet Chainlink HYPE/USD, XAUT/USD, USDC/USD and of the mainnet precompile for HYPE |
| Robinhood Chain | Chainlink CBBTC/USD `0x0009cD492adf8167f9eEBf1293556A673530a21a` (731 s old), USDC/USD `0x9e6f4605992a899eE2999999F3Ec80C41F452546`, USDT/USD `0xbf3550B6fAe1671da7C238Af12e03Ac586BEf3B1`, USDG/USD `0x61B7e5650328764B076A108EFF5fa7282a1B9aD2` (24 h / 0.5%). Robinhood: "Robinhood Chain uses Chainlink for onchain price data" [S33] | Robinhood tells integrators to check an L2 sequencer uptime feed [S33], but Chainlink's Robinhood directory lists none (NL25) | no Chainlink list for the testnet; Pyth Core `0x8250f4aF4B972684F7b336503E2D6dFeDeB1487a` and Pyth Pro exist, no sponsored updates | mirror of Robinhood mainnet Chainlink |
| Tempo | Chainlink CBBTC/USD `0x09025C12E6aA648a209f68B82839b786fbAea2d1` (237 s old), USDT/USD `0x9b3a984d1abbe03845CBa7A895f1ff7f4209d59c`, USDC/USD `0xE82719304DE5B0416d97b12303bdaC7593ff601b` (24 h / 0.5%); Tempo also lists Chronicle and RedStone, not evaluated here [S34] | none (no sequencer) | no Chainlink list for the testnet; Pyth Pro exists, no Pyth Core on Tempo | mirror of Tempo mainnet Chainlink |

Notes:
- **Heartbeats.** Most Chainlink feeds on HyperEVM, Robinhood and Tempo update every 24 hours or on
  a 0.5% move (USDC/USD on Base read 72,071 s, 20 hours, old, inside its 24-hour heartbeat). That is
  fine for a cross-check, which needs only a fresh value within its own heartbeat; it would not be
  fine as the price that triggers liquidations, which is why Pyth Pro stays primary.
- **SVR feeds.** On Robinhood and Tempo the listed feeds are Chainlink "shared SVR" variants. An SVR
  feed sends the same report through a private route where searchers bid to back-run the
  liquidations it enables, with the standard feed as fallback, and is read like any feed [S30]. As
  cross-checks they behave like standard feeds. Using SVR for liquidations (and sharing the
  recaptured value) is a later choice (LD50). On Base, the standard feeds are used.
- **HyperCore's oracle.** Validators publish each perp's oracle price every 3 seconds as a weighted
  median of eight exchanges and Hyperliquid's spot; for HYPE, external venues are left out until
  they have enough liquidity [S32]. So for HYPE it is a second view of mostly Hyperliquid's own
  market, read free from HyperEVM at a gas cost of `2000 + 65 × (input + output bytes)` [S32]. There
  is no XAUT perp (PAXG only), so it is not used for XAUT0.
- **Missing cross-check.** A cross-check older than its own heartbeat counts as missing: new risk
  pauses for that collateral, liquidations and settlements continue on Pyth alone.
- **L2 sequencer (Base; Robinhood once a feed exists).** While the feed reads "down", and for 3,600
  seconds after it comes back (Chainlink's example grace period [S10]), the contracts allow no new
  risk and no price-mode liquidation above a health of 0.95, so borrowers who could not reach the
  chain get time to add collateral. Repaying and adding collateral stay open.

**EVM price mirror (testnets only).** A `NiaraPriceMirror` contract on each testnet, written by a
relayer that reads the mainnet feeds through public RPC (free):
- each value carries the source chain id, the feed address, Chainlink's `roundId`, the answer, its
  `updatedAt`, the mainnet block number and the time it was read; the contract refuses a `roundId`
  that does not increase;
- **checkable exactly:** anyone can call `getRoundData(roundId)` on the mainnet feed and compare; a
  mismatch gets the relayer key revoked by the multisig, as on Solana;
- **staleness on testnet:** the relayer re-reads every 60 s; the testnet limit is 120 s since the
  read, and the testnet buffer of §3.1.3 uses the feed's deviation threshold in place of Pyth's 0.5%
  (0.3% for cbBTC on Base, 0.5% elsewhere), because a Chainlink value can lag the market by up to its
  deviation threshold between updates;
- for HyperEVM's precompile, the value is read at a stated mainnet block; the checker repeats the
  call at that block where the RPC keeps history, otherwise compares within a minute (NL28);
- compiled out of mainnet builds and labelled in the app, as on Solana (§3.1.2, §8.3).

### 3.2 Price rules in the program

For every price-dependent instruction (open a loan, borrow more, withdraw collateral, liquidate):

1. **Right source.** Mainnet: a Pyth Pro message for the feed id in `RiskConfig`, verified in the
   same transaction, by CPI to the Pyth Pro program on Solana (with the ed25519 instruction it
   requires) [S16] or by a call to the Pyth Pro contract on an EVM chain [S31]. Testnet: a
   `MirroredPrice` account owned by the mirror program, or the `NiaraPriceMirror` contract on an
   EVM testnet, for that feed (§3.1.2, §3.1.6). Anything else fails.
2. **Fresh.** Mainnet: no older than **10 s** (proposal; the Starter plan updates every second
   [S17]). Testnet: no older than **120 s** (§3.1.3).
3. **Never backwards.** The program stores the last publish time it accepted per feed and refuses an
   older one: this closes Pyth's "choose a historical update" attack.
4. **Confidence.** `conf / price ≤ 1%` to open, borrow or withdraw; `≤ 2%` to liquidate. Above that,
   those actions pause for that collateral until the interval narrows (Pyth's pause guidance).
   Repaying and adding collateral **never** need a price and never pause. On mainnet, if the Pyth
   Pro message carries no confidence field, the best bid stands for `price − conf` (Pyth's example
   request shows price, best bid and best ask [S17]; NL19).
5. **Conservative values.** Collateral for opening, borrowing and withdrawing: the lowest of
   `price − conf`, `ema_price − ema_conf` where an EMA exists, and the price of each fresh
   cross-check of that chain (§3.1.6: Chainlink on every chain; HyperCore's oracle for HYPE).
   Collateral for liquidation: `price − conf` (the spot
   lower bound: a real crash must be liquidated without an hour's lag). On testnet the parameters
   carry the buffer of §3.1.3.
6. **Depeg circuit breakers.** If CBBTC/USD and BTC/USD differ by more than 2%, no new loans or
   withdrawals against cbBTC. If USDT/USD or USDC/USD is below 0.98, no new loans in that currency.
   Debt is always valued at **1 dollar per token** or more (never less: a depegged loan currency
   does not make a borrower look healthier).
7. **Stale feed.** No price-dependent action at all. The market's interest keeps accruing; repaying
   and adding collateral stay open.
8. **Cross-provider guard (mainnet).** If Pyth and a fresh cross-check of that chain (§3.1.6)
   differ by more than 2% for a collateral or currency, new risk pauses for it until they agree
   again; a missing cross-check pauses new risk too, never liquidations or settlements.
9. **L2 sequencer (Base, and Robinhood Chain once a feed exists).** While the sequencer is down and
   for 3,600 s after it returns, no new risk and no price-mode liquidation above a health of 0.95
   (§3.1.6).

### 3.3 LTV, liquidation threshold and bonus: from the rating (LD8)

`health = Σ(collateral value × liquidation threshold) / debt`. A position is liquidatable when
`health < 1`. The parameters come from the collateral's NCR grade, lowered by its stress limits
(§2.7.5), and on testnet by the heartbeat buffer (§3.1.3):

| Collateral | NCR | Max LTV at opening (mainnet / testnet) | Liquidation threshold (mainnet / testnet) | Liquidation bonus | Close factor |
|---|---|---|---|---|---|
| cbBTC (Solana, Base) | BBB (A after NL8) | 50% / 49% (A: 62% / 61%) | 62% / 61% (A: 72% / 71%) | 10% (A: 7.5%) | 50% |
| SOL (Solana) | AA (A before LF18) | 63% / 61% | 77% / 75% | 6.0% | 50% |
| HYPE as WHYPE (HyperEVM) | A, provisional | 60% / 58% | 72% / 70% | 7.5% | 50% |
| XAUT0 (HyperEVM, Solana) | BBB, provisional | 50% / 49% | 62% / 61% | 10% | 50% |

The gap between the two is the borrower's cushion: from cbBTC's 50% the price can fall by 19%
before liquidation starts, from SOL's 63% by 18%, from HYPE's 60% by 17%, from XAUT0's 50% by 19%;
each exceeds that asset's 1-in-100 day (10.4%, 17.0%, 15.7%, 6.3%, §2.7.7). The first pass proposed
60% / 75% / 5% for cbBTC and 50% / 65% / 7.5% for SOL, without a method; those numbers are
replaced. The liquidation simulations of §9.1 still check them before devnet.

P2P direct and Niara-direct price-mode loans use the same `RiskConfig` (both parties accept the
protocol's parameters, which are **stored in the loan at origination** and do not change for that
loan, I4).

### 3.4 Partial liquidation

- A liquidator repays at most the **close factor** (50%) of the debt per call and receives
  collateral worth `repaid × (1 + LB)`, at the liquidation price of §3.2, where `LB` is the
  liquidation bonus of the position's grade (§2.7.5).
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
same instruction as anyone), as Aave's liquidations are open to anyone. The liquidator receives
collateral, so for cbBTC and SOL no eligibility check is needed; closed tokens never use price mode
(§2.5).

### 3.6 Bad debt in a market

When a position's collateral is gone and debt remains:
1. The **market's insurance reserve** (filled by part of the market's reserve factor, §5.3) covers
   it first.
2. The rest is **written off** against that market only: `market_value` falls, and each of that
   market's lenders loses in proportion to their shares. Other markets are not touched (§1.4). The
   program emits `BadDebtRecorded`.
3. Niara does not promise to cover losses. The deposit screen says so in plain words (§8).

---

## 4. Term mode (LF10, decided 2026-12-14)

- **Maturity.** Chosen per loan: a term bucket (proposal: 7, 30, 90 or 180 days; at most 365) from
  the start, written into the loan.
- **No price during the term.** No oracle is read during a term loan: price falls cannot liquidate
  it. Collateral cannot be withdrawn early either (the lender priced the loan on that collateral).
- **Max LTV at origination:** the term-mode formula of §2.7.5, with the loan's own rate and term.
- **Grace period.** Repayment is still accepted for a grace period after maturity (proposal: 3
  days), and after it, **until someone settles**. Interest keeps accruing at the loan's rate until
  repayment or settlement (LF20, §5.5). Whether a late margin is added on top is open (LD51;
  proposal: none, because the settlement penalty already prices the default).
- **Early repayment.** Always allowed, with interest only until the repayment and no penalty
  (decided, LF20; §5.5). Partial repayments are allowed and release collateral in proportion
  (proposal, LD10), so a borrower who repaid most of a loan does not lose all the collateral for
  the last part.
- **At an unpaid maturity: settlement, as decided (LF10).** Once the grace period ends, anyone (the
  borrower, the lender, a keeper) may call `settle_default`:
  1. `D` = principal outstanding + interest accrued up to the settlement (§5.5). The penalty is the
     liquidation bonus `LB` of the collateral's grade, fixed in the loan at origination (I4).
  2. `P` = the conservative price at that moment (§3.2 rule 5); for a Niara token, the lower of its
     24-hour and 7-day Exchange TWAPs (§3.1.5). The price is the one at the call, and the first call
     settles; Niara's keeper calls as soon as the grace period ends, so neither party can hold out
     for a price that suits it.
  3. The lender receives `min(collateral, D × (1 + LB) / P)` of the collateral; **the rest goes back
     to the borrower**. The lender's part rounds up, within the collateral (against the party in
     default).
  4. If the collateral is worth less than `D × (1 + LB)`, the lender receives all of it and the
     shortfall ends there (non-recourse, proposal, LD34): a decentralized protocol has no way to
     collect more.
  5. **No valid price** (stale feed, or a TWAP that fails its tests): the collateral is sold by a
     **descending-price auction** for the loan currency (proposal: it starts at the last valid
     price + 10%, falls linearly to half of that price over 48 hours, then stays there); the first
     buyer takes it all; the lender receives up to `D × (1 + LB)` in dollars, the borrower the rest.
  6. **In a pool market** the lender is the market, whose lenders hold dollars, so settlement is a
     **maturity liquidation**: anyone repays `D` to the market and receives collateral worth
     `D × (1 + LB)`; the rest goes back to the borrower. The borrower's outcome is the same as in
     P2P; the market is paid in dollars and the liquidator earns the penalty.
- **Why the penalty is the liquidation bonus:** one number per collateral for both modes. It pays
  the lender (or the liquidator) for taking collateral instead of dollars, and it is the discount a
  liquidator gets in price mode.
- **Closed tokens (D5):** where allowed (§2.5), the lender who may receive them must hold the
  issuer's eligibility attestation, checked at acceptance.

---

## 5. Interest and fees

### 5.1 The rate formula (LF9; LD11, LD28, LD29)

For a position in market *m* (a loan currency and a collateral *c*):

`r = B + S(grade of c) + curve_m(U_m)`

- `B` = the benchmark (below), the same for every market;
- `S` = the spread of the collateral's NCR grade (table below);
- `curve_m(U)` = the market's utilization charge: `slope1 × U / U*` for `U ≤ U*`, and
  `slope1 + slope2 × (U − U*) / (1 − U*)` above, with `U* = 90%`, `slope1 = 2%` and
  `slope2 = 40%` per year (proposal; per market, changed as in §2.7.6).

Supply rate `= r × U × (1 − reserve_factor)`. Rates are per year (APR); accrual is per second
(§1.4).

**Two curves compared, from their official docs.**

| | Morpho AdaptiveCurveIRM [S21] | Aave v3, two slopes [S22] |
|---|---|---|
| Shape | a curve around a target utilization of 90%: at 100% the rate is 4 times the rate at target, at 0% a quarter of it (curve steepness 4) | `base + slope1 × U / U_opt` up to the optimal usage ratio, then `+ slope2 × (U − U_opt) / (1 − U_opt)` |
| Level | the rate at target moves by itself: with utilization held at 100% it doubles in 5 days (its fastest), at 95% in 10 days; at 45% it halves in 10 days. Initial 4%, bounds 0.1% to 200%, adjustment speed 50 per year | set per reserve by governance (`setReserveInterestRateData`); moves only when governance changes it |
| Who can change it | nobody: a market's interest model is immutable, and the AdaptiveCurveIRM is the only one governance has approved | Aave governance |
| Values today | — | Aave v3 Ethereum, read 2026-12-14 [S23]: USDC and USDT optimal 90%, base 1%, slope1 3.7%, slope2 10%; cbBTC optimal 80%, base 0.25%, slope1 4%, slope2 60%; WBTC 80%, 0.25%, 2.5%, 300% |
| At low utilization | down to a quarter of the rate at target, which can be below the risk-free rate | never below `base` |

**Choice (LD11): Aave's two-slope shape, with its base anchored on the benchmark plus the rating's
spread, inside Morpho's isolated markets.** The founder's formula already says where the level
comes from: the benchmark plus the spread. Morpho's adaptive mechanism exists to find that level by
itself; next to an explicit benchmark it would drift away from it, and it makes today's rate depend
on the market's history, which is hard to say in plain words. Aave's shape with `base = B + S`
keeps the borrow rate at or above the benchmark plus the spread at any utilization, follows market
rates every day through `B`, and can be said as "SOFR, plus the risk of what you locked, plus a
charge when the market is almost fully lent" (§8). From Morpho come the isolated markets and the
90% target: Niara does not lend collateral out, so a market can run close to full, the argument
Morpho's docs make for its own markets [S21]; Aave's stablecoin reserves on Ethereum also use 90%.

**The benchmark (LD28).**

| Candidate | Official source | Published | What it measures | Value |
|---|---|---|---|---|
| SOFR (overnight) | Federal Reserve Bank of New York | each business day, about 8:00 a.m. ET [S18] | volume-weighted median of overnight Treasury repo; $3,222 billion on 2026-12-11 | 4.13% (2026-12-11) |
| 30-day SOFR Average | New York Fed | each business day, shortly after SOFR [S18] | SOFR averaged over 30 days, as the New York Fed computes it | **3.96913%** (2026-12-14) |
| EFFR (Fed Funds) | New York Fed | each business day, about 9:00 a.m. ET, for the prior business day [S18] | volume-weighted median of overnight fed funds; $95 billion on 2026-12-11; target range 4.00–4.25% | 4.14% (2026-12-11) |
| 3-month T-bill (13 weeks) | US Treasury, daily bill rates [S19] | each business day | yield of 13-week bills | 4.26% discount, 4.36% coupon-equivalent (2026-12-11) |

**Choice: the New York Fed's 30-day SOFR Average.** SOFR rests on by far the largest volume (over
$3 trillion a day, against about $95 billion for fed funds), the New York Fed publishes it daily
with percentiles and a free API, and the 30-day average removes month-end spikes and keeps one
day's error small. It lags the overnight rate: the New York Fed's data show the target range moving
from 3.75–4.00% to 4.00–4.25% on 2026-12-10, and on 2026-12-11 overnight SOFR was 4.13% while the
average was 3.97%; the average catches up within the month. The 13-week bill matches a 90-day loan
better, but it is the yield of one security; it is the last fallback.

- **How it reaches the chain.** There is no free on-chain feed: Pyth has no SOFR account on Solana
  (§3.1.1), Pyth's rates come only with its Pro plan (§3.1.4), and Chainlink's Solana feeds include
  no rate. So a **benchmark keeper** posts it once per business day with
  `post_benchmark(value, source_id, effective_date)` into `BenchmarkRate`.
- **Who updates it.** A dedicated keeper key that can write only that account, set and rotated by
  the multisig. Testnet and mainnet use the same path and the same real published value (on testnet
  labelled "SOFR (New York Fed), posted by Niara").
- **Pyth later, as a check.** Pyth's rates feeds come with its Pro plan only (§3.1.4), and its
  `InterestRate.SOFR` feed is overnight SOFR, not the 30-day average (Hermes feed list [S9]). If
  Niara buys that plan, the program can verify a Pyth-signed overnight SOFR message and refuse a
  keeper posting that strays from it by more than the Fed's last move; the 30-day average stays
  the rate.
- **On-chain bounds.** A posting is accepted only if its effective date is later than the stored
  one, its value is between 0% and 15%, and it moves at most 25 basis points from the last posting
  (a 30-day average absorbs even a 50 bp move of the overnight rate at under 2 bp a day:
  50 / 30). A larger
  move or a change of source needs a multisig co-signature, without timelock: rates must keep
  flowing.
- **Checkable.** Anyone can compare `BenchmarkRate` with the New York Fed's API [S18]; a public
  monitor alerts on a mismatch; a correction applies from the next accrual, never backwards.
- **Fallbacks, in order:** (1) the 30-day SOFR Average; (2) if the New York Fed stops publishing
  it, EFFR; (3) if both stop, the 13-week bill, coupon-equivalent (Treasury); (4) with no source,
  the last value holds, flagged stale, and after 10 business days new borrowing pauses (the LF7
  path). Interest keeps accruing at the last value.

**The spread by rating (LD29, proposal).** It pays for what the benchmark does not: losses when a
liquidation falls short, the collateral's illiquidity, and the market's insurance reserve. To be
calibrated by the simulations of §9.1.

| NCR | AAA | AA | A | BBB | BB | B to D |
|---|---|---|---|---|---|---|
| Spread over `B` | 1.00% | 1.50% | 2.25% | 3.50% | 5.00% (P2P term mode only) | not eligible |

**Why CPI is not added on top.** A nominal rate such as SOFR already contains the inflation the
market expects: nominal ≈ real rate + expected inflation. Adding CPI would charge inflation twice.
CPI is also monthly and looks backwards: November's figure comes out in December.

**Where CPI is shown.** Next to every rate, the app shows the **real rate**, `r − CPI year on year`
(an approximation), and the keeper posts US CPI-U (BLS, all items, not seasonally adjusted [S20])
once a month, for display only. It is also a **sanity bound**: if `B − CPI y/y` leaves the range
−4% to +6%, a review is opened (a wrong posting, or a new regime); nothing changes automatically.

**Worked example with today's benchmark (2026-12-14).**
- `B` = 3.96913% (30-day SOFR Average, effective 2026-12-14 [S18]), about 3.97%.
- USDC/cbBTC market, cbBTC at BBB: `S` = 3.50%, so `B + S` = 7.47%.

| Utilization | 0% | 50% | 75% | 90% | 95% | 100% |
|---|---|---|---|---|---|---|
| Borrow rate (per year) | 7.47% | 8.58% | 9.14% | 9.47% | 29.47% | 49.47% |

- At 75% utilization, with a 10% reserve factor, lenders earn `9.14% × 0.75 × 0.90` = **6.17%**.
- USDT/SOL market, SOL at AA (since LF18): `B + S` = 5.47%, and **7.14%** at 75% utilization
  (at A, as in the second pass, it was 6.22% and 7.89%). A USDC/WHYPE market on HyperEVM (HYPE at
  A) would be 6.22% and 7.89%.
- CPI-U was 336.040 in November 2026 and 324.122 in November 2025 [S20]: **+3.68%** in a year.
  Real benchmark ≈ 3.97% − 3.68% = **0.29%**; real borrow rate in the cbBTC market at 75% ≈ 9.14% −
  3.68% = **5.46%**. Inside the sanity bound.

### 5.2 P2P direct and Niara-direct: fixed rate per loan

- The rate (bps per year) is fixed at origination: agreed by the two parties for P2P direct
  (inside the bounds of §1.8), or `r_direct` for Niara-direct (§1.7). It never changes for that
  loan.
- **Reference rate.** The app shows next to each offer the reference rate `B + S` for the
  collateral's grade, and how far the offer is from it. The P2P rate stays free inside the on-chain
  bounds; the program enforces the grade's eligibility (§2.7.4).
- **Accrual on-chain:** simple interest per second on the principal outstanding,
  `interest = principal × rate_bps × Δt / (10,000 × 31,536,000)`, computed in u128 (uint256 on EVM)
  and **rounded up** (the borrower pays the rounding, never the lender). Repayments pay interest
  first, then principal. Accrual stops at repayment or settlement (§5.5).
- Every such loan has a maturity, in both modes. In price mode, a loan still unpaid at maturity
  (after the grace period) becomes **liquidatable regardless of its health**, so the lender is paid
  in dollars, not in collateral; its interest accrues until that liquidation (§5.5).

### 5.3 Niara's fee (LD12)

- **P2P direct (decided, LF22):** **0.5% of the principal**, once, at origination, in the loan
  currency (§1.8); who pays is pending (LD43). It replaces the second pass's proposal of 10% of the
  interest. The on-chain fee rate is a constant with a compiled maximum (proposal: 1%), like the
  Exchange's `MAX_FEE_BPS`.
- **Niara-direct:** no fee; Niara earns the interest (§1.7).
- **Pool:** each market's **reserve factor** (proposal: 10% of interest), split between that
  market's insurance reserve (proposal: half) and Niara's treasury.
- **Currency (LF11):** fees stay in the loan's currency (USDT or USDT0 for USDT loans, USDC for USDC
  loans), with no conversion on-chain. Where a user pays a fee directly, USDT comes first and the
  other accepted assets of that chain (§2.8) are valued as in §5.4. Turning them into USDT is a
  treasury operation, not a user's.
- No liquidation fee to Niara at launch, and no origination fee on pool or Niara-direct loans
  (proposal): simpler to explain.

### 5.4 Fee assets (LF11; LD36, LD37)

Read on Solana mainnet on 2026-12-14 (slots 481,548,074 and 481,554,253, `getParsedAccountInfo`;
no mint has Token-2022 extensions); "plain account" = a key with no program or multisig behind
it, as in §2.1; mint addresses from each issuer's official page.

| Asset | Where it lives; Solana mint (official source) | Program, decimals | Freeze authority (on-chain) | Mint authority (on-chain) | Oracle | Accepted on Solana |
|---|---|---|---|---|---|---|
| **USDT** | `Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB` (Tether [S26]) | SPL Token, 6 | SPL multisig **2-of-3** `Q6XprfkF8RQQKoQVG33xT88H7wi8Uk1B1CC7YAs69Gi` | the same multisig | none needed (valued at $1); Pyth USDT/USD, sponsored, for the depeg check | **yes, first priority** |
| **XAUT** | XAUT itself lives on Ethereum (`0x68749665FF8D2d112Fa859AA293F07A622782F38`) and BNB Smart Chain (Tether [S26]). On Solana only as **XAUT0**, the omnichain XAUT of the TENET Network (in its docs' words, "Tether's omnichain token infrastructure", on LayerZero's OFT standard): `AymATz4TCL9sWNEEV9Kvyz45CHVhDZ6kUgjTJPzLpU9P` (TENET deployments [S26]); 2,327.31 XAUT0 on Solana | SPL Token, 6 | SPL multisig **1-of-2** `9FJsE8HkoJgxbbydk2R1Gc3hUruNJWwXR6AKYZWWY7Sy` | the same multisig | Pyth XAUT/USD exists but is **not sponsored** (mainnet account 130 days stale); XAU/USD (spot gold) is sponsored; on testnet the mirror copies Chainlink XAUT/USD from HyperEVM (§3.1.2) | **yes, as XAUT0** (LF19), with the 1-of-2 authority disclosed; also collateral (§2.8) |
| **USDC** | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`; devnet `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` (Circle [S27]) | SPL Token, 6 | SPL multisig **2-of-4** `7dGbd2QZcCKcTndnHcTL8q7SMVXAkp688NTQYwrRCrar` | SPL multisig 2-of-4 `BJE5MMbqXjVwjAF7oxwPYXnTXDyspzZyt4vwenNw5ruG` | valued at $1; Pyth USDC/USD, sponsored, for the depeg check | yes |
| **BTC** | on Solana as **cbBTC**, the chosen BTC (LD5): `cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij` (Coinbase [S1]); no devnet mint | SPL Token, 8 | **plain account** `DSFAkPhfrSR95J9oq9Sh8rUetbj5vgFmwiSuHw6rAVnz` | plain account `CTQE6PMesbH4szKR9Nk5moj9WWUr9MVGP734wYX9wy3p` | Pyth CBBTC/USD (paid API on mainnet, mirror on testnet); Chainlink BTC/USD on Solana | yes, as cbBTC |
| **SOL** | native; wrapped SOL mint `So11111111111111111111111111111111111111112` | SPL Token, 9 | **none** | none | Pyth SOL/USD (sponsored); Chainlink SOL/USD | yes |
| **HYPE** | **not on Solana**: HYPE is Hyperliquid's native token, on HyperCore and as the gas token of HyperEVM [S28]; Hyperliquid's docs name no Solana token | — | — | — | Pyth HYPE/USD exists, not sponsored on Solana (mainnet account 27 days stale) | **no** on Solana; **yes on HyperEVM** as WHYPE (LF19, §2.8.3) |
| **EURC** | `HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr`, the same address on devnet (Circle [S27]) | SPL Token, 6 | SPL multisig **2-of-4** `6FF2CPcL6fat16QVJH6W27DeBcX7TSqbwY3a5wtyVJLC` | SPL multisig 2-of-4 `Hy9168u7b2Toujh8SJKtKK8DWbyaBbXPzxm337R4o4XY` | Pyth EURC/USD (sponsored); Chainlink EURC/USD on Solana (180 s / 0.3%) | yes |

On testnet the fee assets are the wallet's existing test mints (`program-v2-spec.md` §15.7: the
Exchange's mock USDT, Token-2022; "Niara test USDC" and "Niara test EURC"), SOL, and a Niara TEST
mint for cbBTC and, since LF19, one for XAUT0, all valued at the mirrored mainnet prices (§3.1.2).
Circle's own devnet USDC (`4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` [S27]) is not the app's
test mint. HYPE is not on Solana, on any cluster.

**Fee assets on the other chains** follow the same rule (official only, LF19) and are listed per
chain in §2.8.1: Base USDC (USDT absent), EURC, cbBTC; HyperEVM USDT0 (if LD40), USDC, WHYPE,
XAUT0; Tempo USDT0 (if LD40); Robinhood Chain none (LD41). The valuation below is the same on every
chain, with that chain's prices (§3.1.6).

**How a fee paid in another asset is valued (LD37, proposal).**
1. The fee is a USD amount `F` (for example the share of interest of §5.3), computed first.
2. USDT and USDC pay it at $1 per token, as debt is valued (§3.2 rule 6); a currency below 0.98 is
   refused and the other is offered.
3. Any other asset `a` pays `amount = ceil(F × (1 + h_a) / P_a)`, where `P_a` is the conservative
   price at payment, `min(price − conf, ema_price − ema_conf)`, under the same freshness and
   confidence rules as a loan (§3.2), and `h_a` is the conversion haircut (Niara's cost to turn it
   into USDT; proposal: SOL 0.5%, EURC 0.3%, cbBTC 1.0%, XAUT0 1.5%, HYPE 1.0%). XAUT0 is valued
   at the lower of Pyth XAUT/USD and XAU/USD, both through the paid API on mainnet (and Chainlink
   XAUT/USD as the cross-check on HyperEVM).
4. **Slippage bound for the payer.** The payer signs a maximum amount in (the quote plus 0.5%,
   proposal). If the price moved and the program computes more, the transaction fails and nothing
   is paid.
5. **Fail closed to USDT.** Without a fresh price, or with confidence over 1%, only USDT and USDC are
   accepted.
6. Amounts round up (the payer pays the rounding). The event `FeePaid` records the asset, the
   amount, the price and its publish time.

**Why USDT stays first priority.**
- It is the founder's decision (LF11) and Niara's fee currency across products ("USDT preferred",
  `program-v2-spec.md` CC2; the Exchange's fee mint, reused here, §1.1).
- It needs no price: a USDT fee has no oracle, no stale-price failure and nothing to manipulate.
- It needs no conversion: no haircut, no slippage, nothing for the treasury to sell.
- The payer usually holds it already: loans are in USDT or USDC.
- So the app preselects USDT and shows it first; another asset appears only when the payer chooses
  "pay with another asset".

**The second pass's two conflicts, resolved by LF19 (2026-12-16).** HYPE is accepted where it is
native: on Hyperliquid, held on HyperEVM as WHYPE (now one of Niara's chains, LF21), and nowhere
else, so there is no bridged copy. XAUT is accepted where Tether or its official infrastructure
issues it: XAUT0 on Solana (mint and freeze by a **1-of-2** multisig: one key can freeze or mint)
and on HyperEVM (owner a 3-of-5 Safe, with a blocklist), both disclosed in the app (§8.1 step 5c);
on testnets as Niara TEST XAUT0 (§2.8.6). Base, Robinhood Chain and Tempo carry neither (§2.8.1).

### 5.5 Interest accrual: early repayment and overdue loans (LF20; LD10, LD51)

**The rule (decided, LF20).** Interest accrues from the moment the money is received **until the
debt is repaid**, never for time not used: a 4-month loan repaid in month 3 pays 3 months of
interest. **After an unpaid maturity it keeps accruing**, at the loan's rate, **until repayment or
settlement**. Settlement (term mode) or the liquidation that repays the debt (price mode) stops it.

**How the code applies it, the same on Solana and EVM:**
- **Fixed-rate loans** (P2P direct, Niara-direct): interest on the principal outstanding, per
  second, since the last repayment (§5.2). `Δt` ends at the transaction's own timestamp. Nothing
  stores "interest to maturity": there is no minimum interest, no prepayment penalty, no interest
  for the unused term.
- **Pool positions:** debt = scaled debt × the market's borrow index (§1.4). Repaying burns scaled
  debt, so a repaid position accrues nothing more. The index compounds at each market update.
- **After maturity and grace:** the same formula at the loan's rate; whether a late margin is added
  is open (LD51; proposal: none). Term mode accrues until `settle_default` (whose `D` includes
  interest to that second, §4) or repayment; price mode until the liquidation, each partial
  liquidation lowering the principal outstanding.
- **Order and rounding:** repayments pay interest first, then principal; interest rounds up, against
  the borrower (§7.3). A year is 365 days (31,536,000 s), also in leap years (proposal; written in the
  terms document, §7.8).

**Worked examples.** Unless said otherwise: 10,000 USDC lent at a fixed 8.00% a year for 120 days
(about four months), grace 3 days.

**1. Early repayment.**

| Repaid on | Days of interest | Interest | Total repaid |
|---|---|---|---|
| day 120 (maturity) | 120 | 10,000 × 8% × 120 / 365 = **263.01** | 10,263.01 |
| day 90 (early) | 90 | 10,000 × 8% × 90 / 365 = **197.26** | 10,197.26 |

Repaying on day 90 saves 65.75, the interest of the 30 days not used.

**2. Partial repayment, then early repayment.** 5,000 repaid on day 30, the rest on day 90.
- Day 30: interest accrued 65.75 is paid first; 4,934.25 goes to principal, which falls to
  5,065.75; 49.34% of the collateral is released (LD10).
- Day 90: interest on 5,065.75 for 60 days = 66.62; the final payment is **5,132.37**.
- Total interest **132.37**, against 197.26 with one repayment on day 90.

**3. Overdue, then repaid.** Maturity day 120, grace to day 123, nobody settles, the borrower repays
on day 125: interest 10,000 × 8% × 125 / 365 = **273.97**, total 10,273.97. The 5 days after
maturity cost 10.96 at the loan's rate; the second pass's late margin (+2% a year for the late
days) would add 2.74 (LD51).

**4. Overdue, term mode, settled.** The same loan in term mode against 0.60 cbBTC (BBB, penalty
`LB` = 10%). At origination, with cbBTC at 46,577, the LTV was 35.8%, under the term-mode limit of
36% for 120 days (which uses the 180-day bucket, §2.7.5). The keeper settles when the grace ends, on
day 123, at a conservative price of 44,000:
- `D` = 10,000 + 10,000 × 8% × 123 / 365 = **10,269.59**; interest stops here.
- The lender receives collateral worth `D × 1.10` = 11,296.55, that is 11,296.55 / 44,000 =
  **0.256740 cbBTC**.
- The borrower gets back **0.343260 cbBTC** (worth 15,103.44 at that price) and keeps the 10,000.

**5. Overdue, price mode, liquidated.** The same loan in price mode, unpaid after grace, becomes
liquidatable whatever its health (§5.2). A liquidator acts on day 130: the debt then is 10,000 +
284.93 = **10,284.93**; the liquidator repays it (an overdue loan may be liquidated in full, not
only by the close factor: proposal, LD10) and receives collateral worth that plus the penalty; the rest of the collateral returns to the borrower. Interest stops at the liquidation.

**6. Pool, variable rate, repaid early.** 10,000 USDT borrowed from the USDT/SOL market (SOL at AA)
and repaid on day 90.
- If the rate stays at 7.14% (75% utilization, §5.1): **177.61** of interest, compounding hourly
  through the index (176.05 as simple interest); 237.52 if the position stayed open 120 days.
- If utilization rises to 90% on day 45 and the rate to 7.47%: **181.75**.
- In both cases interest stops on day 90, when the position is repaid.

---

## 6. Who may borrow and lend (LF6; LD18, LD19, LD38)

**Open roles (LD38, decided by LF6).** Every role is permissionless: any wallet on any of the five
chains (a Niara Wallet or any wallet of the compatibility list, LF21) may borrow, lend (P2P direct or
in a market), liquidate, settle a matured term loan and buy at an auction, with no attestation, as on Aave, the benchmark, where liquidations are open to anyone (§3.5). The Wallet
keeps no KYC (D1) and the program stores no personal data.

**The gate stays in the code, switched off.** The program keeps one check per role and per market:
a minimum SAS attestation level (`kyc-kyb-design.md` §5) in `Config`/`Market`, set to "none" at
launch. Turning it on is a configuration change through the timelock (§7.6), never immediate, and
it never touches a position already open (I4): an open loan can always be repaid, topped up,
liquidated and settled. It exists so that a market can later serve a token whose issuer requires
identified holders, without a new program.

| Role | At launch | Gate |
|---|---|---|
| Borrower (P2P or market) | any wallet | off; settable per market through the timelock |
| P2P direct lender | any wallet | off |
| Market lender (deposit) | any wallet | off |
| Niara-direct lender | only the treasury vault, through the offer key within on-chain limits (§1.7) | — |
| Liquidator, `settle_default` caller, auction buyer | any wallet | none, ever (§3.5, §4) |
| Lender or buyer who would receive a closed token | holders of the issuer's eligibility attestation only (D5) | on for that token; closed tokens are not eligible as collateral until that layer exists (§2.5) |

**Minors (D4; LF17, decided 2026-12-16; LD18).** A minor's account in the Niara Wallet **cannot
borrow**, in any mode, even with the guardian's approval. It **may lend only with the guardian's
approval**: a P2P direct lend offer or a pool deposit from a minor's account needs, in the same
transaction, the guardian's approval through the wallet's approval rule (`required_approvals` with
the guardian's key, `kyc-kyb-design.md` D4), and the program refuses it without. The program
refuses any borrow from a wallet whose attestation marks a minor's account. Proposal: withdrawing
the minor's own deposit or cancelling the minor's own offer needs no guardian (it only reduces
risk); a minor's account never liquidates or buys at an auction (those acquire collateral).
This protects the Wallet's own minors' accounts; like any permissionless protocol, it cannot stop a
minor who uses some other wallet.

**Agents (LF16, decided 2026-12-16; LD19).** **Agents never take a loan on their own.** The Nia-Orb
(the wallet's assistant, still a placeholder in the app) may explain a loan, compare the three types
(§1.0) in the order of §1.7 rule 3, and **propose** a borrow, an offer or a deposit with its terms;
the user approves it with the passkey, on the same readable screen as any loan (§8). No agent key,
allowance or session can sign an origination, a lend offer or a deposit. Open within LD19
(proposal): the owner may allow an agent the **risk-reducing** actions only, repaying and adding
collateral within its allowance, so it can save a position from liquidation.

---

## 7. Security

### 7.1 Escrow invariants (checked by tests and the invariant fuzzer, §9.1)

- **I1 Solvency.** Every vault holds at least what the program's accounts say it holds: for each
  loan, `collateral vault ≥ loan.collateral`; for each market, `cash vault = recorded cash`.
- **I2 Closed list of exits.** Collateral leaves escrow only by: full repayment (to the borrower);
  withdrawal of the excess while healthy (price mode, to the borrower); liquidation (to the
  liquidator, bounded by §3.4, the rest to the borrower); default settlement (term mode, after
  maturity + grace: to the lender at most `D × (1 + LB)` at the conservative price, or through the
  auction or a maturity liquidation, **the rest to the borrower**, §4). Nothing else.
- **I3 No admin exit.** No admin, operator or multisig instruction moves user funds. The legal hold
  (§7.6) only blocks.
- **I4 Terms are fixed.** Rate, maturity, mode, collateral ratio and the risk parameters stored at
  origination (LTV, liquidation threshold, liquidation bonus) never change for an open P2P loan. A
  market position keeps the liquidation threshold and bonus stored at its last debt increase: a
  downgrade or a parameter change can never lower them for it (§1.4, §2.7.6); only its rate floats
  (§5.1).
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
- **EVM contract set (same rules, EVM tools).** A reentrancy guard on every external entry and
  state before transfers; `SafeERC20`-style calls that check return values; balance-delta checks on
  every incoming transfer, so fee-on-transfer and rebasing tokens are refused at listing; tokens with
  transfer hooks to the receiver (ERC-777 style) refused; TIP-20 tokens on Tempo accepted with the
  role checks of §2.8.5; the only external calls are to listed tokens, the Pyth Pro contract, the
  Chainlink feeds and (HyperEVM) the read precompile, which are views.

### 7.3 Rounding

Always against the party acting, never against the pool or the counterparty: debt and interest
round **up**; shares minted round **down**; shares burned round **up**; collateral released rounds
**down**; collateral seized in a liquidation rounds **down**. u128 intermediates, checked
arithmetic, no `unwrap` on user values, a property test for each rule.

### 7.4 Oracle attacks

| Attack | Defence |
|---|---|
| Old but valid update chosen on purpose | monotonic publish time per feed (§3.2 rule 3) |
| Stale feed (the BTC/USD and WBTC/USD cases, §3.1.1) | maximum age per cluster: 10 s on mainnet (paid API), 120 s on testnet (§3.2 rule 2); no price-dependent action without a fresh price |
| Wide or manipulated quotes | confidence limits; lower bound for collateral; EMA for opening; the lowest of price − conf, EMA and Chainlink (§3.2 rule 5) |
| One provider wrong | cross-provider gap above 2% pauses new risk (§3.2 rule 8) |
| Depeg of the collateral or loan token | token-specific feeds and the cross-checks of §3.2 rule 6 |
| Wrong feed or forged account | mainnet: Pyth Pro message verified by CPI to the Pyth Pro program; testnet: `MirroredPrice` owned by `niara_price_mirror`; feed id from `RiskConfig` |
| **Testnet mirror relayer** posts a wrong or invented price | the mirror is compiled out of mainnet builds (`devnet-mirror` feature); every posting names the mainnet account and slot it was read from; publish time only moves forward; a public checker compares samples with mainnet and a mismatch gets the relayer key revoked; the key writes only `MirroredPrice` (§3.1.2) |
| **Niara-token TWAP** pushed by thin trades | accumulators from on-chain Exchange settlements only; the lower of the 24 h and 7 d TWAPs; validity tests (settlements, volume, gaps); debt ceiling ≤ a third of the cost to move the price 10% (§3.1.5); no rating cap (LF18): the TWAP scores low on factor O |
| **Benchmark keeper** posts a wrong rate | bounds 0–15% and ±25 bp per posting, larger moves need a multisig co-signature; a public monitor compares with the New York Fed API (§5.1) |
| Thin-market manipulation | rating-based eligibility and caps per collateral (§2.7.4, §2.7.5) |
| Feed change by an insider | `RiskConfig` feed ids change only through the timelock (§7.6) |
| **EVM testnet mirror relayer** posts a wrong value | each value names the mainnet feed and `roundId`; anyone can compare it with `getRoundData` on mainnet; `roundId` only increases; key revoked on mismatch; compiled out of mainnet (§3.1.6) |
| L2 sequencer outage (Base; Robinhood Chain) | uptime feed check with a 3,600 s grace: no new risk and no liquidation above health 0.95 meanwhile (§3.2 rule 9); Robinhood's feed not confirmed (NL25) |
| HYPE priced by its own market | Pyth and Chainlink plus HyperCore's oracle as cross-checks, all leaning on Hyperliquid's market for HYPE, so the rating scores O = 4, not 5, and K reflects one venue (§2.7.7) |
| Issuer burn or pause on Tempo (`burnAt`, pause) | role holders read and published before listing, watched daily; vault balance compared with the records before each action; a shortfall pauses new risk and is booked as bad debt in that market only (§2.8.5) |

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

**Timelock (on-chain, queue → execute, cancellable, never shortened).** What goes through it:
risk parameters and ratings that loosen (§2.7.6), oracle feeds, exposure limits, curve and fee
rates, new markets and collateral, the Niara-direct allocation and limits when they rise (§1.7),
the attestation gate (§6), program and contract upgrades. **Lengths on mainnet (decided, LF15):
1 day for parameters, 7 days for upgrades**, on every chain: the same as Aave, the benchmark, whose
Level 1 proposals (listings, parameters, treasury) wait **1 day** and Level 2 (governance itself,
the AAVE token, the executors) **7 days** [S22]. **Testnet (proposal): 1 hour for parameters, 24
hours for upgrades**, so the path is exercised without slowing testing. A change that tightens risk
(a downgrade, a lower limit) is not delayed (§2.7.6), and lowering a liquidation threshold never
applies to an open position (I4), so a queued change can never liquidate one.

**One admin set per chain.** Squads v4 plus an on-chain timelock on Solana; a Safe plus a timelock
contract on each EVM chain, with the same signers (proposal), so a parameter change is proposed on
each chain and each waits its own timelock.

**Legal-order freeze (C1), the "legal hold".**
- `set_legal_hold(position or loan or offer, order_hash)`: the multisig, **no timelock**. It records
  the order's hash on-chain (C1) and emits `LegalHoldSet`.
- **Effect (proposal, LD15):** the held party's own rights stop: no collateral withdrawal, no new
  borrowing, no cancellation refund, no claim of repayments or surplus. Money due to the held party
  stays in program vaults. **Third parties' rights continue:** a P2P lender is still repaid and can
  still liquidate or settle at maturity; market lenders still withdraw; liquidations and
  settlements of a held borrower still happen, and the surplus stays held in escrow.
- `release_legal_hold`: queued through the **timelock** (C1), then executed.
- No other path: the hold never moves funds to Niara or anyone else. The audit checks that the
  no-timelock path can only set a hold (as C1 requires of the freeze).

**Emergency pause of new risk (LD13, decided by LF7).** "Pause fast, resume slow" (Exchange design
§9.1): a pause that stops **only new risk** (new offers, new loans, new borrowing, new deposits),
for the whole program, one market or one collateral, **without timelock**. It can **never** stop
repaying, adding collateral, cancelling one's own offers, withdrawing one's own healthy excess,
withdrawing from a market, liquidating, settling a matured term loan or claiming. This is Aave's
precedent: its Protocol Emergency Guardian, a 4-of-7 multisig, holds `EMERGENCY_ADMIN` and can
pause a market at once [S22], and a **frozen** Aave reserve "doesn't allow new supply or borrow but
allows repayments, liquidations and withdrawals" (`setReserveFreeze` [S22]), which is what this
pause does. Niara's pause has no equivalent of Aave's full pause (`setReservePause`, which also
stops repay and liquidation): stopping repayment would hurt borrowers. **Resume: without timelock
(decided, LF15)**, on mainnet and testnet, as Aave's emergency admin can also unpause at once
[S22]. The second pass's "pause fast, resume slow" now holds for **parameters** only: unpausing
restores the state before the pause and loosens nothing; any looser parameter still waits for the
parameter timelock. The pause key is the lending multisig, or a smaller pause-only multisig if the
founder prefers (LD14). The pause works per chain, per market or per collateral.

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
`Defaulted`, `DefaultSettled` (debt, penalty, price and its source and publish time, collateral to
the lender, collateral returned to the borrower), `AuctionStarted`, `AuctionFilled`,
`MarketDeposited`, `MarketWithdrawn`, `BadDebtRecorded`, `RatingPublished` (collateral, grade,
score, report hash), `BenchmarkPosted` (value, source, effective date), `FeePaid` (asset, amount,
price and publish time, §5.4), `LegalHoldSet`, `LegalHoldReleaseQueued`, `LegalHoldReleased`,
`ChangeQueued`, `ChangeExecuted`, `Paused`, `Resumed`; since the third pass also
`InviteOfferPosted` (offer, invitee address or invite key hash, §1.8), `OriginationFeePaid`
(loan, payer, amount, §5.3), `TreasuryLoanOriginated` and `TreasuryLimitsChanged` (§1.7). The EVM
contracts emit the same events as Solidity events. On testnets only, `niara_price_mirror` and
`NiaraPriceMirror` emit `MirrorPricePosted` (feed, mainnet account or contract, slot or `roundId`,
source label, §3.1.2, §3.1.6).

**In the Register (proposal, LD17):**
- The **canonical terms document** of each loan (parties' wallet addresses, amounts, rate, dates,
  mode, collateral, the plain-words risk text both saw) is built deterministically; its SHA-256 is
  stored in the `Loan` account at origination. The Register's indexer ingests `LoanOriginated` and
  the closing event (`Repaid`, `Liquidated` or `DefaultSettled`) and can issue the parties a W3C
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
| 3. Kind of loan | **Price-protected** — If the price of what you locked falls too much, part of it is sold to repay the loan. **Fixed date** — Price does not matter during the loan. If you don't repay by the date, the lender takes part of what you locked: enough to cover what you owe plus a penalty. The rest comes back to you. | **Protegido por preço** — Se o preço do que você travou cair demais, uma parte é vendida para pagar o empréstimo. **Data fixa** — O preço não importa durante o empréstimo. Se você não pagar até a data, quem emprestou fica com parte do que você travou: o bastante para cobrir o que você deve mais uma multa. O resto volta para você. |
| 4. Amounts | You lock **[amount]**. You receive **[amount]**. You repay **[amount]** by **[date]** (or interest that changes, for the pool). | Você trava **[valor]**. Você recebe **[valor]**. Você paga **[valor]** até **[data]** (ou juros que mudam, no fundo). |
| 4b. Rate | **[r]% a year** = the US dollar base rate (SOFR, [B]%) + the risk of what you lock (rating [grade], [S]%) + how much of this pool is lent ([u]% lent, [c]%). After US inflation ([i]% in a year): about **[r − i]%**. | **[r]% ao ano** = a taxa básica do dólar americano (SOFR, [B]%) + o risco do que você trava (nota [nota], [S]%) + quanto deste fundo está emprestado ([u]% emprestado, [c]%). Descontada a inflação americana ([i]% em um ano): cerca de **[r − i]%**. |
| 5a. Risk, price-protected | **If [asset] falls below [price], part of it will be sold to repay the loan, with a [x]% penalty. You lose that part.** You can avoid it by adding more [asset] or repaying some of the loan before that. | **Se o [ativo] cair abaixo de [preço], parte dele será vendida para pagar o empréstimo, com multa de [x]%. Você perde essa parte.** Para evitar, trave mais [ativo] ou pague parte do empréstimo antes disso. |
| 5b. Risk, fixed date | **If you don't repay [amount] by [date] (you have [n] more days after that), the lender receives [asset] worth what you owe plus a [x]% penalty, at the price at that moment. The rest of your [asset] comes back to you. If [asset] has fallen so much that it is not enough, the lender receives all of it.** You keep the dollars you received and owe nothing more. | **Se você não pagar [valor] até [data] (há mais [n] dias de tolerância), quem emprestou recebe [ativo] no valor do que você deve mais uma multa de [x]%, pelo preço daquele momento. O resto do seu [ativo] volta para você. Se o [ativo] tiver caído tanto que não baste, quem emprestou recebe tudo.** Você fica com os dólares que recebeu e não deve mais nada. |
| 5c. Who can freeze | Niara cannot move your locked [asset]. [Issuer] can freeze [token] tokens anywhere, including in this loan. | A Niara não pode mover o [ativo] travado. A [emissora] pode congelar tokens [token] em qualquer lugar, inclusive neste empréstimo. |
| 6. Confirm | I understand I can lose what I lock. **[Approve with passkey]** | Entendo que posso perder o que travar. **[Aprovar com a passkey]** |
| 7. Loan card | Health: **Safe** / **Watch** / **At risk** / **Being liquidated**. Buttons: Repay · Add collateral. | Situação: **Seguro** / **Atenção** / **Em risco** / **Em liquidação**. Botões: Pagar · Travar mais. |

### 8.2 Lend

| Step | EN | PT |
|---|---|---|
| 1. Start | **Lend dollars** — Earn interest on your USDT or USDC. | **Emprestar dólares** — Ganhe juros sobre seus USDT ou USDC. |
| 2a. Pool | Your money joins a pool lent to many people. **You may not be able to withdraw at once when most of the pool is lent out. If a borrower's collateral is not enough, the loss is shared by everyone in the pool, including you. Niara does not cover losses.** Each pool lends against one kind of collateral only ([asset]); a loss in another pool never reaches yours. | Seu dinheiro entra num fundo emprestado a muitas pessoas. **Talvez você não consiga sacar na hora quando a maior parte do fundo estiver emprestada. Se a garantia de alguém não bastar, o prejuízo é dividido entre todos do fundo, inclusive você. A Niara não cobre prejuízos.** Cada fundo empresta contra um único tipo de garantia ([ativo]); um prejuízo em outro fundo nunca chega ao seu. |
| 2b. Offer, price-protected | You lend at **[rate]** a year until **[date]**. If the borrower's collateral loses value, it is sold to repay you; in a fast crash you can still lose part of your money. | Você empresta a **[taxa]** ao ano até **[data]**. Se a garantia perder valor, ela é vendida para pagar você; numa queda muito rápida, você ainda pode perder parte do dinheiro. |
| 2c. Offer, fixed date | **If the borrower doesn't repay, you receive collateral worth what you are owed plus a [x]% penalty, not your dollars. If the collateral has fallen below that, you receive all of it: it may be worth less than you lent, and you may not be able to sell it quickly.** | **Se a pessoa não pagar, você recebe garantia no valor do que lhe devem mais uma multa de [x]%, não os seus dólares. Se a garantia tiver caído abaixo disso, você recebe toda ela: pode valer menos do que você emprestou, e talvez você não consiga vendê-la rápido.** |
| 3. Confirm | I understand I can lose part or all of what I lend. **[Approve with passkey]** | Entendo que posso perder parte ou tudo o que emprestar. **[Aprovar com a passkey]** |

### 8.3 Labels: prices, rating, fee

| Where | EN | PT |
|---|---|---|
| Any price on testnet (§3.1.2) | Mainnet price (Pyth), copied to the test network · [age] ago | Preço da mainnet (Pyth), copiado para a rede de teste · há [idade] |
| Test cbBTC on testnet | TEST cbBTC: a test token with no value | TEST cbBTC: token de teste, sem valor |
| Collateral rating (§2.7) | Niara rating **[grade]**: how safe this collateral is for a loan, from AAA (safest) to D. [Read why] | Nota Niara **[nota]**: quão segura esta garantia é para um empréstimo, de AAA (mais segura) a D. [Veja por quê] |
| Fee in another asset (§5.4) | Pay Niara's fee in **USDT** (recommended) · Another asset. You pay **[amount] [asset]** (≈ $[F] at $[price], including [h]% conversion cost), never more than **[max]**. | Pague a taxa da Niara em **USDT** (recomendado) · Outro ativo. Você paga **[valor] [ativo]** (≈ US$ [F] a US$ [preço], com [h]% de custo de conversão), nunca mais que **[máximo]**. |

### 8.4 Warnings before liquidation (LD23)

The Wallet has no email or phone (D1), so warnings need a channel the user chose: in-app banners on
every visit, and optional Web Push. Health levels: **Watch** below a health of 1.25, **At risk**
below 1.10 (proposals).

### 8.5 Third pass: loan types, invites, fees, minors, the Nia-Orb, chains

| Where | EN | PT |
|---|---|---|
| Choose the type (§1.0) | **From the pool** — available now, the rate changes over time. **From Niara** — Niara lends from its own funds; fixed rate, never below the pool's. **From someone you know** — a person you trust invites you; you agree the rate together. | **Do fundo** — disponível agora, a taxa muda com o tempo. **Da Niara** — a Niara empresta do próprio caixa; taxa fixa, nunca abaixo da do fundo. **De alguém que você conhece** — uma pessoa de confiança convida você; vocês combinam a taxa. |
| Lender creates an invite (§1.8) | **Lend to someone you know.** You lock **[amount]** now. Only the person with this invite can accept it, until **[date]**. Anyone who gets the link can accept it, so send it only to them. You can cancel at any time before they accept. | **Emprestar para alguém que você conhece.** Você trava **[valor]** agora. Só quem tiver este convite pode aceitar, até **[data]**. Qualquer pessoa que receber o link pode aceitar, então envie só para ela. Você pode cancelar a qualquer momento antes do aceite. |
| Borrower opens an invite | **[Name or address] offers to lend you [amount] at [rate]% a year until [date].** The usual rate for this collateral is about [ref]%. You lock **[collateral]**. The same rules as any Niara loan apply: [price-protected or fixed-date risk text of §8.1]. | **[Nome ou endereço] oferece emprestar [valor] a [taxa]% ao ano até [data].** A taxa usual para esta garantia é cerca de [ref]%. Você trava **[garantia]**. Valem as mesmas regras de qualquer empréstimo na Niara: [texto de risco de §8.1]. |
| Rate outside the band (§1.8) | This rate is **[below the US base rate / more than twice the usual rate]**. Check that it is what you agreed. | Esta taxa está **[abaixo da taxa básica americana / mais que o dobro da usual]**. Confira se é o que vocês combinaram. |
| The 0.5% fee (§5.3; payer pending, LD43) | Niara's fee: **[fee]** (0.5% of [amount]), paid once now, **by [you / the lender / the borrower]**. Not refunded if the loan is repaid early. | Taxa da Niara: **[taxa]** (0,5% de [valor]), paga uma vez agora, **por [você / quem empresta / quem pega emprestado]**. Não é devolvida se o empréstimo for pago antes. |
| Interest (§5.5) | You pay interest only for the days you use. If you repay on **[date]**, you pay **[interest]**. After **[maturity]**, interest keeps running until you repay or the loan is settled. | Você paga juros só pelos dias que usar. Se pagar em **[data]**, paga **[juros]**. Depois de **[vencimento]**, os juros continuam até você pagar ou o empréstimo ser liquidado. |
| Minor's account (§6) | Accounts of minors cannot borrow. Lending needs your guardian's approval: **[Ask [guardian] to approve]**. | Contas de menores não podem pegar emprestado. Emprestar precisa da aprovação do seu responsável: **[Pedir aprovação a [responsável]]**. |
| Nia-Orb proposal (§6) | Nia-Orb suggests: **[type], [amount] at [rate]%, collateral [asset]**. Nothing happens until you approve with your passkey. | A Nia-Orb sugere: **[tipo], [valor] a [taxa]%, garantia [ativo]**. Nada acontece até você aprovar com a sua passkey. |
| Chain (§1.6) | This loan lives on **[chain]**. Your collateral and the dollars stay on [chain]. | Este empréstimo fica na **[rede]**. Sua garantia e os dólares ficam na [rede]. |
| Test tokens (§2.8.6) | **TEST [asset]**: a test token with no value, priced at the real [asset]'s mainnet price. | **TEST [ativo]**: token de teste, sem valor, com o preço do [ativo] real na mainnet. |
| Issuer powers on Tempo (§2.8.5) | [Issuer] can pause [token] or burn it from any account, including this loan. | A [emissora] pode pausar o [token] ou queimá-lo de qualquer conta, inclusive deste empréstimo. |

---

## 9. Tests, audit and gates

### 9.1 Tests

| Layer | What |
|---|---|
| Program unit (Rust) | interest maths against a reference implementation (property tests over rates, amounts and times, including years); each rounding rule of §7.3; the curve; health; close factor and penalty; grace and maturity boundaries |
| Program integration (LiteSVM, as the wallet's tests) | every instruction's success and failure paths; CPI from `niara_wallet` through `InvokeAllowlisted`; both token programs; mint policy refusals |
| Invariant fuzzer | random instruction sequences (deposits, borrows, price moves, liquidations, holds, pauses, time jumps) checking I1 to I7 after each step (the Exchange's invariant fuzzer is the model) |
| Oracle | stale (10 s mainnet, 120 s testnet), older-than-last, wrong owner, wrong feed id, wide confidence, cross-provider gap, depeg cross-checks; Pyth Pro message verification by CPI (mainnet build) and `MirroredPrice` reads (devnet build) on the local validator |
| Price mirror | the mainnet build cannot read a `MirroredPrice` account (compiled out, `devnet-mirror` feature); publish time only moves forward; only the relayer key writes; the checker script finds a planted mismatch |
| Niara-token TWAP | accumulators from settlements only; each validity test (settlements, volume, gaps) refuses alone; min of 24 h and 7 d; NAV/TWAP gap pauses new risk |
| Benchmark keeper | bounds (0–15%, ±25 bp), dates only forward, co-signature path for larger moves, stale-source pause after 10 business days, accrual at the last value |
| NCR and parameters | `RiskConfig` values match the grade table of §2.7.5; a downgrade cuts new risk at once and leaves open positions' LT and LB unchanged (I4); an upgrade waits for the timelock; grade B or lower refuses every new loan |
| Term settlement | `settle_default` before grace ends fails; the split `min(collateral, D × (1 + LB) / P)` and the borrower's rest against a reference model (property tests, rounding up for the lender within the collateral); shortfall gives all to the lender; no valid price starts the auction; auction price path and fill; maturity liquidation in a market |
| Fee valuation | conservative price, haircut, rounding up; `max_amount_in` refusal; USDT/USDC only without a fresh price; a stablecoin below 0.98 refused |
| Adversarial | wash-trade price push on a Niara token (to show why it is excluded), dust griefing, frozen counterparty accounts (I6), liquidation front-running |
| Legal hold | a hold never moves funds; release cannot run before the timelock; third-party rights continue |
| Engine | loan book: rate-time priority, maker's rate, self-match, minimum notional, partial fills, restart and restore (as the engine's existing tests) |
| App | unit tests for the copy (EN/PT keys equal), e2e in Chromium, Firefox and WebKit for both flows, the risk texts and the passkey's readable terms |
| Economics | liquidation simulations over historical BTC, SOL, HYPE and gold price paths and measured DEX depth per chain, to check the grade parameters (§2.7.5, §3.3) and the spreads (§5.1) |
| EVM contracts (Foundry) | the same unit, integration and invariant suites as Solana (I1 to I7), run against forks of Base, HyperEVM, Robinhood Chain and Tempo with each deployment's flags; reentrancy and token-behaviour tests (fee-on-transfer, rebasing, blocklisted and paused tokens, TIP-20 `burnAt` on the escrow); a 3M-gas ceiling for every HyperEVM liquidation path |
| Cross-implementation | one table of scenarios (amounts, rates, times, prices) run on the Solana program and on the EVM contracts, which must give the same debts, splits and fees to the base unit |
| Interest accrual (§5.5) | the six worked examples as tests; no interest after repayment or settlement; accrual continues after maturity until either; partial repayment pays interest first |
| Loan types | P2P direct: only the invitee address or the invite-key signature can accept, a copied acceptance from another address fails, cancel always works, the 0.5% fee is charged once to the configured payer; Niara-direct: every limit of §1.7 refuses alone, the rate floor at the pool's rate, the offer key cannot move funds out of the treasury vault |
| Minors and agents | a minor's borrow always fails; a minor's lend without the guardian's approval fails, with it succeeds; an agent key cannot originate, offer or deposit |
| Testnet-only code | the mainnet builds refuse `MirroredPrice`, `NiaraPriceMirror` and every Niara TEST token; the EVM mirror refuses a non-increasing `roundId`; the checker finds a planted mismatch |
| Chain guards | Base sequencer down and grace: no new risk, no liquidation above health 0.95, repay always open |

### 9.2 Before devnet

- The proposals among LD1 to LD52 accepted or changed by the founder; LD31 (mainnet oracle tier)
  waits for the audit phase (LF14). Before each EVM testnet: LD40 and LD41 answered for that chain.
- Order of testnets (proposal): Solana devnet, then Base Sepolia, then HyperEVM testnet, then Tempo
  Moderato; Robinhood testnet only for the deployment path while LD41 is open.
- A program specification (accounts, seeds, instructions, errors, events) written in the style of
  `program-v2-spec.md` §15.6 and reviewed.
- Unit, integration and invariant tests green on a local validator with a mock oracle.
- Devnet has no sponsored Pyth feeds (§3.1.1, NL12 resolved), so the **price mirror** (§3.1.2) runs
  on devnet with its public checker, every price labelled "Mainnet price (Pyth), copied to the test
  network" (§8.3); the benchmark keeper posts the real SOFR average daily (§5.1).
- First NCR reports published for cbBTC (Solana and Base), SOL, HYPE and XAUT0 (§2.7.7), with the
  role holders of every listed token read on-chain (§2.8).
- The `/loans` page stays "under construction" until then.

### 9.3 Before mainnet

In the order of F10, plus what lending adds:
1. **The legal audit of F10**, whose report holds L24 to L43 (§11). This design does not weigh
   them (LF6), but F10 puts the legal audit first, so nothing is offered on mainnet before it (as
   the card waits for it, `program-v2-spec.md` §15.4).
2. **External audit** of `niara_lending`, the EVM contract set with each chain's flags, the
   wallet's `InvokeAllowlisted` glue and the Safe and Tempo account paths, by a firm with lending
   and oracle experience, plus an economic review of the parameters and of the Niara-direct limits.
3. **Multisig and timelock** live for the lending program (§7.6), with the legal-hold drill of
   `kyc-kyb-design.md` KP14.
4. **Pyth plan and licence** (NL16), settled at the audit phase (LF14): the paid tier that covers
   every feed the program and the contracts read on the five chains (CBBTC/USD is not sponsored),
   with on-chain use in its licence, and Pyth Pro verification tested on each mainnet; Chainlink cross-check feeds read; a backstop liquidator and monitoring running, low
   caps at launch, a bug bounty, an incident runbook.
5. cbBTC facts re-read from Coinbase's own pages (NL1) and DEX depth measured (NL8): this sets
   cbBTC's grade (BBB now, A at `D2` ≥ $2M, §2.7.7) and so whether it may enter a market.
6. The crypto-policy items of §7.7 done.

---

## 10. Decisions (LD1 to LD52)

"Decided" means fixed by a founder decision (§0.1); "proposal" means it waits for the founder.
Rows changed by the second pass (2026-12-14) are marked **(2nd pass)**, by the third pass
(2026-12-16) **(3rd pass)**.

**Open after the third pass, in the order they block work:** LD43 (who pays the 0.5% fee), LD40
(USDT0 as USDT on HyperEVM and Tempo), LD41 (Robinhood Chain without USDT or USDC), LD49 (caps
removed for every collateral, SOL to AA), LD45 and LD46 (Niara-direct limits and conflict rules),
LD47 and LD48 (P2P direct bounds and invites), LD50 (oracles per chain), LD51 (late margin), LD52
(Tempo token roles), LD39 and LD42 (later venues and cross-chain), and the proposals among LD1 to
LD38 still marked so.

| # | Decision | Status | Content |
|---|---|---|---|
| LD1 | Where the lending code lives | proposal | Separate program `niara_lending` (§1.1) |
| LD2 | How a Niara Wallet signs for lending; what counts against allowances | proposal | Wallet action `InvokeAllowlisted` with a compiled allowlist; collateral moves do not count, principal sent does (§1.2) |
| LD3 | P2P matching **(3rd pass)** | superseded for launch by LF22 | P2P is between people who know each other (§1.8); the board and auto-match of §1.3 become a possible later venue (LD39) |
| LD4 | Pool scope **(2nd pass)** | decided in shape by LF9; details proposal | Isolated markets, one per (loan currency, collateral), Morpho-style; price and term mode (LD35); non-transferable shares at launch; a market opens only for collateral rated A or better (§1.4, §2.7.4) |
| LD5 | BTC token **(3rd pass)** | **decided** (LF13) | cbBTC starts at BBB (P2P direct and Niara-direct, both modes), A once its depth `D2` reaches $2M (NL8), which opens the pool markets; the same per chain (Base: BBB provisional); tBTC, zBTC, WBTC, LBTC and xBTC not rated, not eligible (§2.2, §2.5, §2.7.7) |
| LD6 | Niara tokens **(3rd pass)** | **decided** (LF18) | The scorecard alone decides the grade, no caps; the TWAP price rules (LD33) and the TWAP debt ceiling stay as rules of the price (§2.4, §2.7.3) |
| LD7 | Oracles **(3rd pass)** | **decided** (LF8, LF14) | Testnet: the free on-chain path, through the mirror (LD30) on every chain; mainnet: the paid low-latency API (LD31) on every chain; price rules of §3.2 (§3.1, §3.1.6) |
| LD8 | Risk parameters **(2nd pass)** | proposal | From the rating (LD26), with the stress limits of §2.7.5; checked by the simulations of §9.1 (§3.3) |
| LD9 | Liquidators | proposal | Permissionless, plus a Niara backstop without privileges (§3.5) |
| LD10 | Term mode details **(3rd pass)** | settlement **decided** (LF10); early repayment and accrual **decided** (LF20); details proposal | Buckets 7/30/90/180 days (max 365; other terms use the next bucket up), 3-day grace, interest only until repayment or settlement (§5.5), proportional release on partial repayment, full liquidation of an overdue price-mode loan; max LTV from the term formula of §2.7.5 with the largest-fall rule (§4); late margin: LD51 |
| LD11 | Utilization curve **(2nd pass)** | shape **decided** (LF9); values proposal | Aave-style two slopes on top of benchmark + spread: kink 90%, slope1 2%, slope2 40% per year; reserve factor 10% (§5.1) |
| LD12 | Niara fee **(3rd pass)** | P2P direct fee and currency **decided** (LF22, LF11); payer LD43; rest proposal | P2P direct: 0.5% of the principal, once (compiled maximum 1%); Niara-direct: none (Niara earns the interest); pool: reserve factor 10% per market, half to that market's insurance; no liquidation fee; fees in the loan currency; direct fees USDT first (§5.3, §5.4) |
| LD13 | Emergency pause without timelock **(3rd pass)** | **decided** (LF7, LF15) | New risk only, per chain, program, market or collateral; never stops repay, top-up, withdrawal, liquidation, settlement or claims; **unpause without timelock** (§7.6) |
| LD14 | Lending multisig and timelocks **(3rd pass)** | mainnet lengths **decided** (LF15); rest proposal | Mainnet: 1 day for parameters, 7 days for upgrades, on every chain; 3-of-5 hardware keys, separate from the wallet admin, the same signers on each chain's Safe (proposal); a pause-only multisig optional; testnet 1 h for parameters and 24 h for upgrades (proposal) (§7.6) |
| LD15 | Legal-hold effects | proposal | Held party's rights stop; third parties' continue; surplus stays held (§7.6) |
| LD16 | Stablecoin depeg policy | proposal | Debt valued at ≥ 1 dollar per token; new loans in a currency below 0.98 pause (§3.2) |
| LD17 | Register | proposal | Terms hash on-chain; Register indexer issues credentials from events; party self-registration optional (§7.8) |
| LD18 | Minors **(3rd pass)** | **decided** (LF17); details proposal | A minor's account never borrows; it lends (P2P direct offer or pool deposit) only with the guardian's approval in the same transaction; withdrawing or cancelling its own needs none; it never liquidates or buys at an auction (§6) |
| LD19 | Agents **(3rd pass)** | **decided** (LF16); details proposal | Agents never originate, offer or deposit; the Nia-Orb explains and proposes, the passkey approves; the owner may allow an agent repay and add collateral only (proposal) (§6) |
| LD20 | Chains and same-chain loans **(3rd pass)** | chains **decided** (LF21); same-chain v1 set by the third-pass brief | One Solana program and one EVM contract set on Base, Robinhood Chain, HyperEVM and Tempo; collateral and loan on the same chain, for the five reasons of §1.6.4; launch status per chain in §1.6.2 |
| LD21 | D3 vs the Exchange's no-freeze-authority rule for Niara tokens (N37 of `kyc-kyb-design.md`) | proposal | For lending, irrelevant: the legal hold works without a mint freeze authority (§2.1, §7.6). The Exchange-wide question stays N37 |
| LD22 | Partial fills | proposal | One loan per lender, collateral in proportion (§1.3) |
| LD23 | Warning channel before liquidation | proposal | In-app banners plus optional Web Push; health levels 1.25 and 1.10 (§8.4) |
| LD24 | Fallback for term-mode default | **closed** | Superseded by LF10: the valuation with the excess returned is now the rule itself (§4, LD34) |
| LD25 | NCR: scale, scorecard **(3rd pass)** | caps removed (**decided**, LF18; scope LD49); rest proposal | AAA to D; weighted factors P, A, L, V, O, K, U (plus I, M, R, N for fixed income), anchored 0–5, with EVM and TIP-20 readings of A; one rating per token per chain; no caps; three eligibility rules from other decisions; D as an event (§2.7.1 to §2.7.3) |
| LD26 | Rating → eligibility and parameters **(3rd pass)** | proposal | Minimum BB to be listed (term mode only); BBB adds price mode for P2P direct and Niara-direct (no third-party-feed rule any more); A or better for pools; max LTV, LT, LB, supply cap (× `D2`) and debt ceiling per grade, with stress limits (§2.7.4, §2.7.5) |
| LD27 | Rating review and downgrades **(new)** | proposal | Daily monitoring; quarterly reviews for AAA to A, monthly for BBB, BB and Niara tokens; 24-hour event reviews; a downgrade cuts new risk at once, open positions keep their LT and LB; upgrades through the timelock (§2.7.6) |
| LD28 | Benchmark and keeper **(new)** | proposal (LF9 lists the candidates) | The New York Fed's 30-day SOFR Average, posted daily by a keeper key with on-chain bounds and a public check; fallbacks EFFR, 13-week bill, last value (pause after 10 business days) (§5.1) |
| LD29 | Spread by rating **(new)** | proposal | AAA 1.00%, AA 1.50%, A 2.25%, BBB 3.50%, BB 5.00% (§5.1) |
| LD30 | Testnet price mirror **(new)** | proposal (LF8 fixes the free path) | `niara_price_mirror` copies real mainnet Pyth (and Chainlink BTC/USD for cbBTC) prices to devnet, labelled, checkable, compiled out of mainnet (§3.1.2) |
| LD31 | Mainnet oracle provider and tier **(3rd pass)** | provider proposal; tier settled at the audit phase (**decided**, LF14; NL16) | Pyth Pro on all five chains (one contract address on the four EVM chains), Chainlink Data Feeds as cross-check; Starter ($500/month) or Pro (from $2,500/month) depending on the licence for on-chain use (§3.1.4, §3.1.6) |
| LD32 | Testnet buffers **(new)** | proposal | Staleness limit 120 s; LT and max LTV lowered by `0.5% + 3σ99√(120 s/yr)`: cbBTC 1 point, SOL 2 points (§3.1.3) |
| LD33 | Niara-token price **(new)** | proposal | On-chain TWAP from Exchange settlements (an Exchange program change), the lower of 24 h and 7 d, validity tests, debt ceiling ≤ C10/3, min(NAV, TWAP) for fixed income (§3.1.5) |
| LD34 | Term-mode settlement **(new)** | rule **decided** (LF10); mechanics proposal | Permissionless `settle_default` after grace at the conservative price; penalty = the grade's LB fixed at origination; excess to the borrower; shortfall non-recourse; descending-price auction without a valid price; maturity liquidation in markets (§4) |
| LD35 | Term mode in markets **(new)** | proposal | Allowed per loan, term-mode debt capped at 30% of the market's deposits (§1.4) |
| LD36 | Fee assets per chain **(3rd pass)** | **decided** (LF11, LF19) except USDT0 (LD40) and Robinhood (LD41) | Official only, per chain (§2.8.1): Solana USDT (first), USDC, EURC, SOL, cbBTC, XAUT0; Base USDC, EURC, cbBTC; HyperEVM USDT0 (LD40), USDC, WHYPE, XAUT0; Tempo USDT0 (LD40); Robinhood none (LD41); authorities disclosed (§5.4) |
| LD37 | Fee valuation **(new)** | proposal | `ceil(F × (1 + h) / P)` at the conservative fresh price, haircuts per asset, payer's `max_amount_in` (quote + 0.5%), USDT/USDC only without a fresh price (§5.4) |
| LD38 | Who may use the program **(new)** | **decided** (LF6) | Every role permissionless; attestation gate kept in the code, off at launch, settable only through the timelock (§6) |
| LD39 | Open P2P venue between strangers **(3rd pass)** | proposal | Not at launch (LF22); the offer board and engine auto-match of §1.3 stay designed and can be added later on the same accounts |
| LD40 | USDT0 as "USDT" on HyperEVM and Tempo **(3rd pass)** | **founder** (the wallet's T11) | Proposal: accept. TENET lists USDT0 and XAUT0 in one set of deployments as Tether's omnichain infrastructure [S26, S35], and LF19 accepts XAUT0 on that basis; without USDT0, Tempo has no loan currency and HyperEVM only USDC (§2.8) |
| LD41 | Robinhood Chain without USDT or USDC **(3rd pass)** | **founder** (the wallet's T12) | Proposal: deploy the contracts, open no market; either accept USDG (Paxos) as loan and fee currency there, or wait for an issuer-official USDT or USDC (§2.8.4) |
| LD42 | Cross-chain loans **(3rd pass)** | proposal | Not in v1; not before six months of single-chain mainnet; then only with the conditions of §1.6.5 (rated messaging layer, liquidation on the collateral chain alone, release by proof, wider parameters) |
| LD43 | Who pays the 0.5% P2P direct fee **(3rd pass)** | **pending founder answer** (LF22) | Borrower (deducted from what they receive) or lender (escrowed on top of the principal); both are supported by the same `Loan` field (§1.8) |
| LD44 | Niara-direct custody **(3rd pass)** | proposal | Treasury vault owned by the program/contracts; the treasury multisig (3 of 5, separate from the lending admin) funds and defunds; an offer key posts and cancels within limits and cannot move funds out (§1.7) |
| LD45 | Niara-direct exposure limits **(3rd pass)** | proposal | ≤ `A` in total; 2% per borrower; 25% / 10% / 5% per collateral by grade and ≤ 50% of its debt ceiling; term mode ≤ 50%; ≤ 5% of `A` per Niara product (a limit on Niara's own book, not a grade cap) (§1.7) |
| LD46 | Niara-direct rate and conflict rules **(3rd pass)** | proposal | `r_direct = max(B + S + curve(U_T), r_pool)`; same rules; no steering; rating information barrier and second reviewer; no priority in liquidations or losses; public book (§1.7) |
| LD47 | P2P direct rate bounds **(3rd pass)** | proposal | On-chain 0% to 60% a year; app warnings below `B` or above twice `B + S`; 0% allowed (§1.8) |
| LD48 | P2P direct invites **(3rd pass)** | proposal | Bound to an address or to a one-time invite key; expiry ≤ 7 days; no on-chain negotiation; one offer, one loan; the fee not refunded on early repayment (§1.8) |
| LD49 | Scope of "no caps" **(3rd pass)** | **founder to confirm** | LF18 names Niara's products; the design removes caps for every collateral, so Niara's products are never treated more leniently; effect: SOL A → AA (max LTV 59% → 63%, LT 72% → 77%, spread 2.25% → 1.50%) (§2.7.3, §2.7.7) |
| LD50 | Oracles per chain **(3rd pass)** | proposal | Pyth Pro primary everywhere; Chainlink cross-checks per chain; HyperCore's oracle for HYPE; Base sequencer guard; EVM testnet mirror from the same chain's mainnet; Chainlink SVR for liquidations considered later (§3.1.6) |
| LD51 | Late margin after maturity **(3rd pass)** | proposal | None: interest continues at the loan's rate until repayment or settlement (LF20); the penalty at settlement prices the default; the alternative is the second pass's +2% a year for the late days (§4, §5.5) |
| LD52 | Tempo TIP-20 tokens **(3rd pass)** | proposal | List a TIP-20 token only with every role holder (pause, `burnBlocked`, `burnAt`) read and published; watch role events daily; vault balances checked against records before every action (§2.8.5) |

---

## 11. Legal questions for the legal report only (L24 to L43)

**Not weighed in this design (LF6).** No section above depends on these answers; they are kept here
only as the annex that `docs/kyc-kyb-design.md` §13.2 points to, for the legal report. They
continue that list (L1 to L23) and go to the same legal audit (F10). Where a rule is cited, its text was read on the official site (Appendix B); where it is not,
the question does not assume it exists.

| # | Question |
|---|---|
| L24 | **Lending activity.** Is matching loans between users (P2P) an activity that needs authorization in Brazil, for example as a *sociedade de empréstimo entre pessoas* (SEP)? The SEP was created by Res. CMN 4.656/2018; the BCB's consolidated text indicates that the resolution was later revoked and replaced (Res. CMN 5.050/2022 is cited for this), which we could not confirm (NL13). Which rule applies today, and does it apply when the loans are in stablecoins with crypto collateral and Niara never holds the funds? |
| L25 | **The pool.** Are pool deposits a *captação* that only financial institutions may do, or a collective investment (fund, *contrato de investimento coletivo*) under the CVM? Are pool shares securities, transferable or not? |
| L26 | **Interest limits.** Decreto 22.626/1933 (Lei de Usura) art. 1 forbids interest above twice the legal rate in any contract; Lei 14.905/2024 art. 3 lists obligations it no longer applies to (between legal entities; credit instruments or securities; financial institutions and other BCB-authorised institutions; financial and capital markets) [S11]. Does the cap apply to P2P loans between individuals on Niara? To pool loans? And Código Civil art. 591 presumes interest in a loan for economic purposes, at the legal rate of art. 406 when none is agreed (as amended by Lei 14.905/2024): is a stablecoin loan a *mútuo* of fungible things (art. 586)? |
| L27 | **Term mode and the *pacto comissório*.** Código Civil art. 1.428 makes void a clause that lets a pledge, antichresis or mortgage creditor keep the collateral if the debt is not paid at maturity; art. 1.365 does the same for fiduciary ownership [S12]. Term mode as decided on 2026-12-14 (LF10, §4): at an unpaid maturity the lender receives collateral worth the debt plus a penalty, valued at the price at that moment, and the excess returns to the borrower (or, without a valid price, an auction). Is that valid under these rules? Does it matter that the collateral is a crypto token held by a program and not by the creditor? |
| L28 | **Liquidation.** Is an automatic, out-of-court sale of collateral by anyone (permissionless liquidators) at a discount valid, and is the penalty a *cláusula penal* limited by Código Civil art. 412 (not above the principal obligation) and art. 413 (equitable reduction) [S12]? Late interest in the grace period: what limits apply? Are liquidators unregistered intermediaries? |
| L29 | **Identification per role.** Which level (P0 to P3 of `kyc-kyb-design.md` §5) does each role need: borrower, P2P lender, pool lender, liquidator? The design opens every role to any wallet, with an attestation gate kept in the program but switched off (LF6, §6): is that acceptable, and for which roles or markets should the gate be on? Can the Wallet stay without KYC (D1) when it holds loan positions? |
| L30 | **Consumer law and disclosures.** Is the borrower a consumer and Niara a supplier (CDC)? Which disclosures are required before contracting (total cost, schedule, risks), in what form, and is the plain-words text of §8 enough? |
| L31 | **Minors.** The founder decided (LF17) that a minor of 8 to 17 (D4) never borrows and lends only with the guardian's approval (§6). Is a minor's loan of stablecoins, approved by the guardian in the same transaction, a valid act of the minor assisted or represented by the guardian, and does it need anything more (for example a judicial authorisation for acts beyond ordinary administration)? |
| L32 | **Legal hold on a loan.** Under Lei 13.810 (and other orders), when the borrower's assets are frozen, may the lender still be repaid, liquidate or claim the collateral (third-party rights), and what happens to the surplus? The reverse when the lender is the frozen party. Is LD15 acceptable? |
| L33 | **Agents.** The founder decided (LF16) that agents never take a loan on their own: the Nia-Orb explains and proposes, and the user approves with the passkey. When an agent repays or adds collateral within limits the user set on-chain, is that a mandate, and who is liable for a wrong proposal the user approved? |
| L34 | **Collateral that is a security or a closed token.** When a Niara token changes hands on default, is that a transfer of a security that needs the issuer's or a registrar's involvement? For closed tokens (D5), who must identify the lender who receives them, and before when? |
| L35 | **Issuer freezes.** Who is liable when an issuer (Coinbase for cbBTC, Tether, Circle) freezes a loan's escrow, so that a repayment, liquidation or claim cannot happen? Is disclosure (C4) enough? |
| L36 | **Tax.** Does IOF on credit operations apply, and who would collect it when Niara does not hold the funds? Income tax on interest received by lenders: who withholds or reports? Crypto-transaction reporting duties to Receita Federal for loans? (No rule is assumed here.) |
| L37 | **Credit records.** Are loan and default records credit information under the *cadastro positivo* rules, and may or must Niara report them? LGPD basis for keeping loan records tied to an attestation. |
| L38 | **Other countries.** Offering loans to residents of the US, the EU and Argentina: licensing (for example US state lending licenses), consumer-credit rules, and whether geographic limits are needed at launch. |
| L39 | **Advertising.** Can the app show a "Loans" area and say what the product will do (the `/loans` page) before any authorization, and with which wording? (The page today offers nothing and shows no numbers.) |
| L40 | **Niara as a lender (Niara-direct, §1.7).** Niara lends stablecoins from its own treasury against crypto collateral. Is that a credit operation that only a financial institution (or an SCD) may carry out habitually in Brazil, and does it change if the treasury is held by a non-Brazilian Niara entity? Which disclosures apply when the platform operator is also a lender next to users' offers? |
| L41 | **The 0.5% P2P direct fee (§1.8, LD43).** A fee charged by the platform on the principal of a loan between two people who know each other: is Niara then an intermediary of credit (L24), does the fee count in the borrower's total cost for Decreto 22.626/1933 or consumer-law purposes when the borrower pays it, and does who pays it (LD43) change that? |
| L42 | **Other chains, other operators.** The same loans run on Base, Robinhood Chain, HyperEVM and Tempo (LF21, §1.6). Does a chain's operator matter legally: for example Robinhood Chain's sequencer excludes transactions linked to sanctioned addresses [S33], and Tempo's token roles let an issuer burn from an escrow [S34]? Who is liable to a lender or a borrower when such a rule blocks a repayment, a liquidation or a claim (compare L35)? |
| L43 | **Users who connect another wallet.** A user may borrow or lend from any wallet on the compatibility list, not only the Niara Wallet (LF21). Do the answers to L29 (identification per role) and L30 (disclosures) change when Niara's app shows the loan but the user signs with a third-party wallet? |

---

## Appendix A: NOT CONFIRMED register

| # | Item | How to check |
|---|---|---|
| NL1 | cbBTC custody, mint/redeem rules, freeze or blocklist terms, audits: coinbase.com/cbbtc, its proof-of-reserves page and the help pages returned HTTP 403 to our reader; their content was seen only through search results | Read coinbase.com/cbbtc, coinbase.com/cbbtc/proof-of-reserves and Coinbase's terms in a browser; ask Coinbase who holds `DSFAkP…` and under what policy it is used |
| NL2 | BiT Global's role in WBTC custody (not named on wbtc.network) | wbtc.network/about; BitGo announcements |
| NL3 | cbBTC contract address on Base. **Partly resolved 2026-12-16:** `0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf` read on Base (symbol cbBTC, supply 48,964.53) and named by Chainlink's Base feed list [S30]; Coinbase's own page still refused our reader | coinbase.com/cbbtc in a browser |
| NL4 | ~~Chainlink feeds on Base for cbBTC/USD and USDC/USD~~ **Resolved 2026-12-16:** cbBTC/USD `0x07DA0E54543a844a80ABE69c8A12F22B3aA59f9D` (1,200 s / 0.3%) and USDC/USD `0x7e860098F58bBFC8648a4311b374B1D669a2bc6B`, from Chainlink's reference data directory and read on Base [S30] (§3.1.6) | — |
| NL5 | Content of the WBTC Solana audit by ChainSecurity (PDF linked from wbtc.network, not text-readable here) | Open the PDF |
| NL6 | How LBTC reaches Solana (native or bridged) and its Solana audits | docs.lombard.finance Solana SDK pages and audits page |
| NL7 | zBTC's Solana mint address as an official statement (seen only inside a swap link), Guardian count, freeze powers | docs.zeusnetwork.xyz (redirects to GitBook) |
| NL8 | DEX depth for cbBTC, SOL and the other BTC tokens on Solana, and (third pass) for cbBTC on Base, WHYPE on HyperEVM (and HYPE on HyperCore spot) and XAUT0 on HyperEVM and Solana. **Now drives cbBTC's grade:** factor L is provisional at 3; `D2` ≥ $2M makes it 4 and cbBTC A (§2.7.7) | Measure quotes for large sizes on the main Solana DEXes (price impact at 2%, both sides) before setting §2.7.5 and §3.3 |
| NL9 | ~~Pyth data access~~ **Resolved 2026-12-14:** Hermes's latest-price endpoint needs a key (401 without one); sponsored feeds are pushed by Pyth, and running one's own pusher needs a Pyth Pro API key [S15]; Business plans Starter $500/month and Pro from $2,500/month [S17]. The licence question moves to NL16 | — |
| NL10 | ~~Chainlink Data Feeds on Solana mainnet~~ **Resolved 2026-12-14:** docs.chain.link/data-feeds/solana and the reference-data directory list 14 mainnet feeds with addresses, heartbeat and deviation [S24] (§3.1.1) | — |
| NL11 | Switchboard on Solana. **Partly resolved 2026-12-14:** programs and Surge tiers read from Switchboard's official docs source on GitHub [S25]; docs.switchboard.xyz still does not resolve; On-Demand feed parameters (`max_stale_slots`, `min_samples`, variance) and which of our feeds exist not checked | Switchboard's docs site when it resolves; ask Switchboard |
| NL12 | ~~Pyth sponsored feeds on Solana devnet~~ **Resolved 2026-12-14:** devnet is not in Pyth's sponsored list [S15]; the shard-0 accounts on devnet show BTC and SOL fresh, USDC, USDT and XAU about 11–17 minutes old and not updating in a 6-minute sample, CBBTC, XAUT, HYPE and EURC days to months old, SOFR and EFFR absent (§3.1.1) | — |
| NL13 | Res. CMN 5.050/2022 and the current status of Res. CMN 4.656/2018 for SEPs (BCB search pages need JavaScript) | normativos.bcb.gov.br in a browser |
| NL14 | Threshold's November 2026 tBTC bridge pause post-mortem and "exit-only" notice (headlines only) | threshold.network blog |
| NL15 | Full vs partial Pyth verification: the security trade-off (deferred by the docs to the Rust SDK) | Pyth Solana receiver SDK docs |
| NL16 | Pyth licence: whether a lending program's on-chain use (liquidations, settlements) is "non-display" use that needs the Pro plan, or is covered by Starter (which lists display rights only) [S17] | Ask Pyth before mainnet (KYB comes first anyway) |
| NL17 | Chainlink Data Streams price for Solana (the billing page says "contact us") [S24] | Ask Chainlink |
| NL18 | S&P Global's rating definitions (spglobal.com returned 403 to our reader); only the shape of the AAA-to-D scale is borrowed, no definition is quoted | Read S&P's "Ratings Definitions" in a browser |
| NL19 | Pyth Pro payload on Solana: whether it carries a confidence interval and an EMA (the documented example shows price, best bid, best ask and exponent) [S16] | Pyth Pro docs for the Solana payload; ask Pyth |
| NL20 | Who pushes the mainnet CBBTC/USD account (fresh, 130 s and 219 s old in our reads, but not sponsored) and whether that continues | Read the account's update transactions; ask Pyth |
| NL21 | XAUT0 on Solana: who the two keys of the 1-of-2 mint and freeze multisig are, and Tether's freeze policy for XAUT0 | Tether / USDT0 docs; ask Tether |
| NL22 | Pyth's `InterestRate.Index.RSOFR` and `InterestRate.Index.1MSOFR`, listed as "added" on the sponsored-feeds page without a description [S15]: what they measure and where | Ask Pyth |
| NL23 | cbBTC on Base: its owner, master minter, pauser, blacklister and proxy admin are each an externally owned account (read 2026-12-16); who holds those keys and under what policy is not stated by Coinbase in anything we could read | Coinbase's cbBTC pages in a browser; ask Coinbase |
| NL24 | cbBTC on Tempo (`0x20c0…c412ec89d0c08be5`, 18.24 supply, in Tempo's token list [S34]): whether Coinbase issues it, and who holds its TIP-20 roles (pause, mint, `burnBlocked`, `burnAt`); the role-event query was refused by the RPC's 100,000-block limit | Coinbase; a paged log query of the role events from the token's creation block |
| NL25 | A Chainlink L2 sequencer uptime feed for Robinhood Chain: none listed in Chainlink's Robinhood feed list [S30]; Robinhood's docs do not name one [S33] | Ask Chainlink and Robinhood; until then, Robinhood Chain opens no price-mode market (§3.2 rule 9) |
| NL26 | The token contracts that Chainlink's Robinhood feeds (CBBTC/USD, USDC/USD, USDT/USD, USDG/USD) refer to: no issuer-official cbBTC, USDC or USDT on Robinhood Chain was found in issuer pages or Robinhood's contracts page [S27, S33] | Circle's and Tether's address lists when they add Robinhood Chain; Coinbase; Robinhood |
| NL27 | XAUT0 and USDT0 on HyperEVM: who may add an address to the blocklist (`isBlocked`), and under what policy; the owner is a 3-of-5 Safe `0xb64a89ad…c541` whose signers are not named | TENET / USDT0 docs; ask Tether |
| NL28 | Whether the HyperEVM RPC serves `eth_call` at past blocks for the HyperCore oracle precompile (`0x…0807`), which the mirror checker needs to compare a mirrored round with the source at the same block (§3.1.6) | Test against the public RPC and a full node before the mirror goes live |
| NL29 | Tether's XAUT reserve and attestation reports (factor P of XAUT0 is provisional at 4) | tether.to / gold.tether.to reports, read in a browser |

---

## Appendix B: Sources

On-chain reads (Solana mainnet, `api.mainnet-beta.solana.com`, `getAccountInfo` / `getMultipleAccountsInfo`,
finalized, 2026-12-13): mints of §2.1 (slots 481,076,118 to 481,076,160), their authorities, the
wrapped SOL mint (slot 481,077,724), and the Pyth shard-0 price accounts derived from the push-oracle
program `pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT` (slot 481,076,755). Pyth feed names and ids from
Hermes `GET /v2/price_feeds` (official Pyth API).

Second pass, 2026-12-14: Pyth shard-0 price accounts for BTC, CBBTC, SOL, USDC, USDT, XAUT, XAU,
HYPE, EURC, SOFR and EFFR on mainnet (slot 481,546,435, 20:44Z) and on devnet
(`api.devnet.solana.com`, slot 533,105,736), parsed as `PriceUpdateV2`; a devnet cadence sample (12
reads, 30 s apart); the fee-asset and loan-currency mints and their authorities on mainnet (slots
481,548,074 and 481,554,253) and devnet; Aave v3 on Ethereum mainnet by `eth_call` at block
26,631,003 (data provider `0x0a16f2FCC0D44FaE41cc54e079281D84A363bECD`, interest rate strategy
`0x9ec6F08190DeA04A54f8Afc53Db96134e5E3FdFB`, addresses from the BGD Labs address book [S23]).

Third pass, 2026-12-16, about 09:00 to 09:16Z: EVM reads by `eth_call`, `eth_getCode`,
`eth_getStorageAt` (EIP-1967 slots) and `eth_getLogs` at these blocks: Base 71,108,127; Base Sepolia
72,450,664; Robinhood Chain 139,384,799 (`rpc.mainnet.chain.robinhood.com`, chain id 4663); Robinhood
Chain testnet 165,710,197; HyperEVM 54,040,741; HyperEVM testnet 72,394,008; Tempo 54,104,125; Tempo
testnet 49,244,728. Read: the tokens of §2.8 (symbol, decimals, supply, roles, proxy admin), the
Chainlink and Pyth contracts and feeds of §3.1.6 (latest round, age, decimals), the Base sequencer
uptime feed, and the HyperCore oracle precompile on HyperEVM and its testnet. Volatility from
Hyperliquid's daily candles for HYPE (2024-12-05 to 2026-12-14) and Coinbase's PAXG-USD (2025-05-08 to
2026-12-15), computed as in the second pass (which these scripts reproduce for BTC and SOL falls).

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
- [S15] Pyth, sponsored feeds (feed list per chain, heartbeat and deviation, price pusher): https://docs.pyth.network/pro/sponsored-feeds (read 2026-12-14)
- [S16] Pyth Pro on Solana: https://docs.pyth.network/pro/use-prices-on-blockchain/solana ; contract addresses: https://docs.pyth.network/pro/contract-addresses ; on-chain fees: https://docs.pyth.network/pro/on-chain-fees
- [S17] Pyth plans and prices: https://app.pyth.com/products?audience=business&billing=monthly (Business: Starter, Pro) ; https://app.pyth.com/products?billing=monthly (individual plans) (read 2026-12-14; prices change, re-read before buying)
- [S18] Federal Reserve Bank of New York: SOFR https://www.newyorkfed.org/markets/reference-rates/sofr ; SOFR Averages and Index https://www.newyorkfed.org/markets/reference-rates/sofr-averages-and-index ; EFFR https://www.newyorkfed.org/markets/reference-rates/effr ; Markets Data API: https://markets.newyorkfed.org/api/rates/secured/sofr/last/5.json , https://markets.newyorkfed.org/api/rates/secured/sofrai/last/2.json , https://markets.newyorkfed.org/api/rates/unsecured/effr/last/3.json
- [S19] US Treasury, daily Treasury bill rates (2026, CSV): https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/2026/all?type=daily_treasury_bill_rates&field_tdr_date_value=2026&page&_format=csv
- [S20] US Bureau of Labor Statistics, CPI-U all items, US city average, not seasonally adjusted (series CUUR0000SA0): https://api.bls.gov/publicAPI/v1/timeseries/data/CUUR0000SA0
- [S21] Morpho, AdaptiveCurveIRM: https://docs.morpho.org/learn/concepts/blue/irm ; technical reference: https://docs.morpho.org/developers/contracts/irm.md ; interest rates: https://docs.morpho.org/developers/blue/concepts/interest-rates.md
- [S22] Aave v3 docs: interest rate strategy https://aave.com/docs/aave-v3/smart-contracts/interest-rate-strategy.md ; Pool configurator (pause, freeze) https://aave.com/docs/aave-v3/smart-contracts/pool-configurator.md ; ACL manager (EMERGENCY_ADMIN) https://aave.com/docs/aave-v3/smart-contracts/acl-manager.md ; governance, timelocks and Guardians https://aave.com/docs/ecosystem/governance.md
- [S23] Aave v3 on Ethereum, on-chain reads (block 26,631,003) with addresses from the BGD Labs Aave address book: https://raw.githubusercontent.com/bgd-labs/aave-address-book/main/src/AaveV3Ethereum.sol ; https://aave.com/docs/reference/addresses.md
- [S24] Chainlink: Data Feeds on Solana https://docs.chain.link/data-feeds/solana ; reference data directory (the feed list the docs page shows) https://reference-data-directory.vercel.app/feeds-solana-mainnet.json and https://reference-data-directory.vercel.app/feeds-solana-devnet.json ; Data Streams billing https://docs.chain.link/data-streams/billing ; supported networks https://docs.chain.link/data-streams/supported-networks ; Solana on-chain verification https://docs.chain.link/data-streams/reference/data-streams-api/onchain-verification.md
- [S25] Switchboard, official docs source on GitHub (docs.switchboard.xyz did not resolve, NL11): https://github.com/switchboard-xyz/gitbook-on-demand (Solana programs, Surge tiers and prices)
- [S26] Tether: supported protocols (USDT on Solana; XAUT on Ethereum and BNB Smart Chain) https://tether.to/en/supported-protocols/ ; TENET Network docs, deployments (XAUT0 on Solana) https://docs.tenet.network/technical-documentation/deployments.md and https://docs.tenet.network/api/deployments?product=xaut0
- [S27] Circle: USDC contract addresses https://developers.circle.com/stablecoins/usdc-contract-addresses ; EURC contract addresses https://developers.circle.com/stablecoins/eurc-contract-addresses
- [S28] Hyperliquid docs: HyperEVM https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm.md ; Wrapped HYPE https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/wrapped-hype.md ; HyperCore overview https://hyperliquid.gitbook.io/hyperliquid-docs/hypercore/overview.md
- [S29] Coinbase Exchange public market data, daily candles for BTC-USD, SOL-USD and (third pass) HYPE-USD and PAXG-USD: https://api.exchange.coinbase.com/products/BTC-USD/candles , https://api.exchange.coinbase.com/products/SOL-USD/candles , https://api.exchange.coinbase.com/products/HYPE-USD/candles and https://api.exchange.coinbase.com/products/PAXG-USD/candles (granularity 86,400 s)
- [S30] Chainlink: reference data directory per network https://reference-data-directory.vercel.app/feeds-ethereum-mainnet-base-1.json , https://reference-data-directory.vercel.app/feeds-ethereum-testnet-sepolia-base-1.json , https://reference-data-directory.vercel.app/feeds-hyperliquid-mainnet.json , https://reference-data-directory.vercel.app/feeds-robinhood-mainnet.json , https://reference-data-directory.vercel.app/feeds-tempo-mainnet.json ; SVR feeds https://docs.chain.link/data-feeds/svr-feeds ; L2 sequencer uptime feeds [S10] (read 2026-12-16)
- [S31] Pyth: EVM contract addresses (Core) https://docs.pyth.network/price-feeds/core/contract-addresses/evm ; Pyth Pro contract addresses [S16] ; sponsored feeds per chain https://docs.pyth.network/pro/sponsored-feeds (read 2026-12-16)
- [S32] Hyperliquid docs: interacting with HyperCore (read precompiles, gas) https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore.md ; oracle https://hyperliquid.gitbook.io/hyperliquid-docs/hypercore/oracle.md ; dual-block architecture https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/dual-block-architecture.md ; Wrapped HYPE and HyperEVM [S28] ; info API `candleSnapshot` https://api.hyperliquid.xyz/info (read 2026-12-16)
- [S33] Robinhood Chain docs: oracles and price feeds, differences from Ethereum (sequencer screening), transaction finality, cross-chain messaging, connecting, contracts, under https://docs.robinhood.com/chain/ (read 2026-12-16)
- [S34] Tempo docs (https://tempo.com/docs/ , index https://docs.tempo.xyz/llms.txt): stablecoins https://tempo.com/docs/concepts/stablecoins.md ; roles and supply https://tempo.com/docs/concepts/stablecoins/roles-and-supply.md ; TIP-20 specification https://tempo.com/docs/protocol/tip20/spec.md ; transfer policies (TIP-403) https://tempo.com/docs/concepts/policies/transfer-policies.md ; system contracts (including the CREATE2 factory `0x4e59…956c`) https://tempo.com/docs/concepts/smart-contracts/system-contracts.md ; deploy a smart contract (choosing an address with CREATE2) https://tempo.com/docs/guide/smart-contracts/deploy-a-smart-contract.md ; data and oracle partners https://tempo.com/docs/partners/data-and-oracles.md ; token list https://tempo.com/docs/quickstart/tokenlist.md and API https://api.tempo.xyz/v1/tokenlist (read 2026-12-16)
- [S35] TENET Network deployments API: https://docs.tenet.network/api/deployments?product=xaut0 and https://docs.tenet.network/api/deployments?product=usdt0 (read 2026-12-16)
- [S36] Circle, CCTP supported blockchains and domains: https://developers.circle.com/cctp/cctp-supported-blockchains.md (read 2026-12-16)
