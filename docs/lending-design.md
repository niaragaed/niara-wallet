# Niara Loans (Empréstimos): design (2026-12-13; second pass 2026-12-14; third, fourth and closing passes 2026-12-16)

Status: **L0e: design closed for implementation, TESTNET ONLY** (§1.9). Nothing here is built: there
is no lending program, no EVM lending contract, no engine code and no loan in the app (the `/loans`
page only says the product is under construction). Every decision LD1 to LD67 is closed (§10):
decided by the founder, accepted by name, or, for the earlier proposals the closing brief did not
name, adopted at the close as the build baseline (LF42). The legal questions (§11, L24 to L43, which continue the list in `docs/kyc-kyb-design.md`
§13.2) belong to the legal report only: the design does not weigh them (LF6).

External facts come from official sources and are cited (Appendix B). On-chain facts were read by us
from Solana mainnet and devnet on 2026-12-13 and 2026-12-14, from Ethereum mainnet (Aave) on
2026-12-14, from Base, Robinhood Chain, HyperEVM and Tempo mainnets and testnets on 2026-12-16, and
again from every chain for the fourth and closing passes on 2026-12-16 (blocks and times in Appendix B). Anything that could not be confirmed from an official source says
**not confirmed**, is listed in Appendix A and is a pre-mainnet check in
`docs/pre-mainnet-checklist.md` (section Loans). Numbers in this document that are not cited (LTVs,
rates, spreads, limits, delays) are **design values**, not facts: decided, accepted or adopted as
the build baseline (§10), and calibrated before mainnet (§2.7.14).

**What the closing pass (L0e, 2026-12-16) changed.** The founder's closing decisions are recorded
as LF34 to LF42 (§0.1), and every decision of §10 is closed. New: **index-linked P2P direct loans**
(the 30-day SOFR Average, US CPI-U or Brazil's IPCA, plus a spread), with the keeper's monthly
index postings, their bounds, public check and fallbacks, and the accrual maths with worked
examples on published index values (§5.2); the **missing-data rule** applied to every grade, with
its documented proxies, and the network inputs read again from each chain's own record (§2.7.2,
§2.7.7); the **build order** and what each step needs before devnet (§1.9); every remaining
unconfirmed fact moved to `docs/pre-mainnet-checklist.md` as a pre-mainnet check (Appendix A).
Rewritten to follow the decisions: Niara-direct's rate floored at the pool's (§1.7), BBB- outside
Niara-direct (§2.7.4), the regime's 1.75% line (§1.7), EURC's 1.0% fee haircut (§5.4) and the
decision list (§10).

**What the fourth pass (L0d, 2026-12-16) changed.** The founder's decisions of the fourth brief
are recorded as LF23 to LF33 (§0.1). New: the **Niara Collateral Rating v2** (§2.7): three
methodologies (fixed income, variable income, currencies and commodities), each a weighted score of
0-to-100 factors from objective metrics with published bands, a notched scale, country risk with
worked examples, an FX adjustment, a token-layer score per chain and the final grade as the lower of
the asset grade and the token-layer grade; every collateral and currency computed on every chain
with cited data (§2.7.7), compared with the founder's priors (§2.7.8); ETH on Base (§2.7.8, §2.8.2);
notched parameters (§2.7.5) and a calibration plan (§2.7.14). Rewritten to follow the decisions:
collateral always on the debt's chain (§1.6.4), pools floating-rate only (§1.0, §5.1),
Niara-direct floating with a benchmark regime and today's state (§1.7), the borrower pays the P2P
fee (§1.8, §5.3), USDT0 as USDT and USDG on Robinhood Chain (§2.8), issuer disclosure (§8.5), the
decision list (§10) and a new Exchange backlog (§12). Everything else of the third pass stands.

**What the third pass (2026-12-16) changed.** The founder's decisions of 2026-12-16 are recorded as
LF13 to LF22 (§0.1). New: three loan types (§1.0), the per-chain architecture with one Solana
program and one EVM contract set (§1.6), Niara-direct lending from the treasury (§1.7), P2P direct
loans between people who know each other with a 0.5% fee (§1.8), the assets of each chain with
official addresses and testnet availability (§2.8), oracles per chain with a free testnet path
(§3.1.6), the interest accrual rule for early repayment and overdue loans with worked examples
(§5.5), and NCR ratings for HYPE and XAUT0 (§2.7.7). Rewritten to follow the decisions: the NCR has
no caps any more (SOL moved from A to AA then; the fourth pass's methodology grades it A-), timelocks and unpause (§7.6), minors and agents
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
10. Decisions (LD1 to LD67)
11. Legal questions for the legal report only (L24 to L43)
12. Exchange backlog created by Loans

Where to find the closing pass's subjects: closed for implementation and the build order §1.9;
fixed and index-linked P2P rates, index postings and their accrual §5.2; Niara-direct's pool floor
§1.7; the missing-data rule and its documented proxies §2.7.2; grades after that rule §2.7.7;
decisions §10; pre-mainnet checks Appendix A and `docs/pre-mainnet-checklist.md`.

Where to find the fourth pass's subjects: the rating's three methodologies §2.7.2 and §2.7.9 to
§2.7.12; the token layer §2.7.3; country risk §2.7.11; grades of every collateral and currency on
every chain §2.7.7; comparison with the priors and what Base's bridge adds to ETH §2.7.8;
parameters per notch §2.7.5; calibration §2.7.14; Niara-direct regime and today's state §1.7;
open decisions §10; Exchange backlog §12.

Where to find the third pass's subjects: loan types §1.0; chains §1.6; Niara-direct §1.7; P2P
direct §1.8; assets per chain §2.8; oracles per chain §3.1.6; interest accrual §5.5.
- Appendix A: NOT CONFIRMED register
- Appendix B: Sources

---

## 0. Inputs

### 0.1 Founder decisions for Loans (fixed, not re-argued)

Decided 2026-12-13 (LF1 to LF5), 2026-12-14 (LF6 to LF12), 2026-12-16 (LF13 to LF22), in the
fourth brief, 2026-12-16 (LF23 to LF33) and, in the closing brief, 2026-12-16 (LF34 to LF42). Where
a later decision changes an earlier one, the earlier row says so.

| # | Decision |
|---|---|
| LF1 | **Two venues.** P2P: a lender offers, a borrower accepts; matched by the Niara Exchange engine. Pool: lenders deposit, borrowers draw. (Since 2026-12-14 the pool is a set of isolated markets, LF9.) *Since 2026-12-16 the venues are the three loan types of LF22; P2P is between people who know each other, not an open book matched by the engine.* |
| LF2 | **Collateral:** BTC, SOL and Niara's tokenized investment products (Exchange tokens). (Since 2026-12-14: of good provenance only, LF12. Since 2026-12-16: also HYPE and XAUT where native or official, LF19.) |
| LF3 | **Liquidation chosen per loan:** price-based (oracle, LTV, liquidation) or term-based (no price liquidation during the term). *The 2026-12-13 rule "at maturity an unpaid loan gives the collateral to the lender" is replaced by LF10.* |
| LF4 | **Loans in USDT and USDC only.** *The fee part ("USDT preferred, USDC accepted") is replaced by LF11. Since the fourth brief: USDT0 counts as USDT on HyperEVM and Tempo (LF26), USDG is the loan currency on Robinhood Chain (LF25), and the currencies methodology decides any other dollar- or gold-backed stablecoin (LF27).* |
| LF5 | **Collateral sits in native on-chain escrow.** Niara never freezes funds on its own (D3). A freeze on a legal order follows C1: the multisig freezes without timelock; unfreezing and every other admin action go through the timelock (on mainnet; timelock lengths pending founder confirmation, LF7). *Lengths decided by LF15.* |
| LF6 | **Decentralized, with Aave as the benchmark.** The design does not weigh the Civil Code or any other law; the legal questions L24 to L43 stay only in the legal report (§11). |
| LF7 | **Pause without timelock.** The pause of new risk needs no timelock (LD13, decided). For mainnet, the timelock itself (which actions, how long) is **pending founder confirmation** of the founder's timelock note. *Lengths and unpause decided by LF15.* |
| LF8 | **Oracles:** the free on-chain path on testnet; the paid low-latency API on mainnet (§3.1). *The mainnet tier is settled at the audit phase, LF14.* |
| LF9 | **Interest** = a USD risk-free benchmark (SOFR, Fed Funds or the 3-month T-bill) + a risk spread set by the collateral's rating, in **isolated markets** (Morpho-style, one market per collateral/loan pair), + a **utilization curve per market** (§1.4, §5.1). *Pools are floating-rate only (LF28).* |
| LF10 | **Term mode at an unpaid maturity:** the lender receives collateral worth the debt plus the penalty; the excess returns to the borrower (§4). |
| LF11 | **Niara's fees** are accepted in **USDT (always first priority)** or XAUT, USDC, BTC, SOL, HYPE, EURC (§5.4). *Since the fourth brief: USDT0 counts as USDT (LF26); USDG is accepted for fees on Robinhood Chain (LF25).* |
| LF12 | **P2P + pool; price or term mode chosen per loan; loans in USDT and USDC only; collateral BTC, SOL and Niara tokenized products of good provenance only** (good provenance is measured by the rating, §2.7). |
| LF13 | **Proposals accepted (2026-12-16):** cbBTC starts at **BBB**; pool markets for cbBTC open once its measured depth reaches the threshold (`D2` ≥ $2M at 2% price impact, which makes it A, §2.7.7). *Since LF30 the methodology decides: cbBTC is A- on Solana (pool-eligible) and BBB on Base (§2.7.7).* |
| LF14 | **Pyth mainnet tier settled at the audit phase.** Before that, Niara asks Pyth whether a lending program's liquidations and settlements are "non-display" use (NL16). |
| LF15 | **Mainnet timelocks: 1 day for parameters, 7 days for upgrades. Unpause without timelock** (§7.6). |
| LF16 | **Agents never take a loan on their own.** The Nia-Orb explains and proposes; the user approves with the passkey (§6). |
| LF17 | **Minors cannot borrow. They may lend only with the guardian's approval** (§6). |
| LF18 | **No BB cap and no hard caps for Niara tokenized products.** Each product's grade comes only from its own risk scorecard; history, liquidity and oracle quality stay scoring factors, not caps (§2.7.2). *Extended by LF33 to every collateral: the only ceiling is the token-layer grade.* |
| LF19 | **HYPE and XAUT accepted, as collateral and as fee assets,** on the chains where they exist natively or officially: HYPE on Hyperliquid; XAUT/XAUT0 where Tether or its official infrastructure issues it; each with its freeze and mint authority disclosed (§2.8). |
| LF20 | **Interest accrues only until the debt is repaid** (a 4-month loan repaid in month 3 pays 3 months of interest). **After an unpaid maturity it keeps accruing until repayment or settlement** (§5.5). |
| LF21 | **Multichain: Solana, Base, Robinhood Chain, Hyperliquid (HyperEVM) and Tempo.** Users connect the Niara Wallet or any wallet of the ecosystem compatibility list (§1.6). |
| LF22 | **Three loan types, all smart contracts with collateral:** (1) Aave-style liquidity pools in isolated markets; (2) Niara lends directly from its treasury; (3) P2P between users who know each other, at a rate they agree freely, with a **0.5% Niara fee on the principal** (who pays it: **the borrower**, decided by LF24) (§1.0). |
| LF23 | **Collateral is always on the same chain as the debt**, in v1 and on mainnet. On mainnet users move assets between chains themselves (§1.6.4). *Cross-chain loans (LD42) are not planned.* |
| LF24 | **The borrower pays Niara's 0.5% P2P direct fee**, deducted when the loan is disbursed (LD43, §1.8, §5.3). |
| LF25 | **USDG is the loan currency on Robinhood Chain and is accepted for fees there** (LD41, §2.8.4). |
| LF26 | **USDT0 counts as USDT on HyperEVM and Tempo** (LD40). Who operates it and who can freeze it is stated from official sources (§2.7.7, §2.8.3, §2.8.5). |
| LF27 | **Niara accepts dollar- and gold-backed stablecoins that have liquidity**; the currencies methodology decides which (§2.7.12). |
| LF28 | **Pools are floating-rate only**, as Aave, which removed its stable (fixed) rate in v3.2 [S37]. **Fixed rates exist only in P2P direct**, agreed by both parties (§1.0, §5.2). *LF34 adds index-linked P2P rates (an index plus a spread), also agreed by both parties.* |
| LF29 | **Niara-direct lending is always floating** (the benchmark, reset daily, plus the grade's spread) and **only against collateral graded BBB to AAA**. New Niara-direct loans open while the 30-day SOFR Average is **≥ 2.00%** and stop when it falls **below 1.75%**; open loans continue. The app shows today's state with the cited benchmark (§1.7). *The 1.75% is confirmed by LF35; BBB- is outside "BBB to AAA" (LF37); the rate is floored at the pool's where a pool exists (LF38).* |
| LF30 | **The methodology's result rules.** The founder's suggested grades (SOL BBB+, BTC A, HYPE BBB, ETH BBB) are priors to compare with, never overrides (§2.7.8). **ETH is added**: native on Base, through Base's canonical bridge (§2.7.8, §2.8.2). |
| LF31 | **Niara trades tokens issued by Niara or by partners, always showing who the issuer is** (§8.5, §12 X3). |
| LF32 | **Niara-issued fixed income:** corporate bonds without an automatic buyback clause at issuance need a secondary market on the Exchange; government bonds redeem D+0. Used in the liquidity and redemption factor (§2.7.9); the secondary market is an Exchange backlog item (§12 X1). |
| LF33 | **NCR v2:** three methodologies, each a weighted score of 0-to-100 factor scores from objective metrics with published bands, with the weights of §2.7.2; notched grades AAA ≥ 90, AA+ 86, AA 82, AA- 78, A+ 74, A 70, A- 66, BBB+ 62, BBB 58, BBB- 54, BB+ 50, below 50 BB and lower; **final grade = min(asset grade, token-layer grade on that chain)**, no other hard caps; country risk inside issuer credit and issuer fundamentals (§2.7.11). |
| LF34 | **Rates (closing brief).** **Pools:** floating only, the benchmark + the grade's spread + the market's utilization curve, recomputed at every market update (§5.1). **P2P direct:** a **fixed** rate, or an **index-linked** rate (an index plus a spread, for example IPCA + 7%), agreed and risked by both parties; allowed indices: the **30-day SOFR Average**, **US CPI-U** and **Brazil's IPCA**, posted by the same keeper mechanism as SOFR (bounds per posting, a public check against the official source, fallbacks), with the accrual maths and a worked example (§5.2). **Niara-direct:** floating (LF29). |
| LF35 | **The Niara-direct regime (LD61):** new loans open at a 30-day SOFR Average ≥ 2.00% and stop below **1.75%** (confirmed) (§1.7). |
| LF36 | **The token layer (LD53)** counts inside the asset score at its weight **and** as the ceiling (§2.7.2). |
| LF37 | **"BBB to AAA" for Niara-direct excludes BBB-** (LD59, §2.7.4). |
| LF38 | **Niara-direct's rate (LD62)** = max(benchmark + grade spread, the pool rate of the same market where a pool exists) (§1.7). |
| LF39 | **EURC (LD65)** is accepted as a fee asset with a **1.0% haircut** (§5.4). |
| LF40 | **Missing data (LD66):** a factor with missing data scores the **worst band** unless a documented proxy exists (§2.7.2). |
| LF41 | **The design's proposals accepted:** LD39, LD45 to LD48, LD50, LD51, LD54 to LD60, LD63, LD64, LD67 (§10). |
| LF42 | **The lending design is closed for implementation**, with the build order of §1.9; every remaining "not confirmed" item is a pre-mainnet check in `docs/pre-mainnet-checklist.md` (Appendix A). |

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

**The lending design is closed for implementation (LF42).** Every decision of §10 is closed, and
what is still unconfirmed is a pre-mainnet check, not a design question
(`docs/pre-mainnet-checklist.md`). The recommended build order, Solana program first and then the
EVM contract set, with what each step needs before devnet, is in §1.9.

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
| Rate | **floating only** (LF28, LF34): benchmark + rating spread + utilization curve, recomputed at every market update (§5.1) | **floating** (LF29): the benchmark, reset at each daily posting, + the grade's spread, never below the pool rate of the same market where one exists (LF38); new loans only while the benchmark regime is open (§1.7) | **fixed**, or **index-linked** (the 30-day SOFR Average, US CPI-U or IPCA, plus a spread), agreed and risked by the two, inside on-chain sanity bounds (LF34; §1.8, §5.2); the only fixed or index-linked rates on Niara (LF28) |
| Maturity | none in price mode; a maturity for term-mode positions (§1.4) | always a maturity | always a maturity |
| Modes (price or term) | both; term-mode debt capped per market (LD35) | both | both |
| Collateral (minimum grade, §2.7.4) | A- | **BBB to AAA**, both modes (LF29); BBB- excluded (LF37) | BBB- for price mode, BB for term mode |
| Niara's income | the market's reserve factor (§5.3) | the interest | 0.5% of the principal, paid by the borrower, deducted at disbursement (LF24, §5.3) |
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
| Launch status (v1) | loans in USDT and USDC | loans in USDC | **loans in USDG** (LF25); no third-party collateral rated yet, so Niara tokens only (§2.8.4) | loans in USDC and USDT0 (LF26) | loans in USDT0 (LF26); collateral: Niara tokens only (§2.8) |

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

#### 1.6.4 Collateral and loan always on the same chain, and why (LF23; LD20)

Every loan has its collateral and its loan currency on **one chain**, in v1 and on mainnet (decided,
LF23). On mainnet, users who want to use an asset on another chain move it there themselves, before
borrowing or after. The reasons:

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

#### 1.6.5 What cross-chain loans would need (LD42: not planned, LF23)

*Superseded by LF23: collateral stays on the debt's chain on mainnet too. This list is kept as the
record of why cross-chain loans are not built.*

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
- *Third-pass proposal, now void:* not before the single-chain deployments had run on mainnet for
  six months.

### 1.7 Niara-direct lending from the treasury (LF22, LF29, LF35, LF37, LF38; LD44 to LD46, LD61, LD62)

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

**Exposure limits (on-chain; LD45, accepted by LF41).** `A` = the lending allocation the treasury multisig sets
per chain, from treasury money not needed for operations (pre-revenue rule F9).

| Limit | Value |
|---|---|
| Total Niara-direct principal outstanding | ≤ `A` |
| Per borrower address | ≤ 2% of `A` |
| Per collateral graded AAA to A- | ≤ 25% of `A`, and ≤ 50% of the collateral's debt ceiling (§2.7.5) |
| Per collateral graded BBB+ or BBB | ≤ 10% of `A`, and ≤ 50% of the debt ceiling |
| Collateral graded BBB- or lower | **none**: Niara lends only against BBB to AAA (decided, LF29; BBB- excluded, LF37) |
| Term-mode loans | ≤ 50% of the Niara-direct book |
| Per Niara tokenized product used as collateral | ≤ 5% of `A`, whatever its grade |

The last row is a limit on **Niara's own book**, for a conflict of interest (Niara would be lending
against a product it lists); it does not touch the product's grade or what pools and other lenders
may do (LF18). It is part of LD45, accepted (LF41).

**The rate: always floating (decided, LF29), never below the pool's (decided, LF38).**

`r_direct(t) = max(B(t) + S(grade), r_pool(t))` where a pool market exists for the same loan
currency and collateral on that chain, and `r_direct(t) = B(t) + S(grade)` where none exists.

- `B(t)` = the 30-day SOFR Average posted to `BenchmarkRate` (§5.1); it **resets at each daily
  posting**, for every open Niara-direct loan. The third pass's fixed rate and its treasury
  utilization term `curve(U_T)` are gone.
- `S(grade)` = the spread of the collateral's grade at origination (§2.7.5), stored in the loan:
  only `B` floats (proposal: a later downgrade does not change an open loan's spread, as it does not
  change its LT and LB, I4).
- `r_pool(t)` = the borrow rate of that pool market, `B + S + curve(U)` (§5.1), as it stands at
  each market update.
- **Accrual.** `BenchmarkRate` keeps a running sum `cumB = ∫ B dt`, updated at each posting. A
  loan's interest since its last update is `principal × ((cumB_now − cumB_last) + S × Δt)`, per
  second, rounded up as in §5.2: simple interest on the principal outstanding, as P2P direct's,
  with the benchmark part following the postings. Where a pool market exists, the market also keeps
  `cumR = ∫ r_pool dt` (a simple sum, next to its compounding borrow index), and the loan pays, over
  each interval between two of its updates, `principal × max(cumR_now − cumR_last, (cumB_now −
  cumB_last) + S × Δt)`. That never charges more than the formula second by second, and equals it
  whenever one of the two rates is the larger for the whole interval: always, unless the
  collateral's grade was raised after origination, because `r_pool = B + S + curve(U)` is never
  below `B + S` at the market's current grade.
- **Today** (B = **3.98720%**, 30-day SOFR Average effective 2026-12-16 [S18]): against cbBTC on
  Solana or SOL (A-) and ETH on Base (A), where pool markets exist, the pool's rate of that market,
  at least **6.49%** and **6.24%** (`B + S`); against XAUT0 (BBB+, no pool) **6.99%**; against cbBTC
  on Base or HYPE (BBB, no pool) **7.49%** (§2.7.7). Example: 10,000 USDT0 against XAUT0 on HyperEVM
  for 90 days costs 172.29 if `B` stays where it is, 168.18 if it falls by 25 basis points on day
  30.
- **Term mode** sizes the loan with the rate at origination plus 2 points (§2.7.5; LD63, accepted).

**When Niara lends: the benchmark regime (LF29; LD61).**
- **New** Niara-direct loans (and increases of open ones) are allowed while the regime is **open**.
  The regime **opens** when a posted 30-day SOFR Average is **≥ 2.00%** and **closes** when one is
  **below 1.75%** (confirmed, LF35); between the two lines the last state
  holds, so a benchmark that wobbles around one line does not switch Niara's book on and off.
- **Open loans continue** when the regime closes: they accrue, can be repaid, topped up, liquidated
  and settled as before; only origination stops.
- **On-chain.** `TreasuryLender` keeps `direct_open`; each `post_benchmark` (§5.1) applies the two
  lines; origination checks it. The two lines are parameters: loosening waits for the parameter
  timelock, tightening applies at once (§7.6).
- **Today: open.** The 30-day SOFR Average is **3.98720%** (effective 2026-12-16; 3.97717% on
  12-15, 3.96913% on 12-14) [S18], above 2.00%.
- **The rule over the whole series** (New York Fed, from its first value on 2020-03-02 [S46]): the
  series began at 1.58731%, so the regime starts **closed**; the average reached its low of 0.01%
  (first on 2021-04-12), first reached 2.00% on **2022-08-16** (2.00757%), when the regime **opens**, and has not been below
  1.75% since: **open since 2022-08-16**, closed before.
- **In the app** (§8.5): "Niara is lending now: the US base rate (30-day SOFR Average, New York
  Fed) is 3.99% on 16 December 2026, above 2.00%." When closed: the rate, the date and "Niara starts
  lending again when it reaches 2.00%".

**The pool floor (decided, LF38; LD62).** A pool market's rate is `B + S + curve(U)`, never below
`B + S`, so `B + S` alone would put Niara's offer at or below the pool's wherever a pool market
exists (A- and above). The founder chose the floor: where a pool market for the same loan currency
and collateral exists on that chain, Niara-direct charges `max(B + S, r_pool)`, still floating;
where none exists (BBB and BBB+, the grades Niara-direct adds beyond the pools), `B + S`. Pool
lenders are never undercut by the operator.

**Conflict-of-interest rules toward pool lenders (LD46, accepted by LF41).**
1. **Same rules.** Niara-direct loans use the same ratings, `RiskConfig`, oracle, liquidation,
   settlement and accrual as everyone; no parameter exists only for the treasury.
2. **No undercutting:** the pool floor (LF38) guarantees it.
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

### 1.8 P2P direct: loans between people who know each other (LF22, LF34; LD43, LD47, LD48)

**Invite flow (LD48, accepted by LF41).**
1. **The lender sets the terms:** chain, loan currency, amount, rate (fixed, or an index plus a
   spread, §5.2), term, mode, accepted collateral
   and, in term mode, the collateral per unit of principal (price mode uses the protocol's max LTV;
   a lender may ask for more collateral, never less), and an expiry (proposal: at most 7 days).
2. **The app posts a `LendOffer`** with the principal in escrow, bound to one borrower in one of two
   ways:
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
   v1. One offer makes one loan; no partial fills.

**A fixed or index-linked rate agreed freely, inside sanity bounds (LF28, LF34; LD47, accepted by
LF41).** P2P direct is the only loan type on Niara with a fixed rate, and the only one where the
two parties choose an index (§5.2).
- **On-chain:** a fixed rate from 0% to 60% per year; for an index-linked loan, a spread from 0% to
  60% per year over one of the three allowed indices. Compiled constants like the Exchange's
  `MAX_FEE_BPS` (a change is an upgrade, behind the 7-day timelock).
- **In the app:** next to the agreed rate, the reference rate `B + S(grade)` (§5.2); for an
  index-linked loan, its expected nominal rate (§5.2) is compared instead. Below `B` (the lender
  earns less than the risk-free rate) or above twice the reference, both sides see a warning and
  confirm again. A 0% loan between family members is allowed; the app notes that Niara's fee
  still applies.
- Whether any legal limit on interest applies is a question for the legal report only (L26).

**The 0.5% fee (LF22), paid by the borrower (decided, LF24).** `fee = ceil(principal × 50 /
10,000)` in the loan currency, recorded in the `Loan`. At acceptance, in the same transaction that
disburses the loan, the program sends `fee` from the escrowed principal to Niara's treasury and
`principal − fee` to the borrower; the borrower owes the full principal. Example: 10,000 USDT at 8%
for 120 days: the borrower receives **9,950**, repays 10,000 plus 263.01 of interest, and the app
shows the effective cost including the fee, (263.01 + 50) / 9,950 × 365 / 120 = **9.57% a year**.
The lender escrows only the principal. The third pass's "lender pays" variant is dropped.

The fee is not refunded on early repayment (it is a charge on the principal, not interest; LD48),
and P2P direct carries no other Niara fee: the second pass's 10% share of interest
(LD12) is replaced for this type.

**Collateral and liquidation: the same as the other types.** Eligibility by grade (§2.7.4);
parameters of the grade stored in the loan at origination (I4); price-mode liquidation by anyone
(§3.4, §3.5); term-mode settlement at maturity (§4); interest by §5.5. Knowing each other changes
who meets whom and the rate, never the collateral rules.

**Minors (LF17).** A minor's account may post a P2P direct lend offer only with the guardian's
approval, and never borrows (§6).

### 1.9 Closed for implementation, and the build order (LF42)

**Closed.** Every decision of §10 is closed: decided by the founder, accepted by name (LF41), or,
for the earlier proposals the closing brief did not name, adopted as the build baseline (LF42). The
rate of every loan type is fixed (LF28, LF29, LF34, LF38), the rating methodology and its
missing-data rule are decided (LF33, LF36, LF40), and what is still unconfirmed is a pre-mainnet
check (`docs/pre-mainnet-checklist.md`, section Loans; Appendix A). A change from here is a change
request against this document, recorded in §0.1 and §10 like any decision.

**Recommended build order: the Solana program first, then the EVM contract set.** Solana first
because the wallet, the Exchange and the app already run on Solana devnet (`program-v2-spec.md`),
the price mirror and the keeper are designed for it first (§3.1.2, §5.1), and the wallet's
`InvokeAllowlisted` path is a Solana change (§1.2). The EVM set then ports settled rules: one
implementation is frozen on devnet before the second starts, and the cross-implementation tests
(§9.1) hold the second to the first's numbers. Inside each implementation, the simplest loan type
comes first: P2P direct (one lender, one loan, no shares), then Niara-direct (the same `Loan` with
the treasury as lender), then pool markets (shares, curve, insurance).

| Step | What is built | What it needs before devnet (or that chain's testnet) |
|---|---|---|
| 0. Shared services | The benchmark and index keeper: the 30-day SOFR Average each business day, US CPI-U and IPCA each month, with its public monitor (§5.1, §5.2.1). The price mirror and its checker (§3.1.2). The rating pipeline: the reference script that recomputes every factor and grade from published data, the rating reports and their hashes (§2.7.6). The daily `D2` job (§2.7.14) | Keeper and mirror keys created and rotated by the multisig as §5.1 and §3.1.2 say; the monitor alerting on a planted mismatch; the first rating reports for the devnet collateral and currencies, with the missing-data rule applied (§2.7.2, §9.2) |
| 1. Solana `niara_lending`: P2P direct | `Loan`, `LendOffer` and invites (§1.5, §1.8); fixed and index-linked rates with `BenchmarkRate` and `IndexRate` (§5.2); price mode, liquidation, term mode and settlement (§3, §4); `RiskConfig` from the rating (§2.7.5); the 0.5% fee (§5.3); legal hold and pause (§7.6); events for the Register (§7.8) | The program specification (accounts, seeds, instructions, errors, events) in the style of `program-v2-spec.md` §15.6, reviewed (§9.2); unit, integration and invariant tests green on a local validator with a mock oracle (§9.1); the worked examples of §5.2.2 and §5.5 as tests; the price mirror and the keeper live on devnet; the back-test of §2.7.14 item 1 for the devnet parameters |
| 2. Solana Niara-direct | `TreasuryLender`, the treasury vault and the offer key, the exposure limits, the benchmark regime and the pool floor (§1.7) | Step 1 on devnet; a treasury multisig on devnet (Squads, test keys); the Loan-types tests of §9.1 (every limit refuses alone; the regime opens, closes and holds) |
| 3. Solana pool markets | `Market`, `MarketDeposit`, `MarketPosition`, shares, the utilization curve, the reserve factor and the insurance reserve (§1.4, §5.1); term mode in markets (LD35); the `cumR` sum that Niara-direct's floor reads (§1.7) | Steps 1 and 2 on devnet; at least one collateral graded A- or better in its devnet rating report (§2.7.4); the curve, share and bad-debt tests (§9.1) |
| 4. Wallet glue and app | `InvokeAllowlisted` in `niara_wallet` (§1.2), a wallet program upgrade under its own spec; the app's flows and copy of §8 in EN and PT; the `/loans` page leaves "under construction" on devnet | The wallet upgrade specified and tested as the wallet's other upgrades are; e2e in Chromium, Firefox and WebKit for both flows (§9.1) |
| 5. EVM contract set | `LendingCore`, `RiskRegistry`, `OracleAdapter`, `BenchmarkRate` (with the index postings), `TreasuryLender`, a timelock and a Safe, in `niara-contracts` (§1.6.1): steps 1 to 3 in one contract set with per-chain flags | Solana steps 1 to 3 frozen on devnet; the Foundry suites green against forks of each chain (§9.1, EVM contracts); the cross-implementation table giving the same debts, splits and fees as Solana to the base unit; CREATE2 addresses fixed; per chain, its oracles and testnet mirror (§3.1.6), its sequencer guard where it has one (§3.2), its token roles read and published (LD52) |
| 6. EVM testnets, in order | Base Sepolia, then HyperEVM testnet, then Tempo Moderato, then Robinhood Chain testnet (§9.2) | Per chain: the rating reports of its collateral and currencies; `D2` measured for its currencies (NL34, NL39); Robinhood Chain opens no price-mode market until a sequencer uptime source exists (NL25, §3.2 rule 9); HyperEVM's past-block `eth_call` for the mirror checker confirmed (NL28) |

Mainnet comes after all of this, in the order of §9.3 (legal audit, external audit, multisig and
timelock, oracle plan), with every Loans check of `docs/pre-mainnet-checklist.md` closed.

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
  80 to 200 times tBTC, LBTC and zBTC. Supply is only a proxy; DEX depth was measured once on
  2026-12-16 ($2.875M sold within 2% impact, §2.7.7), and the 30-day median is still to come (NL33).
- **A token-specific oracle.** Pyth publishes a CBBTC/USD feed; the token's own feed, not BTC/USD,
  is what catches a depeg. *Correction (2026-12-14):* the first pass called the Solana account
  "sponsored"; it is **not** in Pyth's sponsored list (§3.1.1). It was fresh when read (130 s on
  2026-12-13, 219 s on 2026-12-14) only because someone else pushes it. On mainnet this does not
  matter, because the paid API delivers a fresh signed price in each transaction (§3.1.4); on
  testnet the mirror of §3.1.2 handles it.
- **Its rating** started at **BBB** (LF13); under the fourth pass's methodology (LF30) cbBTC on
  Solana is **A-** (its depth measured at $2.875M at 2% impact on 2026-12-16, one snapshot, NL33),
  which makes it pool collateral (minimum A-, §2.7.4); cbBTC on Base is **BBB**, because one key can
  upgrade its contract (§2.7.7).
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
- SOL is more volatile than BTC. Under the fourth pass's methodology it is **A-** (§2.7.7; the
  third pass's AA came from the old scorecard); its stressed one-day fall still lowers its max LTV,
  to 58%, through the stress limits of §2.7.5.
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

**So the methodology decides, with no caps (LF18, LF33).** A Niara token is rated like any
collateral (§2.7), by methodology (1) or (2), and its grade comes only from its scores, with the
token layer as the only ceiling. The four risks above are scored, not capped: thin depth lowers
liquidity, a short history lowers stressed volatility (a peer proxy with a haircut), a price only
from the Niara Exchange scores 20 on price quality, concentration lowers the concentration factor.
A product that scores well despite one weak factor gets the grade its score gives. The second
pass's caps (BBB for an Exchange-only price, BB in the first 90 days, A for a NAV-only price) are
gone.

What stays is how the price is read, because that is a rule of the price, not of the grade: a token
priced by the Niara Exchange uses the on-chain TWAP with its validity tests and the lower of two
windows (§3.1.5), and its debt ceiling is at most a third of the cost of moving that TWAP (§2.7.5).
A price source that is not Niara (an independent administrator's NAV, a third-party feed) raises O
and so the score; Pyth already sponsors NAV feeds of tokenized Treasury-bill funds on Solana, for
example NAV.USTB/USD [S15], so the path exists. The same holds for Niara tokens on the EVM chains,
issued by the `niara-contracts` factory, once the EVM Exchange keeps the same settlement
accumulators (§3.1.5). Model examples: §2.7.13.

### 2.5 Which mode each collateral may use (from the rating, LD5, LD6, LD26)

"P2P and Niara-direct" covers loan types 2 and 3 (§1.0); "pool" is type 1.

| Collateral (chain) | NCR, fourth pass (§2.7.7) | P2P direct, price mode | P2P direct, term mode | Niara-direct (BBB to AAA) | Pool market (A- or better) |
|---|---|---|---|---|---|
| cbBTC (Solana) | **A-** (BBB under LF13) | yes | yes | yes | yes |
| cbBTC (Base) | **BBB** | yes | yes | yes | no |
| ETH as WETH (Base) | **A** (new, LF30) | yes | yes | yes | yes |
| SOL, wrapped (Solana) | **A-** (AA in the third pass) | yes | yes | yes | yes |
| HYPE as WHYPE (HyperEVM) | **BBB** (A in the third pass) | yes | yes | yes | no |
| XAUT0 (HyperEVM, Solana) | **BBB+** (BBB in the third pass) | yes | yes | yes | no |
| tBTC, zBTC, WBTC, LBTC, xBTC; cbBTC on Tempo; WETH on Robinhood Chain | not rated | no | no | no | no |
| Niara token (any chain) | as its scores give, no cap (LF18, LF33) | if ≥ BBB- | if ≥ BB | if BBB to AAA | if ≥ A- |
| Niara closed token (D5) | not eligible until the compliance layer | no | then, eligible lenders only | no | no |

A collateral that is not rated is not eligible. The first pass's "tBTC and zBTC later, term mode
only" (LD5) becomes: rate them when their Solana supply and depth grow.

### 2.6 Loan currencies: USDT (and USDT0), USDC, USDG

Loan currencies per chain (LF4, LF25, LF26): Solana USDT and USDC; Base USDC; HyperEVM USDC and
USDT0; Tempo USDT0; Robinhood Chain USDG (§2.8). Each is graded by methodology 3a (§2.7.7): USDT A+,
USDC AA- on Solana and BBB on Base and HyperEVM (one key can upgrade those contracts), USDT0 A-, USDG
A- (its reserve breakdown and redemption terms are not yet confirmed, so they score their worst
bands, LF40). On Solana, both mainnet mints are classic SPL Token mints with a **freeze authority** held by their issuers:
USDT's is an SPL multisig 2-of-3 (`unified-account-design.md` §10, read again on 2026-12-14) and
USDC's is an SPL multisig 2-of-4 (`7dGbd2…`, read on 2026-12-14, §5.4). Tether or Circle can freeze a loan's repayment vault, the pool's cash
vault or a user's account. The Exchange accepts this as a curated risk for currencies (Exchange
design §3.8); lending does the same, disclosed in plain words (§8). On devnet the test USDT is a
Token-2022 mint (`program-v2-spec.md` §15.7), so the program supports both token programs.

### 2.7 Niara Collateral Rating (NCR), fourth pass: three methodologies (LF30, LF33, LF36, LF40; LD53 to LD60, LD64, LD66)

The NCR grades **how safely a token secures a loan on Niara**: how likely a lender is to lose money
because the price fell faster than a liquidation, the token could not be sold or redeemed, the
price source failed, or someone with power over the token froze, diluted, burned or changed it. The
letter scale has the shape of S&P's long-term scale, with its notches, so readers know the order at
once. It is **Niara's own internal measure**: not a credit rating by S&P or by anyone else, and not
an opinion on an issuer's creditworthiness (only the scale's shape is borrowed, NL18). One rating
per token **on each chain** (a mint on Solana, a contract on an EVM chain), kept on-chain in its
`RiskConfig`: grade, asset score, token-layer score, each factor's score, review date and the
SHA-256 of the rating report, whose text sits in the Register (§7.8) so anyone can recompute it.

**What the fourth pass changed (LF33).** The 0-to-5 anchored scorecard of the second and third
passes (factors P, A, L, V, O, K, U, and I, M, R, N for fixed income) is replaced by **three
methodologies**, each a weighted sum of factor scores from 0 to 100, every factor computed from an
objective metric with published bands. The grade comes only from the scores (LF30): the founder's
suggested grades for SOL, BTC, HYPE and ETH are **priors**, compared with the results in §2.7.8 and
never used to override them. The scale is notched (§2.7.1). The final grade is the lower of the
asset grade and the token-layer grade on that chain (§2.7.2); there are no other hard caps, for any
collateral (LF18, extended by LF33).

#### 2.7.1 Scale (notched)

| Grade | Score | In words |
|---|---|---|
| **AAA** | ≥ 90 | Loss to lenders only in extreme events |
| **AA+**, **AA**, **AA-** | 86 to < 90, 82 to < 86, 78 to < 82 | Very strong; one minor weakness |
| **A+**, **A**, **A-** | 74 to < 78, 70 to < 74, 66 to < 70 | Strong; a clear weakness in one area |
| **BBB+**, **BBB**, **BBB-** | 62 to < 66, 58 to < 62, 54 to < 58 | Adequate; weaknesses in several areas |
| **BB+** | 50 to < 54 | Speculative |
| **BB**, **BB-** | 46 to < 50, 42 to < 46 (LD57, accepted) | Speculative; the lender decides with the price risk in view |
| **B+**, **B**, **B-** | 38 to < 42, 34 to < 38, 30 to < 34 (LD57, accepted) | Weak |
| **CCC** | < 30 | Very weak |
| **D** | event | A collateral event happened (below) |

The thresholds from AAA to BB+ are decided (LF33); below 50 the brief says "BB and lower", and this
design's 4-point notches down to B- and CCC below 30 are accepted (LD57, LF41). A score exactly on a threshold
takes the higher grade; scores are kept to two decimals.

**D (collateral event):** the issuer stops redemptions or defaults (fixed income); a wrapped or
backed token trades more than 5% below its underlying for 24 hours; the issuer freezes a Niara
escrow or the whole mint, or burns from it; unbacked minting is shown; the price source is gone with
no replacement.

#### 2.7.2 How a grade is computed (LF33; LD53)

**Three methodologies, chosen by what the token is.**

| Methodology | For | Factors and weights (decided, LF33) |
|---|---|---|
| **(1) Fixed income** (§2.7.9) | Niara-issued or partner-issued bonds, notes, bills and funds of them | issuer credit 30 (with country risk, §2.7.11), structure and security 15, duration and rate risk 10, liquidity and redemption 15, pricing and NAV 10, token layer 20; **FX adjustment** when the bond's currency is not the loan's |
| **(2) Variable income** (§2.7.10) | equity tokens | issuer fundamentals 25 (with country risk), stressed volatility 20, liquidity 20, price quality 10, concentration 10, token layer 15 (with transfer restrictions) |
| **(3a) Backed tokens** (§2.7.12) | stablecoins and gold tokens: USDT, USDT0, USDC, EURC, BRS, USDG, XAUT/XAUT0 | reserve quality 30, transparency 15, redemption 15, peg history 15 (gold volatility for gold tokens), issuer and regulation 10, token layer 15; FX adjustment for a currency other than the loan's (proposal) |
| **(3b) Crypto-native** (§2.7.12) | BTC, ETH, SOL, HYPE, in the form held on each chain | stressed volatility 25, market liquidity 20, network security and decentralization 20, maturity and adoption 10, oracle 10, token layer 15 |
| **(3c) Tokenized commodities** (§2.7.12) | iron ore, cattle, corn and other main commodities | title and custody 25, price reference and oracle 20, stressed volatility with seasonality 20, liquidity and redemption 15, perishability, storage and biological risk 10, token layer 10 |

**The final grade = the lower of two grades (decided, LF33).**
- **Asset score** = `Σ weight × factor score` over all of the methodology's factors, the token
  layer included at its weight, plus the FX adjustment where it applies (a negative number of
  points, §2.7.9). The **asset grade** is the grade of that score.
- **Token-layer score** = the token layer's own score on that chain (§2.7.3); the **token-layer
  grade** is the grade of that score alone.
- **Final grade = min(asset grade, token-layer grade).** A token cannot be safer than the keys and
  bridges that stand between the asset and the escrow, however good the asset. This is the only
  ceiling: no other hard cap exists, for any collateral (LF33; LD49 is closed by it).

This reading is decided (LF36, LD53): the token layer counts once inside the asset score at its
weight, and once alone as the ceiling.

**What stays, and is not a cap.** Three listing rules from other decisions: a token whose path to
the chain is unknown or whose provenance is unknown (LF12); a mint extension or token feature the
program cannot escrow safely (§7.2; token layer 0); a closed token before the Exchange's compliance
layer exists (§2.4, D5). The **stress limits** of §2.7.5 lower one asset's LTV and threshold from
its own measured falls; they never change a grade.

**Missing data (decided, LF40; LD66).** A factor, or a sub-metric of a factor (N1 to N3 of
methodology 3b, the four issuer metrics of methodologies 1 and 2), whose metric cannot be measured
on-chain or confirmed from an official source **scores its worst band**, unless a documented proxy
below applies. How it is applied:
- **A missing condition counts at its worst.** A band is reached only when every condition it names
  is confirmed: a redemption fee that is not stated cannot meet "fee ≤ 0.1%", a reserve breakdown
  that is not published cannot meet "at least 90%".
- **Confirmed facts still count.** The worst band is the lowest one the confirmed facts leave
  possible: an issuer whose identity is confirmed is not "unknown" because its licence is not.
- **Bands written for an unconfirmed state are that state's score:** T1 70 for a contract whose
  signing threshold cannot be read and T1 40 for role holders that cannot be read (§2.7.3); 50 for
  an identified issuer whose licence is not confirmed (§2.7.12).
- **No provisional scores.** Every input scored at a worst band or on a proxy is listed in the
  rating report with how to confirm it, and is a pre-mainnet check (Appendix A,
  `docs/pre-mainnet-checklist.md`). A confirmation re-scores the token through the rating path
  (§2.7.6): up through the parameter timelock, down at once.

**Documented proxies** (part of the methodology, LF40; each carries its source and its date in the
rating report):

| # | Metric | Proxy | Its limit |
|---|---|---|---|
| DP1 | `D2`, the median of 30 daily measurements | the median of the daily measurements taken so far (at least one), until 30 exist | one day's book can be deeper or thinner than a month's median; the report says on how many days the value rests |
| DP2 | volatility with under a year of the token's own history | a peer proxy (index or listed peers, named in the report) minus 15 (LF33; §2.7.10, §2.7.12) | already priced in by the 15 points |
| DP3 | peg history of a token with no usable market of its own, or under 2 years old | the peg history of the token it represents (USDT for USDT0), one band lower | the token's own markets can be thinner |
| DP4 | N2, the largest entity's share of blocks or stake | the largest identity the chain itself shows: a mining pool's tag in its blocks, a vote account, a staking protocol's withdrawal credentials | one operator can run several identities, so N2 can look better than the operators' real shares |
| DP5 | N3, client shares, where no official source publishes them | with two or more independent clients in production, named by their official sources, the "one dominant" band (60); a chain that reports each node's client (Solana's gossip) is measured instead | a client with nearly all nodes scores the same 60 |


#### 2.7.3 The token layer (all methodologies; LD54)

The token layer scores what stands between the asset and the lending escrow on that chain: who can
act on the token, how it reaches the chain, and what the chain lets an operator or the token do.
**Token-layer score = min(T1, T2, T3)**: the weakest link sets it.

| Score | **T1: powers over the token** (read on-chain) | **T2: path to the chain** | **T3: chain and transfer rules** |
|---|---|---|---|
| 100 | no key holds any power over supply, balances or code | native to the chain, or issued on the chain by the issuer of the claim | no rule restricts who may hold or receive it, and no operator can exclude transactions |
| 90 | supply changes only by program rules or verified bridge messages; no key can freeze, burn from others or upgrade | — | — |
| 85 | — | the chain's canonical bridge, with permissionless proofs | one sequencer with forced inclusion through the L1; or protocol upgrades that can add token powers over an escrow (Tempo: T12 added `burnAt`) |
| 80 | every power (mint, freeze or blocklist, pause, burn from others, upgrade) held by on-chain multisigs needing at least 2 signatures, of an identified issuer or operator | — | — |
| 75 | — | the issuer's official cross-chain infrastructure (lock-and-mint OFT with several verifiers) | — |
| 70 | one key, a 1-of-N multisig, or a contract whose signing threshold cannot be read, holds a power; no single key can upgrade | a custodial wrapper: the underlying held by one identified custodian, with published proof of reserves | an operator that excludes transactions by address (Robinhood Chain's sequencer, [S33]) |
| 65 | — | a canonical bridge without permissionless proofs | — |
| 60 | one key can upgrade the token's code | — | transfers gated by an eligibility list that the protocol checks for the lender (closed tokens, D5) |
| 45 | — | a third-party bridge, or a wrapper without proof of reserves | — |
| 40 | a power held by an unidentified party, or role holders that cannot be read | — | — |
| 0 | a feature the program refuses (§7.2) → not eligible | path unknown → not eligible | no path for a lender to receive the token → not eligible |

How T1 is read on each kind of chain (kept from the third pass): on Solana, the mint and freeze
authorities and, for a program-owned mint, the program's upgrade authority; on EVM chains, a
blacklist, blocklist or pause role is a freeze power, an upgradeable proxy's admin is an upgrade
power, and an externally owned account (no code) is one key; on Tempo, a TIP-20 role that can
pause, `burnBlocked` or `burnAt`, and the admin that can grant those roles, are powers over
balances, including the lending contract's escrow (§2.8.5). Transfer restrictions of equity and
fixed-income tokens (methodologies 1 and 2) are scored in T3.

#### 2.7.4 Eligibility (minimum grade per venue; LD59)

| Venue | Minimum | Status |
|---|---|---|
| Pool market (price or term mode) | **A-** | accepted (LD59, LF41) |
| P2P direct, price mode | **BBB-** | accepted (LD59, LF41) |
| P2P direct, term mode | **BB** | accepted (LD59, LF41) |
| **Niara-direct** (either mode) | **BBB to AAA** | **decided** (LF29); **BBB- excluded** (decided, LF37) |
| Loan currency or fee asset added from now on (§2.7.12, 3a) | **BBB-** and `D2` ≥ $250k on that chain | accepted (LD60, LF41); the currencies decided by the founder (LF4, LF11, LF19, LF25, LF26) stay accepted, and their grades are disclosed |

Below BB nothing is eligible; CCC and D stop new risk and existing loans run off (§2.7.6). A
price-mode loan also needs a valid on-chain price (§3.2): a token with none can only be lent
against in term mode.

#### 2.7.5 Grade → parameters (LD58, accepted by LF41)

| Grade | Max LTV | Liquidation threshold (LT) | Liquidation bonus (LB) = term-mode penalty | Supply cap (× `D2`) | Debt ceiling (USD) | Spread over the benchmark (§5.1) |
|---|---|---|---|---|---|---|
| AAA | 75% | 80% | 5.0% | 5 × | 50 M | 1.00% |
| AA+ | 73% | 79% | 5.5% | 4 × | 35 M | 1.25% |
| AA | 70% | 77% | 6.0% | 3 × | 20 M | 1.50% |
| AA- | 67% | 75% | 6.5% | 2.5 × | 15 M | 1.75% |
| A+ | 65% | 74% | 7.0% | 2.25 × | 12 M | 2.00% |
| A | 62% | 72% | 7.5% | 2 × | 10 M | 2.25% |
| A- | 59% | 70% | 8.0% | 1.5 × | 7 M | 2.50% |
| BBB+ | 55% | 67% | 9.0% | 1.25 × | 4 M | 3.00% |
| BBB | 50% | 62% | 10.0% | 1 × | 2 M | 3.50% |
| BBB- | 45% | 58% | 11.0% | 0.75 × | 1 M | 4.00% |
| BB+ | term mode only, by the formula below, at most 40% | — | 12.0% | 0.5 × | 0.75 M | 4.50% |
| BB | term mode only, by the formula below, at most 35% | — | 12.5% | 0.5 × | 0.5 M | 5.00% |
| BB- and lower | — | — | — | 0 | 0 | not eligible |

The AAA, AA, A, BBB and BB rows keep the third pass's values; the new notches sit between them.
Close factor 50% for every grade; full liquidation below a health of 0.95 (§3.4). In every row
`LT × (1 + LB) < 1` (the largest is AAA's 0.84), so a position at the threshold still holds enough
collateral to pay the liquidator. The **supply cap** limits the collateral deposited (in tokens,
converted from USD at each review); the **debt ceiling** limits the debt, in USD, across every
market, P2P loan and Niara-direct loan that uses that collateral. For a token priced by the Niara
Exchange, the debt ceiling is also at most a third of the cost of manipulating its TWAP (§3.1.5):
an exposure limit against a price attack, not a cap on the grade, and the same for any collateral
priced from one venue's TWAP.

**Asset stress limits (can only lower the grade's values).** With `M1` = the 99th-percentile
one-day fall (previous close to the next day's intraday low, 5 years):

- `LT ≤ (1 − M1) / (1 + LB)`: a position at the threshold survives a 1-in-100 day and still pays
  the bonus;
- `max LTV ≤ LT × (1 − M1)`: from the max LTV, the same day does not reach the threshold.

**Term-mode max LTV at origination.** No liquidation happens during the term, so the collateral at
maturity must still cover the debt, the interest and the penalty after a stressed fall:

`LTV_term ≤ min(max LTV, (1 − M_T) / ((1 + r × T / 365) × (1 + LB)))`

with `T` = term + grace in days and `M_T` = the 99th-percentile fall from the start to day `T`
(point to point). A term that is not a bucket uses the `M_T` of the next bucket up, and `M_T` is
the largest fall over any horizon up to `T` (third pass). **`r` for a fixed-rate loan** (P2P direct)
is the loan's own rate; **for a floating-rate loan** (Niara-direct, LF29, or a SOFR-linked P2P
loan, LF34) it is the rate at origination plus 2 points, as headroom for the benchmark rising during
the term; **for a CPI-U- or IPCA-linked loan** it is the index's last 12-month change (at least 0)
plus the spread plus 2 points (LD63, accepted by LF41; §5.2.2).

**Benchmark: Aave.** Aave v3 on Ethereum, read on-chain on 2026-12-14 (block 26,631,003) [S23]:
**cbBTC** max LTV 81%, liquidation threshold 85%, bonus 7.5%; **WBTC** 81%, 85%, 5.0%. Niara's
best grade stays below Aave's cbBTC values at launch, on purpose: the protocol is new, its depth is
one day's measurement (DP1, NL33), and its oracle path is new. The gap is reviewed with the first year's data
(§2.7.14).

#### 2.7.6 Review cadence and how a downgrade takes effect (LD27)

**Who.** Niara's risk function scores; the lending multisig publishes the rating on-chain. The
rating report (every factor's metric, band and score, the evidence, data and their hashes, and a
reference script that recomputes the scores from the data) goes to the Register; its SHA-256 sits in
`RiskConfig`. Methodology changes (weights, bands) follow the same path as parameter changes, with a
published reason. The risk function is separate from whoever runs Niara-direct lending, and a
rating that touches a large Niara-direct exposure needs a second reviewer (§1.7 rule 4).

**When.**
- **Daily, automated:** `D2`, volatility, one-day falls, oracle age and confidence, peg against the
  underlying, supply, every power over the token (T1, read on-chain) and the chain's status. A
  metric crossing into a lower band for 7 days, or any change of T1, opens an event review.
- **Scheduled full review:** AAA to A- every quarter; BBB+ to BB every month; Niara tokens every
  month and at each NAV, coupon, redemption or corporate event.
- **Event review within 24 hours:** issuer incident or freeze; a peg more than 2% off for an hour;
  oracle outage or confidence over 2% for an hour; any change of a power holder; bridge or chain
  incident; audit finding; a NAV more than one business day late; a redemption gate; a sovereign
  rating change of a country with more than 10% of an issuer's revenue (§2.7.11).

**How a downgrade takes effect.**
1. **At once, without timelock, on new risk only** (the pause path of LF7): caps drop to current
   usage; the max LTV for new borrowing and for collateral withdrawals becomes the new grade's; new
   P2P offers, acceptances and Niara-direct loans are checked against the new grade's eligibility.
   Below a venue's minimum, the venue stops new risk for that collateral.
2. **Existing P2P and Niara-direct loans:** their LT and LB are unchanged (I4); a Niara-direct loan
   keeps its spread (§1.7).
3. **Existing pool positions:** keep the liquidation threshold and bonus in force at their last
   debt increase (as Morpho never changes a market's liquidation LTV [S21]); the market's spread
   changes to the new grade's after a notice: on mainnet the parameter timelock (1 day, LF15), on
   testnet 1 hour (§7.6).
4. **D:** new risk stops at once. Price-mode positions stay liquidatable while a valid price exists;
   without one, price-dependent actions stop and repaying and adding collateral stay open (§3.2
   rule 7). Term loans settle at maturity, by the auction fallback when there is no valid price (§4).
5. **Upgrades** (looser parameters) go through the parameter timelock: 1 day on mainnet (LF15), 1
   hour on testnet. Tightening is immediate, loosening waits.

#### 2.7.7 Every collateral and currency on every chain (computed 2026-12-16)

Inputs read on 2026-12-16 unless said otherwise (Appendix B, fourth and closing passes); bands in
§2.7.3 and §2.7.12. **Re-scored at the close under the missing-data rule (LF40, §2.7.2):** the
network inputs were read again from each chain's own record [S51]; an input that is still not
confirmed scores its worst band; **d** = a documented proxy (DP1: `D2` from one day's measurement at
2% price impact, 2026-12-16, until 30 days exist, NL33). No provisional scores remain.

**(3b) Crypto-native collateral**

| Factor (weight) | cbBTC (Solana) | cbBTC (Base) | ETH as WETH (Base) | SOL (Solana) | HYPE as WHYPE (HyperEVM) |
|---|---|---|---|---|---|
| Stressed volatility (25) | 32.5 | 32.5 | 25 | 5 | 15 |
| Market liquidity (20) | 80 d | 90 d | 100 d | 100 d | 90 d |
| Network security and decentralization (20) | 73.3 | 73.3 | 73.3 | 76.7 | 53.3 |
| Maturity and adoption (10) | 100 | 100 | 100 | 80 | 40 |
| Oracle (10) | 80 | 100 | 100 | 100 | 80 |
| Token layer (15): T1 / T2 / T3 | 70 (70 / 70 / 100) | 60 (60 / 70 / 85) | 85 (90 / 85 / 85) | 100 | 100 |
| **Asset score → grade** | 67.29 → A- | 69.79 → A- | 73.67 → A | 69.58 → A- | 59.42 → BBB |
| **Token-layer grade** | A | BBB | AA | AAA | AAA |
| **Final grade** | **A-** | **BBB** | **A** | **A-** | **BBB** |

Evidence:
- **Stressed volatility** = the average of the ES99 band and the drawdown band, from daily closes.
  BTC-USD (Coinbase, 2021-12-15 to 2026-12-15 [S29]): 10-day 99% expected shortfall 27.54% (→ 40),
  maximum drawdown 69.0% from 2021-12-24 to 2022-11-21 (→ 25). ETH-USD: 33.31% (→ 25), 75.84%
  (→ 25). SOL-USD: 48.15% (→ 10), 95.13% (→ 0). HYPE (Hyperliquid candles, 2024-12-05 to
  2026-12-14 [S32], 2.03 years): 31.60% (→ 25), 68.02% (→ 25), minus 10 for under 3 years of
  history. cbBTC is scored on BTC's history; its own risk of trading away from BTC sits in the
  token layer and the oracle.
- **Market liquidity** (`D2` at 2% impact, selling into USDC, [S48]): cbBTC on Solana $2.875M
  (Jupiter); cbBTC on Base $5.15M (KyberSwap); WETH on Base $15.4M (KyberSwap); SOL $14.6M
  (Jupiter); HYPE $2.55M on HyperEVM (KyberSwap) plus $2.71M of HyperCore HYPE/USDC bids within 2%,
  $5.26M in all (a liquidator reaches HyperCore from HyperEVM, §2.8.3).
- **Network** = the average of N1 (stops of block production in 3 years), N2 (the largest
  entity's share of blocks or stake) and N3 (clients), read at the close from each chain's own
  record [S51].
  - **Bitcoin:** N1 100: in daily block counts from 2023-12-16 to 2026-12-16 (1,096 days,
    blocks 821,383 to 980,338), no day fell below 72 blocks, half the 144-block target; the lowest
    was 98, on 2026-01-24 (mempool.space [S51]). N2 60: Foundry mined 27.64% of 52,288 blocks in a year, AntPool
    18.49%, F2Pool 13.44% (mempool.space [S49]; DP4). N3 60: Bitcoin Core and Bitcoin Knots both run
    as full nodes [S51], shares not published by an official source (DP5).
  - **Ethereum:** N1 100: blocks sampled every 1,800 (about 6 hours) from 2023-12-16 (block 18,794,662) to
    block 26,643,980 (2026-12-16); no window, and no pair of adjacent windows, missed the 300 slots that a
    one-hour stop leaves, except the pair after the Fusaka upgrade of 2025-12-03 (383 missed slots
    in about 13 hours), read block by block: its largest gap is 60 s. N2 60: Lido's 9,644,434
    pooled ETH is **21.61%** of the 44,634,906 ETH in validator balances on the beacon chain (state
    at slot about 15,884,450; DP4). N3 60: ethereum.org lists five execution clients (Geth,
    Nethermind, Besu, Erigon, Reth) and six consensus clients (Lighthouse, Lodestar, Nimbus, Prysm,
    Teku, Grandine) [S51], shares not published by an official source (DP5).
  - **Solana:** N1 70: one stop in 3 years, on 2024-02-06, from about 09:53 to 14:57 UTC, when
    "block production on Solana mainnet beta resumed" (Solana's status page, incident mb-020624
    [S51]); the page lists no other since 2023-12-16. N2 100: the largest of 636 current vote
    accounts holds 3.97% of active stake (`getVoteAccounts` [S49]; DP4). N3 60, measured: by the
    client each validator reports in gossip (`getClusterNodes`, slot 482,267,466 [S51]), Agave and
    its builds (AgaveBam, Jito, Harmonic) hold **80.6%** of active stake, Firedancer and its builds
    (Harmonic, FireBAM) **18.1%**, others 1.3%: one dominant client.
  - **Hyperliquid:** N1 100: Hyperliquid pays perpetual funding on-chain "every hour" [S51], so its
    BTC funding history is an hourly record of the chain running: 26,303 entries from 2023-12-16
    17:00 to 2026-12-16 16:00 UTC, each within 1.3 s of its hour, except one hour missing for every
    coin (2024-08-15 13:00) and three late entries (2023-12-17 22:04, 2025-07-19 10:14, 2025-07-27
    12:01) [S51]. A stop of an hour or more covers an hour mark, so it skips or delays that hour's
    entry; each of the four windows was checked in the chain's blocks. On HyperEVM (since its
    genesis on 2025-02-18), read block by block, the longest stops were about 21 minutes
    (2025-07-19, 09:53 to 10:14 UTC) and 9 minutes (2025-07-27, 11:53 to 12:01), under the hour the
    factor counts. Before HyperEVM, HyperCore's explorer shows blocks inside both windows, never an
    hour apart: on 2023-12-17 at 21:00:00 (the funding), 21:23:48 (height 111,296,673) and 22:04:10
    (the late funding); on 2024-08-15 at 12:00:00, 12:04:56, 12:25:29, 13:22:09, 13:44:33, 13:55:10
    and 14:00:00 (heights 259,086,300 to 259,154,233) [S51]. The longest stop there lies between
    12:25:29 and 13:22:09 on 2024-08-15: under 57 minutes, with the skipped 13:00 funding inside it.
    No stop of an hour or more in 3 years. N2 30: the Hyper Foundation holds 47.73% of stake among
    27 active validators (`validatorSummaries` [S49]). N3 30: one node implementation.
- **Maturity** (CoinGecko, 2026-12-16 [S49]): BTC since 2009, $867.6B; ETH since 2015, $162.1B;
  SOL since 2020, $32.4B (≥ 5 years and ≥ $25B → 80); HYPE since late 2024, $14.7B (≥ 1 year and
  ≥ $1B, under 3 years → 40).
- **Oracle:** cbBTC on Solana: Pyth CBBTC/USD (token-specific) and Chainlink BTC/USD (underlying)
  → 80. cbBTC on Base: Chainlink cbBTC/USD and Pyth CBBTC/USD, two token-specific → 100. ETH on Base:
  Chainlink ETH/USD on Base [S30] (address to record, NL40) and Pyth ETH/USD → 100. SOL: Pyth and
  Chainlink SOL/USD → 100. HYPE: Pyth and Chainlink HYPE/USD, both leaning on Hyperliquid's own
  market → 80 (two providers on one venue).
- **Token layer:** cbBTC on Solana: mint `CTQE6P…` and freeze `DSFAkP…` are plain accounts (T1 70),
  a custodial wrapper with one custodian (T2 70). cbBTC on Base: one externally owned account is the
  proxy admin (T1 60), T2 70, Base's sequencer (T3 85). WETH9 on Base, `0x4200…0006` in Base's contract list [S50],
  has no proxy admin (read), and ETH on Base exists only through bridge deposits (T1 90); Base's canonical
  bridge with permissionless proofs (T2 85; what the bridge adds: §2.7.8); T3 85. Wrapped SOL and
  WHYPE (immutable system contract [S28]): no powers, native: 100.

**(3a) Backed tokens: dollar stablecoins**

| Factor (weight) | USDT (Solana) | USDT0 (HyperEVM) | USDT0 (Tempo) | USDC (Solana) | USDC (Base) | USDC (HyperEVM) | USDG (Robinhood Chain) |
|---|---|---|---|---|---|---|---|
| Reserve quality (30) | 70 | 70 | 70 | 100 | 100 | 100 | 40 |
| Transparency (15) | 70 | 70 | 70 | 100 | 100 | 100 | 85 |
| Redemption (15) | 70 | 55 | 55 | 70 | 70 | 70 | 70 |
| Peg history (15) | 100 | 85 d | 85 d | 55 | 55 | 55 | 85 |
| Issuer and regulation (10) | 50 | 50 | 50 | 100 | 100 | 100 | 100 |
| Token layer (15): T1 / T2 / T3 | 80 (80 / 100 / 100) | 75 (80 / 75 / 100) | 75 (80 / 75 / 85) | 80 (80 / 100 / 100) | 60 (60 / 100 / 85) | 60 (60 / 100 / 100) | 70 (70 / 100 / 70) |
| **Asset score → grade** | 74.00 → A+ | 68.75 → A- | 68.75 → A- | 85.75 → AA | 82.75 → AA | 82.75 → AA | 68.50 → A- |
| **Token-layer grade** | AA- | A+ | A+ | AA- | BBB | BBB | A |
| **Final grade** | **A+** | **A-** | **A-** | **AA-** | **BBB** | **BBB** | **A-** |

**(3a) Backed tokens: euro, real and gold**

| Factor (weight) | EURC (Solana) | EURC (Base) | XAUT0 (HyperEVM) | XAUT0 (Solana) | BRS (Solana) |
|---|---|---|---|---|---|
| Reserve quality (30) | 100 | 100 | 90 | 90 | 40 |
| Transparency (15) | 85 | 85 | 70 | 70 | 55 |
| Redemption (15) | 70 | 70 | 25 | 25 | 70 |
| Peg history, or gold volatility (15) | 35 | 35 | 40 | 40 | 15 |
| Issuer and regulation (10) | 100 | 100 | 50 | 50 | 50 |
| Token layer (15): T1 / T2 / T3 | 80 (80 / 100 / 100) | 60 (60 / 100 / 85) | 75 (80 / 75 / 100) | 70 (70 / 75 / 100) | 70 (70 / 100 / 100) |
| Weighted sum | 80.50 | 77.50 | 63.50 | 62.75 | 48.50 |
| FX adjustment against a USD loan (§2.7.9) | −10 (EUR) | −10 (EUR) | none (gold is scored by its volatility) | none | −15 (BRL) |
| **Asset score → grade** | 70.50 → A | 67.50 → A- | 63.50 → BBB+ | 62.75 → BBB+ | 33.50 → B- |
| **Token-layer grade** | AA- | BBB | A+ | A | A |
| **Final grade** | **A** | **BBB** | **BBB+** | **BBB+** | **B-** |

**What the close changed in these tables (LF40).** USDC and EURC redemption 85 → 70: Circle Mint
"is not available to individuals or small businesses", who go through Circle's on- and off-ramp
partners, and Circle's terms redeem "less fees where applicable" [S42], so the 85 band's fee and
timing are not confirmed (USDC's final grades do not move; its asset score falls from 88.00 to
85.75). EURC reserve 85 → 100 and transparency confirmed at 85: Circle's EURC page states the
reserves are "bankruptcy remote" with "monthly attestation reports … conducted by a Big Four
accounting firm", and its reserve table lists only bank deposits for EURC [S42] (Solana A- → **A**).
USDG reserve 85 → 40 and redemption 85 → 70: the share of "other assets" and the redemption
timing and fee are not published where we could read them (A → **A-**, NL34). BRS reserve 85 → 40:
the share of each instrument is not published (BB → **B-**, still not a currency on Niara). USDT's
70 stands on confirmed facts (Treasury bills alone are about 69% of assets, above the 65% line); the
issuer factors of 50 are the band for an identified issuer whose licence is not confirmed. In the
crypto-native table (3b) the network inputs were read again from each chain's own record (N1 to
N3, below the table); no grade there moves.

Evidence:
- **Tether (USDT, and USDT0, which locks USDT on Ethereum):** Q3 2026 attestation by BDO for Tether
  International, S.A. de C.V.: total assets $191,451,091,374, liabilities $183,496,460,904, excess
  $7,954,630,470; Treasury bills held directly and indirectly $132.4B, about 69% of assets [S40];
  the rest of the composition not broken down here (NL36) → reserve 70 (confirmed: the bills
  alone pass the 65% line; the rest could only raise it).
  Quarterly attestation → transparency 70. Redemption for verified customers, minimum 100,000 USD,
  fee the greater of $1,000 or 0.1%, verification fee 150 USDT [S40] → 70; USDT0 first needs a
  permissionless OFT transfer back to Ethereum, one band lower → 55. Peg: USDT/USD on Bitstamp, five
  years, worst close −0.477% (2022-05-11), no close more than 1% below the peg [S47] → 100; USDT0 is
  under 2 years old (launched in January 2025 [S38]), one band lower → 85 (its own markets not
  measured, NL39; DP3). Licence of the Salvadoran issuing entity not confirmed (NL36) → 50, the
  band for an identified issuer whose licence is not confirmed.
- **USDT0 token layer.** Operated by **Everdawn Labs Limited** (British Virgin Islands; TENET's
  terms, effective 2025-01-14: "TENET is part of Everdawn Labs Limited") [S38]. USDT is locked in
  the Ethereum OFT adapter `0x6C96dE32CEa08842dcc4058c14d3aaAD7Fa41dee` and minted on other chains by
  LayerZero messages checked by three verifiers (LayerZero, TENET, Canary) [S38] → T2 75. **Who can
  freeze:** TENET's docs say "the TENET Network supports blacklisting and freezing
  functionalities" and that on EVM chains "the contract owner maintains an on-chain isBlocked list"
  [S38]. On **HyperEVM** the owner and the proxy admin's owner are the **3-of-5 Safe**
  `0xB64A89AD…Fc541` (third pass, §2.8.3) → T1 80. Audits by ChainSecurity, Guardian and Paladin
  are published in Everdawn Labs' audit repository [S39]. On **Tempo** (read 2026-12-16, block about
  54,144,383): the Safe `0x4DFF9b5b0143E642a3F63a5bcf2d1C328e600bf8` is **3-of-5** and holds
  `DEFAULT_ADMIN`; the OFT `0xaf37E8B6C9ED7f6318979f56Fc287d76c30847ff` holds `ISSUER_ROLE`; the token
  uses transfer policy 3, a **blacklist** in the TIP-403 registry whose admin is the same Safe; no
  address holds the burn-at, burn-blocked or pause roles, and the token's whole role history from its
  creation (block 5,253,168) has two grants only (admin to the Safe, issuer to the OFT) → T1 80. The
  Safe can still grant `BURN_AT_ROLE`, and Tempo's protocol upgrades can add token powers (T3 85).
- **Circle (USDC, EURC):** USDC reserves are bank deposits, overnight reverse repo on Treasuries,
  Treasuries maturing within 3 months and the Circle Reserve Fund, a 2a-7 government money market
  fund managed by BlackRock, held for the benefit of holders → 100. "USDC reserve holdings are fully
  disclosed on a weekly basis" and "a Big Four accounting firm provides monthly third-party
  assurance"; Deloitte audits Circle's financials → 100 [S42]. Redemption at par through Circle
  Mint, which "is not available to individuals or small businesses" (they use Circle's on- and
  off-ramp partners), "less fees where applicable" (USDC terms) [S42]; fee and timing not stated
  (NL35) → 70 (LF40). Peg: USDC/USD on Bitstamp, worst
  close −3.147% (2023-03-11), one close more than 1% below, recovered [S47] → 55. Issuer: Circle
  Internet Financial, LLC (US money transmission licences) and Circle Internet Financial Europe SAS,
  dual issuer under MiCA since 2024-07-01 [S42] → 100. Token layer: on Solana mint and freeze are
  2-of-4 SPL multisigs (§5.4) → 80; on Base and HyperEVM the proxy admin is an externally owned
  account (read: USDC Base admin `0x4fc7…ca44`, EURC Base `0x4fa3…91e1`, USDC HyperEVM
  `0x178d…5080`), so one key can upgrade → 60 (NL35). **EURC:** reserves held at regulated
  financial institutions in the EEA, "bankruptcy remote", and Circle's reserve table lists only bank
  deposits for EURC (deposits at systemically important institutions and other bank deposits) →
  100; "monthly attestation reports are conducted by a Big Four accounting firm" → 85 (weekly
  disclosure is stated for USDC only); redemption as USDC's → 70 [S42]; peg: EURC against EUR on Kraken since 2025-09-23 (449
  days), worst close −4.25% (2025-10-10), 7 closes more than 1% below → 55, one band lower for under
  2 years → 35 (NL38).
- **Paxos (USDG):** issued by Paxos Digital Singapore Pte. Ltd., "a Major Payments Institution
  supervised by the Monetary Authority of Singapore", and by Paxos Issuance Europe under the FIN-FSA
  "in compliance with MiCA" → 100; "fully redeemable from Paxos on a one-to-one basis", timing and
  fee not stated where we read → 70 (LF40); reserves in bankruptcy-remote accounts, "cash, US
  treasuries and other assets", the share of other assets not read → 40 (LF40, NL34);
  monthly attestation reports, by KPMG LLP since 2026-02-27 (Enrome LLP before) → 85 [S43]. Peg:
  USDG/USD on Kraken, 720 days, worst close −0.04%, no close more than 1% below (one +4.9% close on
  2025-02-01) → 100, one band lower for under 2 years → 85 [S47]. Token layer on Robinhood Chain: the
  token `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168` is minted by Paxos through `SupplyControl`
  `0xdf5FfF9cb88B3cAb50572FAE73E2EB08599D25D4` [S43] (T2 100); owner and `DEFAULT_ADMIN` is the
  contract `0xcFA0388f5ddf905FdC08c45c716C15Dc10A14C6F`, which answers neither Safe nor SimpleMultiSig
  threshold calls; Paxos states its roles are held by multisig contracts, and its
  `ASSET_PROTECTION_ROLE` "can freeze and unfreeze" and wipe a frozen balance [S43] → T1 70, the
  band for a contract whose signing threshold cannot be read (NL34);
  the sequencer excludes transactions of sanctioned addresses [S33] → T3 70. Supply 660,768,715.06,
  not paused (block 139,587,763).
- **Tether Gold (XAUT0):** TG Commodities, S.A. de C.V.; the ISAE 3000 (revised) opinion at
  30.09.2026 confirms 827,417.630 troy ounces of gold for the same number of tokens, London Good
  Delivery bars stored in Switzerland and owned by the holders [S41] → reserve 90; quarterly
  opinions → 70. Redemption: whole bars (up to about 430 oz) delivered in Switzerland for 25 bp plus
  delivery costs, or sale for cash less 25 bp [S41] → 40, one band lower for the OFT step back to
  Ethereum → 25. Gold volatility instead of a peg: PAXG-USD, 10-day ES99 12.38% (Kraken, since
  2024-12-26) and 12.48% (Coinbase) → 40; XAUT traded within 2% of PAXG on every Kraken close (worst
  −1.43%), so no further band down [S47]. Licence not confirmed (NL36) → 50. Token layer: on
  HyperEVM the 3-of-5 Safe and a blocklist (T1 80), on Solana mint and freeze by a 1-of-2 SPL
  multisig (T1 70, NL21); OFT path (T2 75).
- **BRS (Nora):** Nora Finance Tecnologia Ltda.; "every BRS is backed by one Brazilian real in
  sovereign and money-market instruments", reserves with Mirae Asset as custodian, "redeems 1:1 for
  reais through PIX" through approved minters; "Fact Finance verifies the reserves independently and
  publishes them live" [S44] → reserve 40 (the share in each instrument not published, LF40),
  transparency 55 (real-time data, no accountant's assurance), redemption 70. No usable market price history (Jupiter filled only $2k, nothing at
  $25k, [S48]) → peg 15. BCB authorisation not confirmed (NL37) → 50. Mint `BRSxQRUa…tUo` (supply
  1,064,339.52 at slot 482,255,841): mint authority a 1-of-2 SPL multisig `mintBG…jTs`, freeze
  authority the plain account `AnPh3S…1Mfh` (read 2026-12-16) → T1 70.

**What the grades mean for listing (eligibility of §2.7.4).**
- **Pool markets** (A- or better): cbBTC on Solana, SOL, ETH on Base. cbBTC on Base and HYPE (BBB)
  and XAUT0 (BBB+) are not pool collateral.
- **Niara-direct** (BBB to AAA): all seven collateral rows. **P2P direct:** all seven, both modes.
- **Loan currencies:** every decided currency grades BBB or better: USDT A+, USDC AA- on Solana and
  BBB on Base and HyperEVM, USDT0 A- (HyperEVM, Tempo), USDG A-. `D2` measured: USDT→USDC on Solana
  $2.275M, USDT0 on HyperEVM $475k (HyperCore USDT0/USDC $430k within 0.15%); USDG on Robinhood and
  USDT0 on Tempo not measured (NL34, NL39), measured before their markets open (§9.2).
- **Fee assets:** EURC (A on Solana, BBB on Base) stays a fee asset (LF11) with a 1.0% conversion
  haircut for its thin depth (LF39; Solana fills at $25k, no full route at $100k; Base $234k).
  **BRS** (B-, thin) is not a currency on Niara.
- **Not rated, so not eligible:** cbBTC on Tempo (NL24); WETH on Robinhood Chain (`D2` not measured;
  Robinhood's canonical bridge would score T2 65 until permissionless proofs are confirmed, and its
  sequencer T3 70); Tempo's bridged USDC.e and EURC.e (F7).

**Parameters of each collateral (from §2.7.5, with the stress limits).**

| Collateral | Final grade | `M1` | Max LTV / LT / LB | Cushion to liquidation | Term-mode max LTV, 7 / 30 / 90 / 180 days, at the floating rate + 2 points (LD63) | Spread; Niara-direct rate today (B = 3.98720%) |
|---|---|---|---|---|---|---|
| cbBTC (Solana) | A- | 10.37% | 59% / 70% / 8.0% | 15.7% | 59% / 59% / 44% / 37% | 2.50%; 6.49% |
| cbBTC (Base) | BBB | 10.37% | 50% / 62% / 10.0% | 19.4% | 50% / 50% / 43% / 36% | 3.50%; 7.49% |
| ETH as WETH (Base) | A | 14.67% | **61%** (stress) / 72% / 7.5% | 15.3% | 61% / 54% / 34% / 26% | 2.25%; 6.24% |
| SOL (Solana) | A- | 16.99% | **58%** (stress) / 70% / 8.0% | 17.1% | 58% / 40% / 28% / 18% | 2.50%; 6.49% |
| HYPE as WHYPE (HyperEVM) | BBB | 15.69% | 50% / 62% / 10.0% | 19.4% | 50% / 50% / 39% / 38% | 3.50%; 7.49% |
| XAUT0 (HyperEVM, Solana) | BBB+ | 6.30% | 55% / 67% / 9.0% | 17.9% | 55% / 55% / 55% / 55% | 3.00%; 6.99% |

`M_T` per bucket (10, 33, 93 and 183 days, 99th percentile, point to point): BTC 22.47%, 33.79%,
51.07%, 57.77%; ETH 26.96%, 40.80%, 62.04%, 70.12%; SOL 35.95%, 56.38%, 68.29%, 79.11%; HYPE 29.3%,
42.6%, 55.2%, 55.2% (largest-fall rule); gold (PAXG) 11.6%, 13.9%, 21.4%, 21.4%. Every cushion
exceeds that asset's 1-in-100 day.

#### 2.7.8 Comparison with the founder's priors (LF30)

| Asset | Prior | Result (chain) | Difference |
|---|---|---|---|
| SOL | BBB+ | **A-** (Solana) | one notch higher |
| BTC | A | **A-** (cbBTC on Solana); **BBB** (cbBTC on Base) | one notch lower; three notches lower |
| HYPE | BBB | **BBB** (WHYPE on HyperEVM) | same |
| ETH | BBB | **A** (WETH on Base) | three notches higher |

- **SOL, one notch above the prior.** Volatility is SOL's weak factor: 5 out of 100 (ES99 48.15%,
  drawdown 95.13%), which costs it 23.75 of 25 points. Everything else is near the top: the deepest
  Solana market measured ($14.6M), two oracles, wrapped SOL with no keys, and stake spread so that
  the largest vote account holds 3.97%. Scored on its asset factors alone (the token layer left out)
  SOL is 64.22, BBB+: **the prior is what SOL is as an asset**; a native token with no keys adds the
  notch. Its stress limits still bind: max LTV 58% instead of A-'s 59%, and term-mode LTVs of 40%,
  28% and 18% for 30, 90 and 180 days.
- **BTC, one notch below the prior on Solana, three on Base.** BTC with a perfect token layer scores
  71.79, A: **the prior is what BTC is as an asset.** The difference is the token. cbBTC on Solana has
  plain-key mint and freeze authorities and one custodian (token layer 70), which costs 4.5 points:
  67.29, A-. On Base one externally owned account can upgrade the cbBTC contract (T1 60): its asset
  score is still 69.79 (A-), but the token-layer grade, BBB, is the ceiling. A native BTC or a
  wrapper with no single upgrade key would be A on either chain.
- **HYPE, as the prior.** 59.42, BBB. Its weak points are history (2.03 years: −10 on volatility,
  maturity 40), the Hyper Foundation's 47.73% of stake and one client (network 53.3) and two oracles
  that both lean on Hyperliquid's market (80). Its strong points are an immutable WHYPE with no keys
  (token layer 100) and $5.26M of depth with HyperCore.
- **ETH on Base, three notches above the prior.** ETH's volatility scores 25, worse than BTC's (ES99
  33.31%, drawdown 75.84%), and that is all of its weakness: on Base ETH has the deepest market
  measured on any chain ($15.4M), two token-specific oracles, full maturity and a token layer of 85.
  Volatility weighs 25% in methodology 3b; for ETH to grade BBB (58 to 62) its other factors would
  have to average about 70 instead of 89.9. If the founder wants volatility to weigh more, that is a
  change of the weights (LF33), which would move every crypto grade, not ETH's alone. ETH's stress
  limit binds (max LTV 61%), and its term-mode LTVs fall fast (34% at 90 days, 26% at 180).

**What Base's canonical bridge adds to ETH (LF30).** ETH on Base is a claim on ETH locked in Base's
bridge contracts on Ethereum, not ETH itself:
1. **A withdrawal takes days.** A withdrawal to Ethereum is proven against a dispute game and
   finalized after its window: since the Beryl upgrade 5 days for a single-proof game, or 1 day on
   the dual-proof path (a TEE proof and a ZK proof for the same proposal), plus a proof maturity
   delay of 1 day on Base Mainnet [S50]. Liquidations do not wait for it: they sell WETH on Base,
   which is why `D2` is measured on Base, not on Ethereum.
2. **The bridge's code and proofs become part of the collateral.** Base states it launched
   permissionless fault proofs in October 2024, decentralized control of contract upgrades through a
   Security Council in April 2025, and reached Stage 1; its Azul upgrade makes ZK proofs a
   permissionless backstop [S50]. A bug in the bridge or the proof system, or an upgrade passed by
   the upgrade keys, could leave ETH on Base without its backing on Ethereum. Scored as T2 85, not
   100 (Security Council membership not read, NL41).
3. **One sequencer.** Coinbase's sequencer orders Base's transactions; deposits from Ethereum can
   force inclusion. Scored as T3 85, and the Base sequencer check of §3.2 rule 9 applies.
4. **No extra key over the token.** The WETH predeploy has no admin (T1 90: ETH on Base comes only
   from bridge deposits).

#### 2.7.9 Methodology (1): fixed income (LF32, LF33)

For Niara-issued and partner-issued bonds, notes, bills and funds holding them (Exchange
FixedIncome and Credit tokens).

| Factor | Weight | Metric and bands (LD53; bands baseline, LF42) |
|---|---|---|
| **Issuer credit** | 30 | 70% issuer metrics + 30% country score, with the concentration limit (§2.7.11). Issuer metrics of a corporate = the average of four sub-scores: **leverage** (net debt / EBITDA: ≤ 1.0× 100, ≤ 2.0× 85, ≤ 3.0× 70, ≤ 4.0× 55, ≤ 5.0× 40, ≤ 6.0× 25, worse or EBITDA ≤ 0: 10); **interest cover** (EBITDA / interest: ≥ 8× 100, ≥ 5× 85, ≥ 3× 70, ≥ 2× 55, ≥ 1.5× 40, ≥ 1× 25, less 10); **size** (annual revenue in USD: ≥ $1B 100, ≥ $250M 85, ≥ $50M 70, ≥ $10M 55, ≥ $2M 40, less 25); **record** (audited statements for 3 years or more and no default in 5 years 100; audited for 1 to 2 years 70; unaudited, with Niara KYB and filed statements 50; first issuance with under a year of statements 25; a default in 5 years 10). For a government issuer, issuer metrics = its sovereign score (§2.7.11). A default → D. |
| **Structure and security** | 15 | 100: a direct claim on a sovereign, or a bankruptcy-remote vehicle holding only the eligible assets with an independent custodian; 85: senior secured, collateral in a separate vehicle or under fiduciary ownership, coverage ≥ 120%; 70: senior secured with coverage of 100–120%, or guaranteed by an entity whose issuer credit is ≥ 70; 55: senior unsecured; 35: subordinated; 15: perpetual, or interest payable in kind at the issuer's option |
| **Duration and rate risk** | 10 | modified duration (for a floating-rate note, the time to the next reset): ≤ 3 months 100; ≤ 1 year 85; ≤ 2 years 70; ≤ 3 years 60; ≤ 5 years 45; ≤ 7 years 30; ≤ 10 years 20; longer or perpetual 10. A loan's maturity plus grace must end at least 7 days before the token's maturity or redemption date (third pass rule, kept) |
| **Liquidity and redemption** | 15 | **Government bonds redeem D+0 (LF32):** any holder at par or NAV the same day 100; D+1 90. **A corporate bond with an automatic buyback clause set at issuance** (the issuer buys back on request at a stated price within 5 business days): with a funded buyback reserve of at least 10% of the issue 80, unfunded 70. **A corporate bond without that clause needs the Exchange's secondary market (LF32, §12 X1)** and scores its `D2` there: ≥ $2M 75; ≥ $500k 60; ≥ $100k 45; ≥ $20k 30; less, or no secondary market yet, 10. Suspended redemption → D |
| **Pricing and NAV** | 10 | 100: two independent third-party price feeds on the chain; 85: an independent administrator's daily NAV delivered by a third-party feed; 70: an independent administrator's daily NAV posted by the issuer; 55: the issuer's daily NAV checked monthly by an independent party; 40: the Exchange's on-chain TWAP with at least 30 days of valid windows (§3.1.5); 20: the issuer's own price, or a shorter TWAP history; 0: none |
| **Token layer** | 20 | §2.7.3 |
| **FX adjustment** | points | when the bond's currency is not the loan's (LD56, accepted by LF41): by the pair's 10-day 99% expected shortfall over 5 years: ≤ 2% → −3; ≤ 4% → −6; ≤ 6% → −10; ≤ 10% → −15; ≤ 15% → −20; more → −30. Today (FRED, 2021-12 to 2026-12 [S47]): **EUR/USD 4.18% → −10**; **BRL/USD 8.04% → −15** (drawdowns 16.29% and 25.56%). Gold tokens take none: their volatility is already their peg factor (§2.7.12) |

**Why the secondary market matters (LF32).** A corporate bond with no buyback clause can be turned
into dollars before maturity only by selling it. Until the Exchange runs a secondary market for
fixed income (§12, X1), such a bond scores 10 on liquidity and at most 20 on pricing, which keeps it
out of every venue (model FI-2, §2.7.13). A government bond that redeems D+0 needs no market to be
liquid.

#### 2.7.10 Methodology (2): variable income (LF33)

For equity tokens (Exchange Equity tokens, and partners' equity tokens).

| Factor | Weight | Metric and bands (LD53; bands baseline, LF42) |
|---|---|---|
| **Issuer fundamentals** | 25 | 70% issuer metrics + 30% country score, with the concentration limit (§2.7.11). Issuer metrics = the average of: leverage and size as in §2.7.9; **profitability** (positive net income in each of the last 3 years 100; 2 of 3 → 70; 1 of 3 → 45; none → 20); record as in §2.7.9 |
| **Stressed volatility** | 20 | the average of the 10-day ES99 band and the maximum drawdown band of §2.7.12 (3b), from the token's USD price (so currency risk is inside it). Under 3 years of own history: −10. **No history, or under 1 year:** a peer proxy (an index or listed peers of the same sector and country, named in the report) with −15 |
| **Liquidity** | 20 | `D2` bands of §2.7.12 (3b), on the Exchange and any DEX on that chain |
| **Price quality** | 10 | the oracle bands of §2.7.12 (3b); an Exchange TWAP alone scores 20 |
| **Concentration** | 10 | the top 10 holders' share of the float (leaving out the Exchange's and the lending program's escrows): ≤ 30% 100; ≤ 50% 80; ≤ 70% 55; ≤ 85% 30; more 10 |
| **Token layer** | 15 | §2.7.3; transfer restrictions (closed tokens, D5) score in T3 |

#### 2.7.11 Country risk (inside issuer credit and issuer fundamentals; LF33, LD55)

**Method (decided, LF33).**
1. **Country score** = `Σ (share of the issuer's revenue in country c × sovereign score of c)`.
2. **Sovereign score** = the average, over S&P, Moody's and Fitch where each rates the country, of
   the score of its long-term **foreign-currency** rating. Each rating maps to the middle of
   Niara's band for the same notch (LD55, accepted by LF41): AAA/Aaa 95; AA+/Aa1 88; AA/Aa2 84; AA-/Aa3 80;
   A+/A1 76; A/A2 72; A-/A3 68; BBB+/Baa1 64; BBB/Baa2 60; BBB-/Baa3 56; BB+/Ba1 52; BB/Ba2 48;
   BB-/Ba3 44; B+/B1 40; B/B2 36; B-/B3 32; CCC+/Caa1 25; CCC/Caa2 20; CCC-/Caa3 15; CC/Ca 10; C 5;
   SD/D 0.
3. **Factor** = 70% × issuer metrics + 30% × country score.
4. **Concentration limit:** if one country has more than 50% of revenue, the factor is at most that
   country's sovereign score + 10.

**Ratings used (not confirmed from the agencies' own pages, NL30).** Brazil: S&P BB, Moody's Ba1,
Fitch BB, all stable → (48 + 52 + 48) / 3 = **49.33**. United States: S&P AA+, Moody's Aa1, Fitch
AA+ → **88**. The Tesouro Nacional's page names S&P, Fitch and Moody's as the agencies Brazil has
contracts with [S45]; its ratings table did not load for our reader, and the agencies' sites refused
it, so these values come from press reports and must be confirmed before use (a pre-mainnet check,
NL30). Under the missing-data rule (LF40), a live rating that needs a sovereign score before it is
confirmed scores it at 0, the worst band; the worked examples below are models.

**Worked example 1: an SME with all its revenue in Brazil.** Issuer metrics 70 (leverage 2.5× → 70,
interest cover 3.5× → 70, revenue $60M → 70, audited for 2 years → 70).
- Country score = 100% × 49.33 = 49.33.
- Factor = 0.7 × 70 + 0.3 × 49.33 = 49.00 + 14.80 = 63.80.
- Brazil has more than 50% of revenue, so the factor is at most 49.33 + 10 = 59.33.
- **Issuer credit = 59.33.** The same SME with issuer metrics of 90 would compute 77.80 and still be
  held at **59.33**: a company with all its revenue in one country is not rated far above that
  country.

**Worked example 2: a company with 60% of revenue in the United States and 40% in Brazil.** Issuer
metrics 70.
- Country score = 0.6 × 88 + 0.4 × 49.33 = 52.80 + 19.73 = 72.53.
- Factor = 0.7 × 70 + 0.3 × 72.53 = 49.00 + 21.76 = 70.76.
- The United States has more than 50%; its limit, 88 + 10 = 98, does not bind.
- **Issuer credit = 70.76**, 11.43 points above the Brazil-only SME with the same metrics.

#### 2.7.12 Methodology (3): currencies and commodities (LF27, LF33)

**(3a) Backed tokens.** For stablecoins and gold tokens. Bands (LD53; baseline, LF42):

| Factor | Weight | Bands |
|---|---|---|
| **Reserve quality** | 30 | 100: only cash, Treasury bills of 3 months or less, overnight Treasury repo and government money market funds, segregated for holders; 85: at least 90% of those; 70: at least 65%; 55: at least 50%; 40: less; gold: allocated LBMA Good Delivery gold in a named vault, matched to supply by an assurance report, 90 |
| **Transparency** | 15 | 100: weekly reserve disclosure, monthly assurance by an accounting firm, and the issuer's audited financial statements; 85: monthly assurance; 70: quarterly assurance (ISAE 3000 or AICPA attestation); 55: real-time third-party data, without an accountant's assurance; 35: the issuer's own figures; 0: none |
| **Redemption** | 15 | 100: any holder, at par, the same day, no fee and no minimum above $1,000; 85: onboarded holders, at par, D+0 or D+1, fee ≤ 0.1%; 70: a minimum of $100,000 or more, a fee above 0.1%, or only through approved intermediaries; 55: a 70 case that a holder on this chain reaches only after a second step (below); 40: physical delivery in whole units only, or a cash sale at a spread of 0.25% or more; 25: gated or at the issuer's discretion, or a 40 case behind a second step; 0: suspended → D. **One band lower** when a holder on this chain must first move the token to another chain (an OFT transfer back to the issuer's chain) |
| **Peg history** | 15 | daily closes against the reference (the currency, or for EURC the euro), 5 years, on a venue with a median daily volume of at least $100k: 100: worst close ≥ −0.5% and no close more than 1% below; 85: worst ≥ −1%; 70: worst ≥ −3% and at most 3 closes more than 1% below; 55: worst ≥ −5% and at most 10; 35: worst ≥ −10%, or more than 10; 15: worse but recovered within 30 days, or no usable history; 0: not recovered. Under 2 years of history: one band lower |
| **Gold volatility** (gold tokens, instead of the peg) | 15 | 10-day ES99 of gold in USD: ≤ 3% 100; ≤ 5% 85; ≤ 8% 70; ≤ 12% 55; ≤ 16% 40; ≤ 20% 25; more 10. One band lower if the token's daily close was ever more than 2% from spot gold (or a gold-token benchmark) |
| **Issuer and regulation** | 10 | 100: a stablecoin or e-money licence covering the token (a US trust charter or federal stablecoin licence, MiCA e-money token, MAS); 85: money transmission or major payment institution licences; 70: registered with a digital-asset regulator elsewhere; 50: identified issuer, licence not confirmed; 25: no reports; 0: unknown → not eligible |
| **Token layer** | 15 | §2.7.3 |
| **FX adjustment** | points | as §2.7.9, when the token's currency is not the loan's (LD56, accepted by LF41) |

**Which stablecoins Niara accepts (LF27).** Dollar- and gold-backed stablecoins that have liquidity:
a grade of BBB- or better and `D2` ≥ $250k on that chain (LD60, accepted by LF41). The decided
currencies (USDT, USDC, USDT0, USDG) and fee assets (LF11, LF19) stay; any new one passes this test
first.

**(3b) Crypto-native.** Bands (LD53; baseline, LF42):

| Factor | Weight | Bands |
|---|---|---|
| **Stressed volatility** | 25 | the average of two bands from 5 years of daily closes (or since launch): **10-day ES99**: ≤ 5% 100; ≤ 10% 85; ≤ 15% 70; ≤ 20% 60; ≤ 25% 50; ≤ 30% 40; ≤ 40% 25; ≤ 50% 10; more 0. **Maximum drawdown**: ≤ 10% 100; ≤ 20% 85; ≤ 35% 70; ≤ 50% 55; ≤ 65% 40; ≤ 80% 25; ≤ 90% 10; more 0. Under 3 years of history −10; under 1 year, a peer proxy −15 |
| **Market liquidity** | 20 | `D2` = the USD amount sold within 2% price impact on that chain (DEX routes, the Niara Exchange book and, for HYPE, HyperCore's spot book), the median of 30 daily measurements: ≥ $10M 100; ≥ $5M 90; ≥ $2M 80; ≥ $1M 70; ≥ $500k 60; ≥ $250k 50; ≥ $100k 40; ≥ $20k 20; less 0 |
| **Network security and decentralization** | 20 | the average of **N1** stops of block production in 3 years (none 100; 1 → 70; 2 to 3 → 40; more 10), a stop being an hour or more without blocks in the chain's own record or on its official status page (for proof of work, which has hour-long gaps by chance, a day with fewer than half the target blocks), **N2** the largest entity's share of blocks or stake (< 10% 100; < 20% 80; < 33% 60; < 50% 30; more 0) and **N3** clients (two or more, none above 66%: 100; one dominant: 60; one only: 30) |
| **Maturity and adoption** | 10 | 100: 10 years or more and ≥ $100B market value; 80: 5 years and ≥ $25B; 60: 3 years and ≥ $5B; 40: 1 year and ≥ $1B; 20: otherwise |
| **Oracle** | 10 | 100: token-specific feeds from two independent providers on that chain; 80: a token-specific feed plus an underlying-asset feed, or two providers that both price from one venue; 60: an underlying-asset feed only; 40: an independent administrator's NAV; 20: the issuer's NAV or an Exchange TWAP only; 0: none |
| **Token layer** | 15 | §2.7.3 |

**(3c) Tokenized commodities.** Bands (LD53; baseline, LF42); no commodity token is listed today,
so §2.7.13 gives models only.

| Factor | Weight | Bands |
|---|---|---|
| **Title and custody of the physical** | 25 | 100: warehouse receipts registered with a licensed registry, a certified warehouse, insurance for the full value and a monthly independent physical audit; 80: certified warehouse, insurance and a quarterly audit; 60: certified warehouse, insurance and a yearly audit (or animals individually registered on an identified farm, insured, audited quarterly); 40: uncertified storage, insured; 20: no insurance or audit; 0: no evidence of title → not eligible |
| **Price reference and oracle** | 20 | 100: an exchange futures or spot index with a daily settlement, delivered by two third-party feeds, and the basis to the physical location measured at ≤ 5% (99th percentile); 80: one third-party feed, basis ≤ 10%; 60: a daily reference posted by Niara's keeper (as the benchmark, §5.1), basis measured; 40: a monthly reference, or basis not measured; 20: the issuer's own price; 0: none |
| **Stressed volatility with seasonality** | 20 | the 3b volatility average, from the reference price (10-day ES99 from monthly data scaled by √(10/21)), minus a seasonality charge by the average seasonal swing: ≤ 3% → 0; ≤ 6% → −5; ≤ 10% → −10; more → −15 |
| **Liquidity and redemption** | 15 | 100: physical delivery or cash settlement at the reference on demand within D+2, any holder; 80: within D+5; 60: monthly windows; 40: only in large lots or at harvest or maturity windows; 20: none, but an Exchange market with `D2` ≥ $100k; 0: none |
| **Perishability, storage and biological risk** | 10 | 100: none (precious metals); 90: non-perishable bulk with handling losses (iron ore, base metals); 60: storable crops in certified storage up to 12 months (corn, soy, coffee, sugar); 40: cold-chain goods (frozen meat); 25: live animals (disease, mortality, weight); 10: fresh produce |
| **Token layer** | 10 | §2.7.3 |

Commodity tokens are traded under the Exchange's currencies area (§12, X2), which gives them the
`D2` and the TWAP the methodology reads.

#### 2.7.13 Model examples: fixed income, variable income, commodities

Models, not products: their inputs are stated, not measured, except where a source is cited.

**Fixed income.**

| Model | Issuer credit (30) | Structure (15) | Duration (10) | Liquidity and redemption (15) | Pricing (10) | Token layer (20) | FX | Score → asset grade | Final |
|---|---|---|---|---|---|---|---|---|---|
| **FI-1** US Treasury bills ≤ 3 months in a bankruptcy-remote vehicle; redeems D+0 (LF32); administrator NAV posted by the issuer; Solana, no freeze, mint by a 2-of-3 multisig | 88 (US) | 100 | 100 | 100 | 70 | 80 | — | 89.40 → AA+ | **AA-** (token layer 80) |
| FI-1 with minting only by program rules (T1 90) | 88 | 100 | 100 | 100 | 70 | 90 | — | 91.40 → AAA | **AAA** |
| **FI-2** the Brazil-only SME of §2.7.11, a BRL bond, 2 years, senior unsecured, no buyback clause, no secondary market yet | 59.33 | 55 | 70 | 10 | 20 | 80 | −15 | 37.55 → B | **B: not eligible** |
| FI-2 with a funded buyback clause and 30 days of Exchange TWAP | 59.33 | 55 | 70 | 80 | 40 | 80 | −15 | 50.05 → BB+ | **BB+** (P2P term mode) |
| FI-2 in USD instead of BRL | 59.33 | 55 | 70 | 80 | 40 | 80 | — | 65.05 → BBB+ | **BBB+** |
| **FI-3** the 60% US / 40% Brazil company, a USD bond, otherwise as the line above | 70.76 | 55 | 70 | 80 | 40 | 80 | — | 68.48 → A- | **A-** |

FI-1 shows the token-layer ceiling at work: the asset is AA+, but a 2-of-3 mint multisig makes the
token AA-. FI-2 shows LF32: without a buyback clause and without the Exchange's secondary market the
bond is not collateral at all.

**Variable income: the third pass's model SME equity token** (Brazil-only issuer with the metrics
above, 6 months of trading on the Niara Exchange only, `D2` $25k, no third-party feed, top 10
holders 70%, Solana, no freeze). Issuer fundamentals 59.33 (the Brazil limit); stressed volatility
30 (a peer proxy with a 10-day ES99 of 25% → 50 and a drawdown of 55% → 40, model inputs, minus 15);
liquidity 20; price quality 20; concentration 55; token layer 80 → **44.33, BB-: not eligible**.
After 12 months of its own history (−10 instead of −15), `D2` ≥ $100k and 30 days of valid TWAP
(price 40): 51.33, **BB+** (P2P term mode). With `D2` ≥ $500k, a third-party feed (80) and the top
10 down to 50%: 61.83, **BBB**.

**Tokenized commodities** (prices: IMF primary commodity prices, monthly, via FRED [S47]).

| Model | Title and custody (25) | Price reference (20) | Volatility with seasonality (20) | Liquidity and redemption (15) | Perishability (10) | Token layer (10) | Score → grade |
|---|---|---|---|---|---|---|---|
| **Corn**, warehouse receipts in a certified silo, delivery or cash within D+5 | 80 | 60 | 45: ES99 10-day 12.96% → 70, drawdown 56.76% → 40, seasonal swing 9.05% (high June, low August) → −10 | 80 | 60 | 80 | **67.00 → A-** |
| **Iron ore**, bonded port stockpile, delivery only in cargo lots | 80 | 60 | 27.5: 18.71% → 60, 78.16% → 25, swing 13.01% → −15 | 40 | 90 | 80 | **60.50 → BBB** |
| **Cattle**, registered animals on an identified farm, monthly cash windows (beef prices as the proxy) | 60 | 60 | 65: 8.54% → 85, 41.58% → 55, swing 4.33% → −5 | 60 | 25 | 80 | **59.50 → BBB** |

Corn reaches A- only because its title, redemption and storage inputs are the best a well-built
product could show; each is a document to check at listing, and the IMF's monthly series is a
proxy for the exchange reference the product would use (NL42).

#### 2.7.14 Calibration plan (LD64, accepted by LF41)

**Before mainnet: back-test.**
1. **The parameters of each grade against history.** For each rated collateral, open a simulated
   position at the grade's max LTV on every day of the price history (5 years, or since launch),
   liquidate it at the threshold with the day's intraday low and the slippage that the measured
   `D2` implies, and record bad debt. Pass: no bad debt on the 1-in-100 day for every grade from
   BBB- up; for term mode, no shortfall at the 99th percentile of each bucket. A failing grade gets
   lower LTVs or thresholds before devnet parameters are set (§9.1 Economics).
2. **The methodology against known events.** Score each rated token as of the day before past
   stress events, with the data available then: USDC before 2023-03-11, USDT before 2022-05-11, SOL
   before 2022-11-09, BTC before 2022-06 and 2022-11, gold before 2026-01-30. Pass: the grade at the
   time gave parameters that a position at max LTV survived, or the weak factor that the event hit
   was already scored low. Every failure is written up with the band that changes and why.
3. **`D2` for 30 days** on every chain, so the liquidity factor stops resting on proxy DP1 (NL33).

**After launch.**
- **Quarterly review:** recompute every factor; compare realised drawdowns, liquidation outcomes,
  slippage and bad debt with what each grade assumed; publish a calibration report in the Register
  (inputs, scripts and hashes). Changes to bands, weights or parameters go through the parameter
  timelock (loosening) or apply at once (tightening, §2.7.6).
- **Yearly:** a second reviewer, outside the team that scores, reviews the bands and weights.
- **Any time:** an event review (§2.7.6) that shows a band misjudged a risk opens a methodology
  change.

### 2.8 Assets per chain: collateral, loan currencies, fee assets (LF19, LF21; LD36, LD40, LD41)

**Rules.** (1) Official only: the issuer's own contract, or its official infrastructure (F7, LF19);
no third-party bridged copy (ETH on Base arrives through Base's own canonical bridge, LF30). (2)
Collateral and loan always on the same chain (§1.6.4, LF23). (3) Where a testnet has no official
deployment, a **Niara TEST token**, never presented as real (§2.8.6). (4) The issuer of every token
is shown wherever the token appears (LF31, §8.5). (5) A token is collateral or a currency only with
a grade (§2.7.7).

Addresses come from the issuer's official list (cited); supplies and authorities were read by us
on-chain on 2026-12-16 (blocks in Appendix B). "EOA" = an externally owned account (a plain key).

#### 2.8.1 Summary (mainnet)

| Asset | Solana | Base | Robinhood Chain | HyperEVM | Tempo |
|---|---|---|---|---|---|
| **USDT** | loan, fee (first priority) | none: Tether does not issue on Base, no USDT0 | none | **USDT0**: loan and fee (LF26) | **USDT0**: loan and fee (LF26) |
| **USDG** | not used | not used | **loan, fee** (LF25) | not used | not used |
| **USDC** | loan, fee | loan, fee | none (not on Circle's list) | loan, fee | none: only USDC.e, bridged by Stargate |
| **EURC** | fee | fee | none (not on Circle's list) | none | none: only EURC.e, bridged by Stargate |
| **BTC** | cbBTC: collateral, fee | cbBTC: collateral, fee | none found (NL26) | none official | cbBTC listed by Tempo, issuer not confirmed: not accepted (NL24) |
| **ETH** | none | **WETH** (ETH through Base's canonical bridge): collateral (LF30) | WETH: not rated (`D2` not measured) | none | none |
| **SOL** | collateral, fee | none | none | none | none |
| **HYPE** | none | none | none | **WHYPE**: collateral, fee | none |
| **XAUT** | **XAUT0**: collateral, fee | none | none | **XAUT0**: collateral, fee | none |
| **Niara tokens** | collateral | collateral | collateral | collateral | collateral |

A Chainlink price feed on a chain does not mean the token is there officially: Chainlink lists
HYPE/USD and SOL/USD on Base and CBBTC/USD on Robinhood and Tempo [S30], which are prices, not
tokens.

#### 2.8.2 Base (8453; testnet Base Sepolia, 84532)

| Asset | Contract (source) | Dec. | Supply (read) | Authorities (read) | Base Sepolia |
|---|---|---|---|---|---|
| USDC | `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` (Circle [S27]) | 6 | 4,131,290,422.92 | upgradeable FiatToken; pauser and blacklister are EOAs; proxy admin an EOA, `0x4fc7…ca44` (read 2026-12-16, block 71,216,848) | Circle's USDC `0x036CbD53842c5426634e7929541eC2318f3dCF7e` [S27] |
| EURC | `0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42` (Circle [S27]) | 6 | 46,444,852.70 | upgradeable FiatToken; blacklister an EOA; proxy admin an EOA, `0x4fa3…91e1` (read 2026-12-16) | Circle's EURC `0x808456652fdb597867f38412077A9182bf77359F` [S27] |
| cbBTC | `0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf` (read: symbol cbBTC; Chainlink lists cbBTC/USD and a cbBTC proof-of-reserve feed on Base [S30]; Coinbase's own page refused our reader, NL3) | 8 | 48,964.53 | upgradeable proxy; owner, master minter, pauser, blacklister and proxy admin are each an EOA | no contract at that address: **Niara TEST cbBTC** |
| WETH (ETH) | `0x4200000000000000000000000000000000000006`, WETH9 (Base's contract list [S50]) | 18 | 299,928.63 (block 71,216,848) | none: no proxy admin (read); ETH enters Base only through the canonical bridge (§2.7.8) | WETH9 at the same address on Base Sepolia [S50], wrapping Sepolia ETH bridged to Base Sepolia: a testnet token with no value, labelled as such |

#### 2.8.3 HyperEVM (999; testnet 998)

| Asset | Contract (source) | Dec. | Supply (read) | Authorities (read) | Testnet |
|---|---|---|---|---|---|
| USDC | `0xb88339CB7199b77E23DB6E890353E22632Ba630f` (Circle [S27]) | 6 | 5,500,093,976.92 | upgradeable FiatToken; blacklister an EOA; proxy admin an EOA, `0x178d…5080` (read 2026-12-16, block 54,062,845) | Circle's USDC `0x2B3370eE501B4a559b57D449569354196457D8Ab` [S27] |
| USDT0 | `0xB8CE59FC3717ada4C02eaDF9682A9e934F625ebb` (TENET deployments [S35]) | 6 | 39,840,191.65 | upgradeable proxy; proxy admin's owner and token owner the **3-of-5 Safe** `0xb64a89ad247a2d691a728bb6822a85eedd7fc541`; a blocklist (`isBlocked`) | none listed: **Niara TEST USDT0** |
| XAUT0 | `0xf4D9235269a96aaDaFc9aDAe454a0618eBE37949` (TENET deployments [S35]) | 6 | 3,902.75 | the same 3-of-5 Safe; a blocklist (`isBlocked`); who may block not confirmed (NL27) | none listed: **Niara TEST XAUT0** |
| HYPE, as WHYPE | `0x5555555555555555555555555555555555555555` ("a canonical system contract", immutable, Hyperliquid [S32]) | 18 | 2,930,864.78 | none | the same address on testnet (104,093.60 WHYPE), wrapping testnet HYPE: Hyperliquid's own testnet token, no value, labelled as such |

**USDT0 counts as USDT here (decided, LF26).** USDT0 is operated by Everdawn Labs Limited (British
Virgin Islands), which runs the TENET Network ("TENET is part of Everdawn Labs Limited", terms
effective 2025-01-14 [S38]); it is USDT locked in the Ethereum OFT adapter and minted here by
LayerZero messages that three verifiers (LayerZero, TENET, Canary) must confirm [S38]. **Who can
freeze it:** "the contract owner maintains an on-chain isBlocked list" [S38]; on HyperEVM the owner
is the 3-of-5 Safe above, which is also the proxy admin's owner, so the same Safe can block an
address or upgrade the contract. Graded A- (§2.7.7).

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
- **USDG is the loan currency on Robinhood Chain and is accepted for fees there (decided, LF25).**
  Issuer: Paxos Digital Singapore Pte. Ltd. (MAS Major Payments Institution) and Paxos Issuance
  Europe (FIN-FSA, MiCA) [S43]. Paxos's docs list this token, its `SupplyControl`
  `0xdf5FfF9cb88B3cAb50572FAE73E2EB08599D25D4` and an OFT `0x0d54755f5106BfdB43f7a35f5D49a23F940628d1`
  on Robinhood Chain [S43]. Read on 2026-12-16 (block 139,587,763): supply 660,768,715.06, not paused;
  owner and `DEFAULT_ADMIN` the contract `0xcFA0388f5ddf905FdC08c45c716C15Dc10A14C6F`, whose signing
  threshold could not be read (NL34). **Who can freeze it:** Paxos's asset-protection role, which
  "can freeze and unfreeze" an address and wipe a frozen balance [S43]; and Robinhood's sequencer
  excludes transactions of sanctioned addresses [S33]. Graded **A** (§2.7.7). Fees on Robinhood Chain
  are paid in USDG first (the chain has no USDT, §5.4).
- **Collateral:** no third-party token on Robinhood Chain is rated yet (WETH's `D2` was not
  measured), so at launch only Niara tokens. Robinhood Stock Tokens are not Niara tokenized products
  and are not collateral (LF2).
- **Testnet:** neither USDG nor WETH has code at those addresses on testnet (read); every asset is
  a Niara TEST token (**Niara TEST USDG** for the loan currency).

#### 2.8.5 Tempo (4217; testnet Moderato, 42431)

| Asset | Contract (Tempo verified list [S34]) | Dec. | Supply (read) | Status |
|---|---|---|---|---|
| USDT0 | `0x20C00000000000000000000014f22CA97301EB73` (also in TENET's deployments [S35]) | 6 | 6,644,022.76 (6,153,571.08 at block about 54,144,383) | **loan and fee currency (LF26)**; transfer policy 3, a blacklist administered by USDT0's 3-of-5 Safe (below) |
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
  and publish them in the rating report; score them in the token layer's T1 (§2.7.3);
- watch those events daily; any change opens an event review (§2.7.6); a burn from the contract
  is a collateral event (D);
- the contract compares each vault's real balance with its records before every action; a shortfall
  pauses new risk in that token and records the loss as bad debt in that market only (§3.6).

**USDT0 on Tempo: role holders read (2026-12-16, LF26).** Every `RoleMembershipUpdated` event of
the token from its creation block (5,253,168) to block about 54,144,383, read in pages under the
RPC's limit, shows **two grants and nothing else**: `DEFAULT_ADMIN` to the Safe
`0x4DFF9b5b0143E642a3F63a5bcf2d1C328e600bf8` (TENET's deployments [S35]), a **3-of-5** Safe (read), and
`ISSUER_ROLE` to the OFT `0xaf37E8B6C9ED7f6318979f56Fc287d76c30847ff`. No address holds the pause,
`burnBlocked` or `burnAt` roles, neither the Safe, the OFT nor the TempoOFTWrapper
`0xbb95daf376cd63f258d7c37a4efe57c10055e8e0` (each checked with `hasRole`). Transfer policy 3 is a
**blacklist** in the TIP-403 registry whose admin is the same Safe. So **who can freeze USDT0 on
Tempo:** the 3-of-5 Safe, by adding an address to policy 3; and, as admin, it could grant
`BURN_AT_ROLE` or the pause role at any time, which the daily watch above would see. Operator:
Everdawn Labs Limited (§2.8.3). This resolves LD52's listing check for USDT0; cbBTC on Tempo stays
unread (NL24).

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
   **2 points**; HYPE 1.5, so **2 points**; XAUT0 0.85, so **1 point**; ETH 0.5% + 3 × 122.4% ×
   0.00195 = 1.2, so **1 point**. Testnet values with the fourth pass's grades (§2.7.7): cbBTC on
   Solana (A-) max LTV 58%, LT 69%; cbBTC on Base (BBB) 49%, 61%; ETH on Base (A) 60%, 71%; SOL (A-)
   56%, 68%; HYPE (BBB) 48%, 60%; XAUT0 (BBB+) 54%, 66%. The same buffers apply on the EVM testnets,
   whose mirror follows the mainnet feeds' own heartbeats (§3.1.6).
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
Niara runs. So its price comes only from what the chain can prove. Its rating is not capped (LF18,
LF33, §2.7.2): a TWAP-only price scores 20 on price quality or pricing, and the TWAP debt ceiling
(§2.7.5) limits what it can secure.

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
  as in §2.7.12. Depth cannot be proven on-chain, so it feeds the rating, not an on-chain gate.
- **Manipulation cost.** To move a 24-hour TWAP up by 10%, an attacker must buy the asks up to +10%
  and hold the price there for the window while anyone can sell into it. `C10` = that cost,
  estimated from the depth snapshots. **Debt ceiling ≤ C10 / 3** (§2.7.5): pushing the price to
  gain on a loan costs more than it pays.
- **Fixed income with a NAV:** price = min(NAV, TWAP); new risk pauses when they differ by more
  than 2%.
- **Rating:** no cap (LF18, LF33, §2.7.2). A TWAP-only price scores low on price quality and a
  short history low on stressed volatility, so the methodology itself lowers the grade; the TWAP
  debt ceiling still applies (§2.7.5). The second pass's BBB / BB cap is removed.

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
| cbBTC (Solana) | A- | 59% / 58% | 70% / 69% | 8.0% | 50% |
| cbBTC (Base) | BBB | 50% / 49% | 62% / 61% | 10.0% | 50% |
| ETH as WETH (Base) | A | 61% / 60% (stress limit) | 72% / 71% | 7.5% | 50% |
| SOL (Solana) | A- | 58% / 56% (stress limit) | 70% / 68% | 8.0% | 50% |
| HYPE as WHYPE (HyperEVM) | BBB | 50% / 48% | 62% / 60% | 10.0% | 50% |
| XAUT0 (HyperEVM, Solana) | BBB+ | 55% / 54% | 67% / 66% | 9.0% | 50% |

The gap between the two is the borrower's cushion: from cbBTC's 59% (Solana) the price can fall by
15.7% before liquidation starts, from cbBTC's 50% (Base) by 19.4%, from ETH's 61% by 15.3%, from
SOL's 58% by 17.1%, from HYPE's 50% by 19.4%, from XAUT0's 55% by 17.9%; each exceeds that asset's
1-in-100 day (10.4%, 10.4%, 14.7%, 17.0%, 15.7%, 6.3%, §2.7.7). The third pass's rows (cbBTC BBB,
SOL AA, HYPE A, XAUT0 BBB) are replaced by the fourth pass's grades. The liquidation simulations of
§9.1 and the back-test of §2.7.14 still check them before devnet.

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
- **Max LTV at origination:** the term-mode formula of §2.7.5, with the loan's own rate and term
  (for a floating-rate Niara-direct loan, the rate at origination plus 2 points, LD63).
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

### 5.1 The rate formula (LF9, LF28, LF34; LD11, LD28, LD58)

**Pools are floating-rate only (decided, LF28, LF34).** The benchmark: Aave removed its stable (fixed)
borrow rate in **v3.2**. BGD Labs' v3.2 post on the Aave governance forum (2024-09-13) lists "the
removal of all deprecated stable rate logic": v3.1 had added `swapToVariable()` so anyone could move
stable borrowings to variable, and with "currently no active stable rate position" the logic was
removed from the protocol. BGD reported on 2024-10-08 that "all actives instances of Aave v3 have
been upgraded to v3.2 via governance proposal" (proposal 178) [S37]. Niara's markets
have no stable-rate path at all; fixed and index-linked rates exist only in P2P direct (§5.2).

For a position in market *m* (a loan currency and a collateral *c*):

`r = B + S(grade of c) + curve_m(U_m)`

- `B` = the benchmark (below), the same for every market;
- `S` = the spread of the collateral's NCR grade (table below);
- `curve_m(U)` = the market's utilization charge: `slope1 × U / U*` for `U ≤ U*`, and
  `slope1 + slope2 × (U − U*) / (1 − U*)` above, with `U* = 90%`, `slope1 = 2%` and
  `slope2 = 40%` per year (proposal; per market, changed as in §2.7.6).

Supply rate `= r × U × (1 − reserve_factor)`. Rates are per year (APR); accrual is per second
(§1.4). The rate is **recomputed at every market update** (any deposit, withdrawal, borrow,
repayment, liquidation or accrual call), from the last posted `B` and the market's utilization at
that moment (LF34).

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
| SOFR (overnight) | Federal Reserve Bank of New York | each business day, about 8:00 a.m. ET [S18] | volume-weighted median of overnight Treasury repo; $3,336 billion on 2026-12-15 | 4.20% (2026-12-15; 4.13% on 2026-12-11) |
| 30-day SOFR Average | New York Fed | each business day, shortly after SOFR [S18] | SOFR averaged over 30 days, as the New York Fed computes it | **3.98720%** (effective 2026-12-16; 3.96913% on 2026-12-14) |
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
  `post_benchmark(value, source_id, effective_date)` into `BenchmarkRate`. The same keeper posts US
  CPI-U and IPCA once a month into `IndexRate`, under the same kind of rules (§5.2.1, LF34).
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

**The spread by rating (LD58, proposal; replaces LD29).** It pays for what the benchmark does not:
losses when a liquidation falls short, the collateral's illiquidity, and the market's insurance
reserve. To be calibrated by the simulations of §9.1 and the back-test of §2.7.14.

| NCR | AAA | AA+ | AA | AA- | A+ | A | A- | BBB+ | BBB | BBB- | BB+ | BB | BB- and lower |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Spread over `B` | 1.00% | 1.25% | 1.50% | 1.75% | 2.00% | 2.25% | 2.50% | 3.00% | 3.50% | 4.00% | 4.50% (P2P term mode) | 5.00% (P2P term mode) | not eligible |

**Why CPI is not added on top.** A nominal rate such as SOFR already contains the inflation the
market expects: nominal ≈ real rate + expected inflation. Adding CPI would charge inflation twice.
CPI is also monthly and looks backwards: November's figure comes out in December. (An index-linked
P2P loan is a different contract: its spread is a real rate on an indexed principal, so inflation
counts once, §5.2.2.)

**Where CPI is shown.** Next to every rate, the app shows the **real rate**, `r − CPI year on year`
(an approximation), and the keeper posts US CPI-U (BLS, all items, not seasonally adjusted [S20])
once a month; for pools and Niara-direct it is for display only (CPI-U-linked P2P loans use the same
posting, §5.2.1). It is also a **sanity bound**: if `B − CPI y/y` leaves the range
−4% to +6%, a review is opened (a wrong posting, or a new regime); nothing changes automatically.

**Worked example with today's benchmark (2026-12-16).**
- `B` = 3.98720% (30-day SOFR Average, effective 2026-12-16 [S18]), about 3.99%.
- USDC/cbBTC market on Solana, cbBTC at A- (§2.7.7): `S` = 2.50%, so `B + S` = 6.49%.

| Utilization | 0% | 50% | 75% | 90% | 95% | 100% |
|---|---|---|---|---|---|---|
| Borrow rate (per year) | 6.49% | 7.60% | 8.15% | 8.49% | 28.49% | 48.49% |

- At 75% utilization, with a 10% reserve factor, lenders earn `8.15% × 0.75 × 0.90` = **5.50%**.
- The USDT/SOL market (SOL at A-) has the same rates. A USDC/WETH market on Base (ETH at A): 6.24%
  at 0% and **7.90%** at 75%. cbBTC on Base, HYPE and XAUT0 have no pool markets (below A-).
- CPI-U was 336.040 in November 2026 and 324.122 in November 2025 [S20]: **+3.68%** in a year.
  Real benchmark ≈ 3.99% − 3.68% = **0.31%**; real borrow rate in the cbBTC market at 75% ≈ 8.15% −
  3.68% = **4.47%**. Inside the sanity bound.
- The same posting drives Niara-direct's floating rate (`B + S`, §1.7) and its regime (open at
  ≥ 2.00%, closed below 1.75%: open today).

### 5.2 P2P direct: fixed or index-linked rate per loan; Niara-direct: floating (LF28, LF29, LF34, LF38)

- **P2P direct, fixed:** the rate (bps per year) is fixed at origination, agreed by the two parties
  (inside the bounds of §1.8). It never changes for that loan. This is the only fixed rate on Niara
  (LF28).
- **P2P direct, index-linked (LF34):** the two parties choose one index and a spread `s` (bps per
  year, 0 to 60%), both fixed at origination, and both bear what the index does:
  - **30-day SOFR Average + s:** a floating nominal rate `B(t) + s`, accrued exactly as Niara-direct
    accrues (`cumB`, §1.7), from the same `BenchmarkRate` and its fallbacks (§5.1).
  - **US CPI-U + s** or **IPCA + s:** the principal is indexed to the index and `s` is a real rate
    on it, as the coupon of an inflation-linked bond (§5.2.1, §5.2.2).
- **Niara-direct:** floating, `B(t) + S(grade)` with the spread stored at origination, floored at
  the pool rate of the same market where one exists (LF38, §1.7). The accrual below applies with
  the rate in force each second.
- **Reference rate.** The app shows next to each offer the reference rate `B + S` for the
  collateral's grade, and how far the offer is from it. For an index-linked offer it compares the
  **expected nominal rate**: `B + s` for SOFR; `(1 + the index's last 12-month change) × (1 + s) −
  1` for CPI-U or IPCA. The P2P rate stays free inside the on-chain bounds; the program enforces the
  grade's eligibility (§2.7.4).
- **Accrual on-chain:** simple interest per second on the principal outstanding,
  `interest = principal × rate_bps × Δt / (10,000 × 31,536,000)`, computed in u128 (uint256 on EVM)
  and **rounded up** (the borrower pays the rounding, never the lender). Repayments pay interest
  first, then principal. Accrual stops at repayment or settlement (§5.5).
- Every such loan has a maturity, in both modes. In price mode, a loan still unpaid at maturity
  (after the grace period) becomes **liquidatable regardless of its health**, so the lender is paid
  in dollars, not in collateral; its interest accrues until that liquidation (§5.5).

#### 5.2.1 Index postings: US CPI-U and IPCA (LF34)

| | US CPI-U | IPCA |
|---|---|---|
| Official source | US Bureau of Labor Statistics: CPI for All Urban Consumers, US city average, all items, not seasonally adjusted, series `CUUR0000SA0` [S20] (the index US Treasury inflation-protected securities use [S54]) | IBGE: IPCA *número-índice*, base December 1993 = 100, SIDRA table 1737, variable 2266 [S52]; cross-checked against the Banco Central do Brasil's SGS series 433, IPCA monthly change [S53] |
| Published | monthly, for the month before: the January index "is reported in February" [S54] | monthly, for the month before: November 2026's index was on SIDRA when read on 2026-12-16 [S52] |
| Latest values (read 2026-12-16) | November 2026 **336.040**, October 337.511, September 336.940; November 2025 324.122: +3.68% in a year | November 2026 **7,734.33**, October 7,706.59, September 7,695.82; November 2025 7,378.94: +4.82% in a year; SGS: +0.36% in November 2026, the same as SIDRA's two indices give |
| Largest monthly move | since 1990: −1.92% (November 2008) and +1.37% (June 2022) [S47, FRED `CPIAUCNS`] | since the Real (July 1994): +3.02% (November 2002) and −0.68% (July 2022) [S52] |

**Posting rules** (the keeper of §5.1: the same key, rotated by the multisig):
- `post_index(index_id, month, value, source_id)` writes one month into `IndexRate`. The month must
  be the one after the last posted; the value must be positive; a value more than **3%** from the
  previous month's needs the multisig's co-signature, without timelock, as a large SOFR move does
  (§5.1). Over the series above, only IPCA's November 2002 would have needed it.
- **Public check.** The public monitor compares every posting with BLS's API [S20] and with SIDRA
  and SGS [S52, S53], and alerts on any difference. A correction needs the multisig's co-signature
  and applies to every computation after it; payments already made stand.
- **A month published late** (Treasury's rule for inflation-protected securities [S54]): "if the CPI
  for a particular month is not reported by the last day of the following month", Treasury uses
  "an index number based on the last available twelve-month change". The program does the same for
  both indices: once that deadline passes, anyone may call `post_index_fallback`, and the program
  computes `I(M) = I(M−N) × (I(M−N) / I(M−N−12))^(N/12)` from its stored values, `M−N` being the
  last published month. That number is final: as for Treasury, the official figure published later
  does not replace it ("We will not replace it with the actual CPI when it is reported, except for
  use in the above formulas" [S54]); it is stored for later fallbacks only.
- **It has happened.** BLS did not publish October 2025's CPI-U ("Data unavailable due to the 2025
  lapse in appropriations" [S20]). The rule gives 324.800 × (324.800 / 315.301)^(1/12) =
  **325.604**, which would have served every CPI-U-linked loan through December 2025 and January
  2026 (the months whose reference index uses October 2025, §5.2.2).
- **An index discontinued or replaced.** When BLS or IBGE names a successor, the multisig adopts it
  for new loans after a public notice; open loans continue on the fallback formula, month after
  month, until the successor is linked (Treasury replaces the CPI for its securities in the same
  cases [S54]). New loans on an index without a posting for two months pause (the LF7 path).

#### 5.2.2 Accrual of a CPI-U-linked or IPCA-linked loan (LF34)

- **Reference index of a day** (Treasury's convention [S54]): for day `t` of month `M`, which has
  `D` days, `Ref(d) = I(M−3) + (t − 1) / D × (I(M−2) − I(M−3))`, truncated to six decimals and
  rounded to five. The three-month lag means both months are always published before the month
  starts: Treasury's own example uses January's CPI, "reported in February", from April 1.
- **Index ratio:** `IR(t) = Ref(the day of t) / Ref(the day of origination)`, five decimals.
- **The loan's state, in real units** (units of the loan currency at the origination index): the
  principal `p` and the accrued real interest `i`.
- **Real interest:** `i += p × s × Δt / 31,536,000`, simple, per second, rounded up: the rule of
  §5.2 for a fixed rate, applied to the real principal.
- **What the borrower owes at time t:** `D(t) = (p + i) × IR(t)` in the loan currency, rounded up.
- **A repayment of X at time t** is worth `X / IR(t)` in real units; it pays `i` first, then `p`.
- **No floor.** The index works both ways, as decided (both parties bear it, LF34): if the index
  falls, the debt in currency falls with it. (Treasury pays a holder of its inflation-protected
  securities at least par at maturity [S54]; a P2P loan on Niara does not.)
- **The rest is a loan like any other:** health and liquidation in price mode use `D(t)`; term mode
  settles `D` at the end of grace (§4); interest stops at repayment or settlement and keeps
  accruing after an unpaid maturity (LF20, §5.5); term-mode sizing uses the index's last 12-month
  change (at least 0) + `s` + 2 points (§2.7.5).
- **The loan is still in dollars.** IPCA measures prices in Brazil, in reais. A USDT loan indexed
  to IPCA grows with Brazilian inflation, not with the dollar's, and both parties take that on; the
  app says it in plain words before the passkey (§8.5).

**Worked example: 10,000 USDT lent at IPCA + 7% on Solana, from 2026-09-15 to 2026-12-15 (91 days),
repaid once**, with IBGE's index numbers [S52] (amounts to the cent; the program keeps base units
and rounds the debt up):

| Day | Months the day uses | Ref |
|---|---|---|
| Origination, 15 September 2026 (`D` = 30, `t` = 15) | June 7,652.37 and July 7,657.73 | 7,652.37 + 14/30 × 5.36 = **7,654.87133** |
| Repayment, 15 December 2026 (`D` = 31, `t` = 15) | September 7,695.82 and October 7,706.59 | 7,695.82 + 14/31 × 10.77 = **7,700.68387** |

- `IR` = 7,700.68387 / 7,654.87133 = **1.00598**.
- Real interest: 10,000 × 7% × 91 / 365 = 174.52.
- Owed on 15 December: (10,000 + 174.52) × 1.00598 = **10,235.37** (10,059.80 of indexed
  principal and 175.57 of interest), 2.35% in 91 days, about 9.44% a year.
- What the app showed at the offer: IPCA's last 12 months (+4.816%) give an expected nominal rate of
  1.04816 × 1.07 − 1 = **12.15%**, against the reference `B + S` of 6.49% for cbBTC or SOL (A-) and
  the warning line at twice that, 12.98% (§1.8): no warning.

**The same loan with a partial repayment:** 4,000 repaid on 1 November 2026. `Ref` on 1 November is
August's index, 7,633.23 (IPCA fell 0.32% in August), so `IR` = **0.99717** and the 4,000 are worth
4,011.35 in real units. They pay the 90.14 of real interest accrued in 47 days, then 3,921.21 of
principal, which falls to 6,078.78. On 15 December the borrower owes (6,078.78 + 6,078.78 × 7% ×
44 / 365) × 1.00598 = **6,166.74**; 10,166.74 paid in all.

**For comparison, the same dates at CPI-U + 2%** [S20]: `Ref` 333.93613 (June 333.952, July
333.918) and 337.19787 (September 336.940, October 337.511), `IR` 1.00977, owed **10,148.06**. And at
**SOFR + 3%** the loan accrues as Niara-direct does: 10,000 for 90 days at 3.98720% + 3% costs
**172.29** if `B` stays where it is (§1.7).

### 5.3 Niara's fee (LD12)

- **P2P direct (decided, LF22, LF24):** **0.5% of the principal**, once, in the loan currency,
  **paid by the borrower**: deducted from what the borrower receives when the loan is disbursed
  (§1.8). It replaces the second pass's proposal of 10% of the interest. The on-chain fee rate is a constant with a compiled maximum (proposal: 1%), like the
  Exchange's `MAX_FEE_BPS`.
- **Niara-direct:** no fee; Niara earns the interest (§1.7).
- **Pool:** each market's **reserve factor** (proposal: 10% of interest), split between that
  market's insurance reserve (proposal: half) and Niara's treasury.
- **Currency (LF11, LF25, LF26, LF39):** fees stay in the loan's currency (USDT or USDT0 for USDT loans,
  USDC for USDC loans, USDG for USDG loans on Robinhood Chain), with no conversion on-chain. Where a user pays a fee directly, USDT comes first and the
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
chain in §2.8.1: Base USDC (USDT absent), EURC, cbBTC; HyperEVM USDT0 (LF26), USDC, WHYPE,
XAUT0; Tempo USDT0 (LF26); Robinhood Chain USDG (LF25), first there because the chain has no USDT.
The valuation below is the same on every chain, with that chain's prices (§3.1.6). EURC's thin
depth (§2.7.7) is why its conversion haircut is **1.0%** (decided, LF39), and one EURC fee payment
is at most a tenth of its measured `D2` (LD65, baseline).

**How a fee paid in another asset is valued (LD37, baseline).**
1. The fee is a USD amount `F` (for example the share of interest of §5.3), computed first.
2. USDT and USDC pay it at $1 per token, as debt is valued (§3.2 rule 6); a currency below 0.98 is
   refused and the other is offered.
3. Any other asset `a` pays `amount = ceil(F × (1 + h_a) / P_a)`, where `P_a` is the conservative
   price at payment, `min(price − conf, ema_price − ema_conf)`, under the same freshness and
   confidence rules as a loan (§3.2), and `h_a` is the conversion haircut (Niara's cost to turn it
   into USDT: SOL 0.5%, **EURC 1.0%** (LF39), cbBTC 1.0%, XAUT0 1.5%, HYPE 1.0%). XAUT0 is valued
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
- **Fixed-rate loans** (P2P direct): interest on the principal outstanding, per second, since the
  last repayment (§5.2).
- **Index-linked P2P loans:** SOFR-linked as Niara-direct below; CPI-U- and IPCA-linked by §5.2.2
  (real interest on the real principal, the debt in currency through the index ratio).
- **Floating-rate Niara-direct loans:** the same simple interest on the principal outstanding,
  with the benchmark part taken from `BenchmarkRate`'s running sum and the spread per second (§1.7);
  nothing else differs. `Δt` ends at the transaction's own timestamp. Nothing
  stores "interest to maturity": there is no minimum interest, no prepayment penalty, no interest
  for the unused term.
- **Pool positions:** debt = scaled debt × the market's borrow index (§1.4). Repaying burns scaled
  debt, so a repaid position accrues nothing more. The index compounds at each market update.
- **After maturity and grace:** the same formula at the loan's rate, with no late margin (LD51,
  accepted by LF41). Term mode accrues until `settle_default` (whose `D` includes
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
days) would have added 2.74 (not adopted, LD51).

**4. Overdue, term mode, settled.** The same loan in term mode against 0.60 cbBTC on Base (BBB,
penalty `LB` = 10%). At origination, with cbBTC at 46,577, the LTV was 35.8%, under the term-mode limit of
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

**6. Pool, variable rate, repaid early.** 10,000 USDT borrowed from the USDT/SOL market (SOL at A-,
benchmark of 2026-12-16) and repaid on day 90.
- If the rate stays at 8.15% (75% utilization, §5.1): **203.09** of interest, compounding hourly
  through the index (201.05 as simple interest); 271.70 if the position stayed open 120 days.
- If utilization rises to 90% on day 45 and the rate to 8.49%: **207.28**.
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
- **I4 Terms are fixed.** Rate terms (a fixed rate, or an index and a spread), maturity, mode,
  collateral ratio and the risk parameters stored at origination (LTV, liquidation threshold,
  liquidation bonus) never change for an open P2P loan; an index-linked loan's debt moves only
  through the posted index (§5.2). A Niara-direct loan keeps the same terms except its rate, whose
  benchmark part floats by design (LF29) and which is floored at the pool's where a pool exists
  (LF38), while its spread stays as stored (§1.7). A market position keeps the liquidation threshold and bonus stored at its last debt increase: a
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
| **Niara-token TWAP** pushed by thin trades | accumulators from on-chain Exchange settlements only; the lower of the 24 h and 7 d TWAPs; validity tests (settlements, volume, gaps); debt ceiling ≤ a third of the cost to move the price 10% (§3.1.5); no rating cap (LF18, LF33): the TWAP scores 20 on price quality |
| **Benchmark keeper** posts a wrong rate | bounds 0–15% and ±25 bp per posting, larger moves need a multisig co-signature; a public monitor compares with the New York Fed API (§5.1) |
| Thin-market manipulation | rating-based eligibility and caps per collateral (§2.7.4, §2.7.5) |
| Feed change by an insider | `RiskConfig` feed ids change only through the timelock (§7.6) |
| **EVM testnet mirror relayer** posts a wrong value | each value names the mainnet feed and `roundId`; anyone can compare it with `getRoundData` on mainnet; `roundId` only increases; key revoked on mismatch; compiled out of mainnet (§3.1.6) |
| L2 sequencer outage (Base; Robinhood Chain) | uptime feed check with a 3,600 s grace: no new risk and no liquidation above health 0.95 meanwhile (§3.2 rule 9); Robinhood's feed not confirmed (NL25) |
| HYPE priced by its own market | Pyth and Chainlink plus HyperCore's oracle as cross-checks, all leaning on Hyperliquid's market for HYPE, so the rating scores its oracle 80, not 100 (§2.7.7) |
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
| 2. Where from | **From the pool** — available now, the rate changes over time. **From a person** — choose an offer; the rate is fixed, or follows an index you both agreed on. | **Do fundo** — disponível agora, a taxa muda com o tempo. **De uma pessoa** — escolha uma oferta; a taxa é fixa, ou segue um índice que vocês combinaram. |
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
| Choose the type (§1.0) | **From the pool** — available now, the rate changes over time. **From Niara** — Niara lends from its own funds; the rate follows the US base rate every day. **From someone you know** — a person you trust invites you; you agree the rate together: fixed, or an index (the US base rate, US inflation or Brazil's IPCA) plus a rate on top. | **Do fundo** — disponível agora, a taxa muda com o tempo. **Da Niara** — a Niara empresta do próprio caixa; a taxa acompanha a taxa básica americana todo dia. **De alguém que você conhece** — uma pessoa de confiança convida você; vocês combinam a taxa: fixa, ou um índice (a taxa básica americana, a inflação americana ou o IPCA) mais uma taxa por cima. |
| Niara lending now (§1.7, open) | **Niara is lending now.** The US base rate (30-day SOFR Average, New York Fed) is **[B]%** on **[date]**, above 2.00%. Your rate: **[r]%** for this collateral ([B]% + [S]%, or this collateral's pool rate when that is higher), and it moves with the base rate every day. | **A Niara está emprestando agora.** A taxa básica americana (média de 30 dias da SOFR, Fed de Nova York) está em **[B]%** em **[data]**, acima de 2,00%. Sua taxa: **[r]%** para esta garantia ([B]% + [S]%, ou a taxa do fundo desta garantia quando for maior), e ela acompanha a taxa básica todo dia. |
| Niara not lending (§1.7, closed) | **Niara is not making new loans now.** The US base rate is **[B]%** on **[date]**, below 1.75%. Niara starts lending again when it reaches 2.00%. Loans already open are not affected. | **A Niara não está fazendo novos empréstimos agora.** A taxa básica americana está em **[B]%** em **[data]**, abaixo de 1,75%. A Niara volta a emprestar quando ela chegar a 2,00%. Empréstimos já abertos não mudam. |
| Lender creates an invite (§1.8) | **Lend to someone you know.** You lock **[amount]** now. Only the person with this invite can accept it, until **[date]**. Anyone who gets the link can accept it, so send it only to them. You can cancel at any time before they accept. | **Emprestar para alguém que você conhece.** Você trava **[valor]** agora. Só quem tiver este convite pode aceitar, até **[data]**. Qualquer pessoa que receber o link pode aceitar, então envie só para ela. Você pode cancelar a qualquer momento antes do aceite. |
| Borrower opens an invite | **[Name or address] offers to lend you [amount] at [rate]% a year until [date].** The usual rate for this collateral is about [ref]%. You lock **[collateral]**. The same rules as any Niara loan apply: [price-protected or fixed-date risk text of §8.1]. | **[Nome ou endereço] oferece emprestar [valor] a [taxa]% ao ano até [data].** A taxa usual para esta garantia é cerca de [ref]%. Você trava **[garantia]**. Valem as mesmas regras de qualquer empréstimo na Niara: [texto de risco de §8.1]. |
| Index-linked invite (§5.2) | **[Name or address] offers to lend you [amount] at [index] + [s]% a year until [date].** What you owe follows [index]: it grows when [index] rises and falls when it falls, plus [s]% a year. [For IPCA: IPCA measures prices in Brazil, in reais; your loan is in [currency], so it moves with Brazil's inflation, not the dollar's.] With the last 12 months ([i]%), that is about **[n]%** a year; the real figure depends on what [index] does. If you repaid today, you would pay **[D]**. | **[Nome ou endereço] oferece emprestar [valor] a [índice] + [s]% ao ano até [data].** O que você deve segue o [índice]: cresce quando ele sobe e cai quando ele cai, mais [s]% ao ano. [Para o IPCA: o IPCA mede preços no Brasil, em reais; o seu empréstimo é em [moeda], então ele acompanha a inflação do Brasil, não a do dólar.] Com os últimos 12 meses ([i]%), isso dá cerca de **[n]%** ao ano; o número real depende do que o [índice] fizer. Se pagasse hoje, você pagaria **[D]**. |
| Index published late (§5.2.1) | [Agency] has not published [month]'s [index]. As the loan's rules say, the contract uses an estimate from the last 12 months, **[value]**, and keeps it when the official figure comes out. | O [órgão] não publicou o [índice] de [mês]. Como dizem as regras do empréstimo, o contrato usa uma estimativa pelos últimos 12 meses, **[valor]**, e a mantém quando o número oficial sair. |
| Rate outside the band (§1.8) | This rate is **[below the US base rate / more than twice the usual rate]**. Check that it is what you agreed. | Esta taxa está **[abaixo da taxa básica americana / mais que o dobro da usual]**. Confira se é o que vocês combinaram. |
| The 0.5% fee (§5.3; borrower pays, LF24) | Borrower: Niara's fee is **[fee]** (0.5% of [amount]), taken once from the loan: you receive **[amount − fee]** now and repay **[amount]** plus interest. Cost including the fee: about **[effective]%** a year. Not refunded if you repay early. Lender: you lend **[amount]**; the borrower pays Niara's fee. | Quem pega emprestado: a taxa da Niara é **[taxa]** (0,5% de [valor]), descontada uma vez do empréstimo: você recebe **[valor − taxa]** agora e devolve **[valor]** mais juros. Custo com a taxa: cerca de **[efetivo]%** ao ano. Não é devolvida se você pagar antes. Quem empresta: você empresta **[valor]**; a taxa da Niara é paga por quem pega emprestado. |
| Interest (§5.5) | You pay interest only for the days you use. If you repay on **[date]**, you pay **[interest]**. After **[maturity]**, interest keeps running until you repay or the loan is settled. | Você paga juros só pelos dias que usar. Se pagar em **[data]**, paga **[juros]**. Depois de **[vencimento]**, os juros continuam até você pagar ou o empréstimo ser liquidado. |
| Minor's account (§6) | Accounts of minors cannot borrow. Lending needs your guardian's approval: **[Ask [guardian] to approve]**. | Contas de menores não podem pegar emprestado. Emprestar precisa da aprovação do seu responsável: **[Pedir aprovação a [responsável]]**. |
| Nia-Orb proposal (§6) | Nia-Orb suggests: **[type], [amount] at [rate]%, collateral [asset]**. Nothing happens until you approve with your passkey. | A Nia-Orb sugere: **[tipo], [valor] a [taxa]%, garantia [ativo]**. Nada acontece até você aprovar com a sua passkey. |
| Chain (§1.6) | This loan lives on **[chain]**. Your collateral and the dollars stay on [chain]. | Este empréstimo fica na **[rede]**. Sua garantia e os dólares ficam na [rede]. |
| Test tokens (§2.8.6) | **TEST [asset]**: a test token with no value, priced at the real [asset]'s mainnet price. | **TEST [ativo]**: token de teste, sem valor, com o preço do [ativo] real na mainnet. |
| Issuer powers on Tempo (§2.8.5) | [Issuer] can pause [token] or burn it from any account, including this loan. | A [emissora] pode pausar o [token] ou queimá-lo de qualquer conta, inclusive deste empréstimo. |
| Issuer, on every token (LF31) | **[Token]** is issued by **[issuer, legal name]** ([country]). [Who can freeze, mint or upgrade it, in one line.] | **[Token]** é emitido por **[emissora, razão social]** ([país]). [Quem pode congelar, emitir ou atualizar, em uma linha.] |
| Rating with its chain (§2.7) | Niara rating **[grade]** for [token] on [chain]. The same asset can have another rating on another chain, because of who controls the token there. | Nota Niara **[nota]** para [token] na [rede]. O mesmo ativo pode ter outra nota em outra rede, por causa de quem controla o token lá. |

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
| Benchmark keeper | bounds (0–15%, ±25 bp), dates only forward, co-signature path for larger moves, stale-source pause after 10 business days, accrual at the last value; monthly index postings (§5.2.1): only the next month, a positive value, ±3% or the co-signature, the permissionless fallback only after the deadline and final once posted (October 2025's CPI-U gives 325.604), a correction never touching payments already made |
| NCR and parameters | `RiskConfig` values match the notched table of §2.7.5; the final grade is the lower of the asset grade and the token-layer grade; the missing-data rule: an input with no confirmed value and no documented proxy scores its factor's worst band (§2.7.2); the reference script in each rating report recomputes every factor score and grade from the published data and bands; a downgrade cuts new risk at once and leaves open positions' LT and LB unchanged (I4); an upgrade waits for the timelock; each venue refuses grades below its minimum (§2.7.4) |
| Term settlement | `settle_default` before grace ends fails; the split `min(collateral, D × (1 + LB) / P)` and the borrower's rest against a reference model (property tests, rounding up for the lender within the collateral); shortfall gives all to the lender; no valid price starts the auction; auction price path and fill; maturity liquidation in a market |
| Fee valuation | conservative price, haircut, rounding up; `max_amount_in` refusal; USDT/USDC only without a fresh price; a stablecoin below 0.98 refused |
| Adversarial | wash-trade price push on a Niara token (to show why it is excluded), dust griefing, frozen counterparty accounts (I6), liquidation front-running |
| Legal hold | a hold never moves funds; release cannot run before the timelock; third-party rights continue |
| Engine | loan book: rate-time priority, maker's rate, self-match, minimum notional, partial fills, restart and restore (as the engine's existing tests) |
| App | unit tests for the copy (EN/PT keys equal), e2e in Chromium, Firefox and WebKit for both flows, the risk texts and the passkey's readable terms |
| Economics | liquidation simulations over historical BTC, ETH, SOL, HYPE and gold price paths and measured DEX depth per chain, to check the grade parameters (§2.7.5, §3.3) and the spreads (§5.1); the back-test of §2.7.14 |
| EVM contracts (Foundry) | the same unit, integration and invariant suites as Solana (I1 to I7), run against forks of Base, HyperEVM, Robinhood Chain and Tempo with each deployment's flags; reentrancy and token-behaviour tests (fee-on-transfer, rebasing, blocklisted and paused tokens, TIP-20 `burnAt` on the escrow); a 3M-gas ceiling for every HyperEVM liquidation path |
| Cross-implementation | one table of scenarios (amounts, rates, times, prices) run on the Solana program and on the EVM contracts, which must give the same debts, splits and fees to the base unit |
| Interest accrual (§5.5) | the six worked examples as tests; the index-linked examples of §5.2.2 (10,235.37; 6,166.74 after the partial repayment; 10,148.06 at CPI-U + 2%), the reference index's truncation and rounding against Treasury's own example (154.63333 for 15 April 1996 [S54]), no floor when the index falls; no interest after repayment or settlement; accrual continues after maturity until either; partial repayment pays interest first |
| Loan types | P2P direct: only the invitee address or the invite-key signature can accept, a copied acceptance from another address fails, cancel always works, the 0.5% fee is deducted once from what the borrower receives and the borrower owes the full principal; Niara-direct: every limit of §1.7 refuses alone, collateral below BBB is refused, interest follows `cumB` and the stored spread across benchmark postings, the regime opens at ≥ 2.00% and closes below 1.75% and holds between them, a closed regime refuses origination and increases but never repayment, top-up, liquidation or settlement of open loans, the offer key cannot move funds out of the treasury vault, and the floor at the pool's rate where a pool market exists (LF38), with `cumR` and the larger-of-two-integrals accrual (§1.7); index-linked P2P: the spread bound, the index fixed at origination, SOFR-linked accrual equal to Niara-direct's without the floor |
| Minors and agents | a minor's borrow always fails; a minor's lend without the guardian's approval fails, with it succeeds; an agent key cannot originate, offer or deposit |
| Testnet-only code | the mainnet builds refuse `MirroredPrice`, `NiaraPriceMirror` and every Niara TEST token; the EVM mirror refuses a non-increasing `roundId`; the checker finds a planted mismatch |
| Chain guards | Base sequencer down and grace: no new risk, no liquidation above health 0.95, repay always open |

### 9.2 Before devnet

- Done at the close: every decision of §10 is closed (LF41, LF42); LD31's mainnet oracle tier waits
  for the audit phase (LF14). The build order, and what each step needs before devnet: §1.9.
- Order of testnets (baseline, §1.9): Solana devnet, then Base Sepolia, then HyperEVM testnet, then Tempo
  Moderato, then Robinhood Chain testnet (USDG loans with Niara TEST USDG, LF25).
- A program specification (accounts, seeds, instructions, errors, events) written in the style of
  `program-v2-spec.md` §15.6 and reviewed.
- Unit, integration and invariant tests green on a local validator with a mock oracle.
- Devnet has no sponsored Pyth feeds (§3.1.1, NL12 resolved), so the **price mirror** (§3.1.2) runs
  on devnet with its public checker, every price labelled "Mainnet price (Pyth), copied to the test
  network" (§8.3); the keeper posts the real SOFR average daily (§5.1) and CPI-U and IPCA monthly
  (§5.2.1).
- First NCR reports published for cbBTC (Solana and Base), ETH (Base), SOL, HYPE and XAUT0, and for
  every loan currency and fee asset (§2.7.7), with the missing-data rule applied (§2.7.2) and the role holders of every listed token read
  on-chain (§2.8) and `D2` measured daily for 30 days on each chain (NL33); `D2` of USDG on
  Robinhood Chain and of USDT0 on Tempo measured before their markets open (NL34, NL39).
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
5. Every Loans check of `docs/pre-mainnet-checklist.md` closed (Appendix A: among them cbBTC facts
   from Coinbase's own pages, NL1, and the 30-day `D2` medians, NL33), every input scored at a
   worst band or on a proxy (§2.7.2) confirmed and re-scored, and the back-test of §2.7.14 passed
   for every grade in use.
6. The crypto-policy items of §7.7 done.

---

## 10. Decisions (LD1 to LD67)

**Nothing is open.** "**Decided**" means fixed by a founder decision (§0.1). "**Accepted**" means a
proposal of this design that the founder accepted by name (LF41). "**Baseline**" means an earlier
proposal that the closing brief did not name: adopted at the close as the build baseline
(LF42) and is built as written unless the founder changes it (a parameter through the parameter
timelock, a rule through a program upgrade, §7.6). Where the body of this document still says
"proposal" next to a value, read the status of its LD here. Rows changed by the second pass
(2026-12-14) are marked **(2nd pass)**, by the third pass (2026-12-16) **(3rd pass)**, by the fourth
pass (2026-12-16) **(4th pass)**, by the closing pass (2026-12-16) **(close)**.

**Closed by the fourth brief:** LD20 (same chain, always: LF23), LD40 (USDT0: LF26), LD41 (USDG on
Robinhood Chain: LF25), LD42 (cross-chain loans: not planned, LF23), LD43 (the borrower pays:
LF24), LD49 (no caps for any collateral, the token layer the only ceiling: LF33), and the rate type
of every loan (LF28, LF29).

**Closed by the closing brief (L0e):** decided: LD53 (the token layer inside the score and as
the ceiling, LF36), LD59 (BBB- outside Niara-direct, LF37), LD61 (the 1.75% line, LF35), LD62 (the
pool floor, LF38), LD65 (EURC at a 1.0% haircut, LF39), LD66 (missing data at the worst band, LF40),
and the rate types of every loan (LF34); accepted by name (LF41): LD39, LD45 to LD48, LD50, LD51,
LD54 to LD60, LD63, LD64, LD67.

**Baseline at the close (LF42), not named by the closing brief:** LD1, LD2, LD4 (details), LD8, LD9,
LD10 (details), LD11 (values), LD12 (the rest), LD14 (the rest), LD15, LD16, LD17, LD18 and LD19
(details), LD21, LD22, LD23, LD27, LD28 (values; its shape is decided by LF34), LD30, LD31
(provider), LD32, LD33, LD34 (mechanics), LD35, LD37, LD44, LD52, the bands of LD53 and the
proposals of LD65 beyond the haircut. **Open: none.**

| # | Decision | Status | Content |
|---|---|---|---|
| LD1 | Where the lending code lives | baseline | Separate program `niara_lending` (§1.1) |
| LD2 | How a Niara Wallet signs for lending; what counts against allowances | baseline | Wallet action `InvokeAllowlisted` with a compiled allowlist; collateral moves do not count, principal sent does (§1.2) |
| LD3 | P2P matching **(3rd pass)** | superseded for launch by LF22 | P2P is between people who know each other (§1.8); the board and auto-match of §1.3 become a possible later venue (LD39) |
| LD4 | Pool scope **(4th pass)** | decided in shape by LF9; floating only (**decided**, LF28, LF34); details baseline | Isolated markets, one per (loan currency, collateral), Morpho-style; price and term mode (LD35); non-transferable shares at launch; a market opens only for collateral graded A- or better (§1.4, §2.7.4) |
| LD5 | BTC token **(4th pass)** | **decided** (LF13, LF30) | cbBTC; its grade comes from the methodology: A- on Solana (pool collateral), BBB on Base (§2.7.7); tBTC, zBTC, WBTC, LBTC and xBTC not rated, not eligible (§2.2, §2.5) |
| LD6 | Niara tokens **(4th pass)** | **decided** (LF18, LF33) | Methodology (1) or (2) alone decides the grade, the token layer the only ceiling; the TWAP price rules (LD33) and the TWAP debt ceiling stay as rules of the price (§2.4, §2.7.2) |
| LD7 | Oracles **(3rd pass)** | **decided** (LF8, LF14) | Testnet: the free on-chain path, through the mirror (LD30) on every chain; mainnet: the paid low-latency API (LD31) on every chain; price rules of §3.2 (§3.1, §3.1.6) |
| LD8 | Risk parameters **(4th pass)** | baseline | From the grade (LD58), with the stress limits of §2.7.5; checked by the simulations of §9.1 and the back-test of §2.7.14 (§3.3) |
| LD9 | Liquidators | baseline | Permissionless, plus a Niara backstop without privileges (§3.5) |
| LD10 | Term mode details **(3rd pass)** | settlement **decided** (LF10); early repayment and accrual **decided** (LF20); no late margin (accepted, LD51); details baseline | Buckets 7/30/90/180 days (max 365; other terms use the next bucket up), 3-day grace, interest only until repayment or settlement (§5.5), proportional release on partial repayment, full liquidation of an overdue price-mode loan; max LTV from the term formula of §2.7.5 with the largest-fall rule (§4); late margin: LD51 |
| LD11 | Utilization curve **(2nd pass)** | shape **decided** (LF9, LF34); values baseline | Aave-style two slopes on top of benchmark + spread: kink 90%, slope1 2%, slope2 40% per year; reserve factor 10% (§5.1) |
| LD12 | Niara fee **(4th pass)** | P2P direct fee, payer and currency **decided** (LF22, LF24, LF11); rest baseline | P2P direct: 0.5% of the principal, once, paid by the borrower, deducted at disbursement (compiled maximum 1%); Niara-direct: none (Niara earns the interest); pool: reserve factor 10% per market, half to that market's insurance; no liquidation fee; fees in the loan currency; direct fees USDT first (USDG on Robinhood Chain) (§5.3, §5.4) |
| LD13 | Emergency pause without timelock **(3rd pass)** | **decided** (LF7, LF15) | New risk only, per chain, program, market or collateral; never stops repay, top-up, withdrawal, liquidation, settlement or claims; **unpause without timelock** (§7.6) |
| LD14 | Lending multisig and timelocks **(3rd pass)** | mainnet lengths **decided** (LF15); rest baseline | Mainnet: 1 day for parameters, 7 days for upgrades, on every chain; 3-of-5 hardware keys, separate from the wallet admin, the same signers on each chain's Safe (proposal); a pause-only multisig optional; testnet 1 h for parameters and 24 h for upgrades (proposal) (§7.6) |
| LD15 | Legal-hold effects | baseline | Held party's rights stop; third parties' continue; surplus stays held (§7.6) |
| LD16 | Stablecoin depeg policy | baseline | Debt valued at ≥ 1 dollar per token; new loans in a currency below 0.98 pause (§3.2) |
| LD17 | Register | baseline | Terms hash on-chain; Register indexer issues credentials from events; party self-registration optional (§7.8) |
| LD18 | Minors **(3rd pass)** | **decided** (LF17); details baseline | A minor's account never borrows; it lends (P2P direct offer or pool deposit) only with the guardian's approval in the same transaction; withdrawing or cancelling its own needs none; it never liquidates or buys at an auction (§6) |
| LD19 | Agents **(3rd pass)** | **decided** (LF16); details baseline | Agents never originate, offer or deposit; the Nia-Orb explains and proposes, the passkey approves; the owner may allow an agent repay and add collateral only (proposal) (§6) |
| LD20 | Chains and same-chain loans **(4th pass)** | **decided** (LF21, LF23) | One Solana program and one EVM contract set on Base, Robinhood Chain, HyperEVM and Tempo; collateral and loan always on the same chain, in v1 and on mainnet; users move assets between chains themselves (§1.6.4); launch status per chain in §1.6.2 |
| LD21 | D3 vs the Exchange's no-freeze-authority rule for Niara tokens (N37 of `kyc-kyb-design.md`) | baseline | For lending, irrelevant: the legal hold works without a mint freeze authority (§2.1, §7.6). The Exchange-wide question stays N37 |
| LD22 | Partial fills | baseline (for the later open venue, LD39) | One loan per lender, collateral in proportion (§1.3) |
| LD23 | Warning channel before liquidation | baseline | In-app banners plus optional Web Push; health levels 1.25 and 1.10 (§8.4) |
| LD24 | Fallback for term-mode default | **closed** | Superseded by LF10: the valuation with the excess returned is now the rule itself (§4, LD34) |
| LD25 | NCR: scale, scorecard **(4th pass)** | **superseded** by LF33 and LD53 | The third pass's 0–5 scorecard (P, A, L, V, O, K, U; I, M, R, N) is replaced by the three methodologies of §2.7.2 |
| LD26 | Rating → eligibility and parameters **(4th pass)** | **superseded** by LD58 and LD59 | Notched parameters (§2.7.5) and venue minimums (§2.7.4) |
| LD27 | Rating review and downgrades **(4th pass)** | baseline | Daily monitoring of every factor's metric and every power over the token; quarterly reviews for AAA to A-, monthly for BBB+ to BB and Niara tokens; 24-hour event reviews (including a sovereign rating change); a downgrade cuts new risk at once, open positions keep their LT and LB, Niara-direct loans their spread; upgrades through the timelock (§2.7.6) |
| LD28 | Benchmark and keeper **(close)** | shape **decided** (LF34: the same keeper mechanism posts the indices); values baseline | The New York Fed's 30-day SOFR Average, posted daily by a keeper key with on-chain bounds and a public check; fallbacks EFFR, 13-week bill, last value (pause after 10 business days) (§5.1). The same keeper posts US CPI-U and IPCA monthly into `IndexRate`: next month only, ±3% or a co-signature, a public check against BLS, SIDRA and SGS, Treasury's twelve-month fallback for a late month (§5.2.1) |
| LD29 | Spread by rating **(4th pass)** | **superseded** by LD58 | Spreads per notch, AAA 1.00% to BB 5.00% (§2.7.5, §5.1) |
| LD30 | Testnet price mirror **(new)** | baseline (LF8 fixes the free path) | `niara_price_mirror` copies real mainnet Pyth (and Chainlink BTC/USD for cbBTC) prices to devnet, labelled, checkable, compiled out of mainnet (§3.1.2) |
| LD31 | Mainnet oracle provider and tier **(3rd pass)** | provider baseline; tier settled at the audit phase (**decided**, LF14; NL16) | Pyth Pro on all five chains (one contract address on the four EVM chains), Chainlink Data Feeds as cross-check; Starter ($500/month) or Pro (from $2,500/month) depending on the licence for on-chain use (§3.1.4, §3.1.6) |
| LD32 | Testnet buffers **(new)** | baseline | Staleness limit 120 s; LT and max LTV lowered by `0.5% + 3σ99√(120 s/yr)`: cbBTC 1 point, SOL 2 points (§3.1.3) |
| LD33 | Niara-token price **(new)** | baseline | On-chain TWAP from Exchange settlements (an Exchange program change), the lower of 24 h and 7 d, validity tests, debt ceiling ≤ C10/3, min(NAV, TWAP) for fixed income (§3.1.5) |
| LD34 | Term-mode settlement **(new)** | rule **decided** (LF10); mechanics baseline | Permissionless `settle_default` after grace at the conservative price; penalty = the grade's LB fixed at origination; excess to the borrower; shortfall non-recourse; descending-price auction without a valid price; maturity liquidation in markets (§4) |
| LD35 | Term mode in markets **(new)** | baseline | Allowed per loan, term-mode debt capped at 30% of the market's deposits (§1.4) |
| LD36 | Fee assets per chain **(4th pass)** | **decided** (LF11, LF19, LF25, LF26, LF39) | Official only, per chain (§2.8.1): Solana USDT (first), USDC, EURC, SOL, cbBTC, XAUT0; Base USDC, EURC, cbBTC; HyperEVM USDT0, USDC, WHYPE, XAUT0; Tempo USDT0; Robinhood Chain USDG; authorities disclosed (§5.4); EURC's depth: LD65 |
| LD37 | Fee valuation **(new)** | baseline (EURC haircut **decided**, LF39) | `ceil(F × (1 + h) / P)` at the conservative fresh price, haircuts per asset, payer's `max_amount_in` (quote + 0.5%), USDT/USDC only without a fresh price (§5.4) |
| LD38 | Who may use the program **(new)** | **decided** (LF6) | Every role permissionless; attestation gate kept in the code, off at launch, settable only through the timelock (§6) |
| LD39 | Open P2P venue between strangers **(3rd pass)** | **accepted** (LF41) | Not at launch (LF22); the offer board and engine auto-match of §1.3 stay designed and can be added later on the same accounts |
| LD40 | USDT0 as "USDT" on HyperEVM and Tempo **(4th pass)** | **decided** (LF26) | USDT0 counts as USDT. Operator: Everdawn Labs Limited (TENET, BVI). Freeze: the owner's `isBlocked` list, the owner being a 3-of-5 Safe on HyperEVM; on Tempo the 3-of-5 Safe administers blacklist policy 3 and holds the admin role; no burn or pause role is held (§2.7.7, §2.8.3, §2.8.5). Graded A- |
| LD41 | Robinhood Chain loan currency **(4th pass)** | **decided** (LF25) | USDG (Paxos) is the loan currency there and is accepted for fees; graded A- at the close (§2.7.7: its reserve breakdown and redemption terms score their worst bands, LF40) |
| LD42 | Cross-chain loans **(4th pass)** | **closed: not planned** (LF23) | Collateral stays on the debt's chain on mainnet too; users move assets between chains themselves. §1.6.5 is kept as the record of why |
| LD43 | Who pays the 0.5% P2P direct fee **(4th pass)** | **decided** (LF24) | The borrower, deducted from what they receive when the loan is disbursed; the lender escrows only the principal (§1.8) |
| LD44 | Niara-direct custody **(3rd pass)** | baseline | Treasury vault owned by the program/contracts; the treasury multisig (3 of 5, separate from the lending admin) funds and defunds; an offer key posts and cancels within limits and cannot move funds out (§1.7) |
| LD45 | Niara-direct exposure limits **(close)** | eligible grades **decided** (LF29, LF37: BBB to AAA, BBB- excluded); limits **accepted** (LF41) | ≤ `A` in total; 2% per borrower; 25% of `A` per collateral graded AAA to A-, 10% per collateral graded BBB+ or BBB, and ≤ 50% of its debt ceiling; none for BBB- or lower; term mode ≤ 50%; ≤ 5% of `A` per Niara product (a limit on Niara's own book, not a grade cap) (§1.7) |
| LD46 | Niara-direct rate and conflict rules **(close)** | rate **decided** (LF29, LF38); conflict rules **accepted** (LF41) | `max(B(t) + S, r_pool(t))` where a pool market exists, `B(t) + S` elsewhere, floating; same rules; no steering; rating information barrier and second reviewer; no priority in liquidations or losses; public book; no undercutting by the pool floor (§1.7) |
| LD47 | P2P direct rate bounds **(close)** | **accepted** (LF41); index-linked rates **decided** (LF34) | On-chain 0% to 60% a year for a fixed rate, or for the spread over the 30-day SOFR Average, US CPI-U or IPCA; app warnings below `B` or above twice `B + S`, on the expected nominal rate for an index-linked loan; 0% allowed (§1.8, §5.2) |
| LD48 | P2P direct invites **(3rd pass)** | **accepted** (LF41) | Bound to an address or to a one-time invite key; expiry ≤ 7 days; no on-chain negotiation; one offer, one loan; the fee not refunded on early repayment (§1.8) |
| LD49 | Scope of "no caps" **(4th pass)** | **closed** (LF33) | No hard caps for any collateral; the only ceiling is the token-layer grade (§2.7.2) |
| LD50 | Oracles per chain **(3rd pass)** | **accepted** (LF41) | Pyth Pro primary everywhere; Chainlink cross-checks per chain; HyperCore's oracle for HYPE; Base sequencer guard; EVM testnet mirror from the same chain's mainnet; Chainlink SVR for liquidations considered later (§3.1.6) |
| LD51 | Late margin after maturity **(3rd pass)** | **accepted** (LF41) | None: interest continues at the loan's rate until repayment or settlement (LF20); the penalty at settlement prices the default; the alternative is the second pass's +2% a year for the late days (§4, §5.5) |
| LD52 | Tempo TIP-20 tokens **(4th pass)** | baseline | List a TIP-20 token only with every role holder (pause, `burnBlocked`, `burnAt`) read and published; watch role events daily; vault balances checked against records before every action (§2.8.5). Done for USDT0 (two grants only, no burn or pause holder); cbBTC on Tempo still unread (NL24) |
| LD53 | NCR v2 methodologies **(close)** | structure, weights, notches, final = min(asset, token layer), no other caps **decided** (LF33); the token layer inside the score and as the ceiling **decided** (LF36); bands baseline | Three methodologies with the weights of §2.7.2 and the bands of §2.7.9, §2.7.10 and §2.7.12; the token layer counted inside the asset score at its weight and alone as the ceiling (LF36) |
| LD54 | Token layer **(4th pass)** | **accepted** (LF41) | `min(T1, T2, T3)`: powers over the token, path to the chain, chain and transfer rules, with the bands of §2.7.3 |
| LD55 | Country risk **(4th pass)** | formula **decided** (LF33); mapping **accepted** (LF41) | Country score from revenue shares and the average of S&P, Moody's and Fitch foreign-currency ratings; factor 70/30; limit at the dominant country's score + 10; each rating mapped to the middle of Niara's band for the notch (§2.7.11); Brazil 49.33 and US 88 to confirm from the agencies (NL30) |
| LD56 | FX adjustment **(4th pass)** | **accepted** (LF41) | −3 to −30 points by the pair's 10-day ES99 (EUR −10, BRL −15 today); in methodologies (1) and (3a); not for gold tokens (§2.7.9) |
| LD57 | Notches below 50 **(4th pass)** | **accepted** (LF41) | BB 46, BB- 42, B+ 38, B 34, B- 30, CCC below 30, D an event (§2.7.1) |
| LD58 | Grade → parameters **(4th pass)** | **accepted** (LF41) | Max LTV, LT, LB, supply cap (× `D2`), debt ceiling and spread per notch, the third pass's AAA, AA, A, BBB and BB rows kept and the notches between them added (§2.7.5); stress limits unchanged |
| LD59 | Venue minimums **(close)** | Niara-direct BBB to AAA **decided** (LF29), BBB- excluded **decided** (LF37); rest **accepted** (LF41) | Pool A-; P2P direct price mode BBB-, term mode BB; Niara-direct BBB to AAA, BBB- excluded (§2.7.4) |
| LD60 | Currency acceptance **(4th pass)** | rule **decided** (LF27); thresholds **accepted** (LF41) | A new loan currency or fee asset needs grade BBB- or better and `D2` ≥ $250k on that chain; the decided currencies stay (§2.7.4, §2.7.12) |
| LD61 | Niara-direct regime **(close)** | **decided** (LF29, LF35) | Hysteresis on the posted 30-day SOFR Average: open at ≥ 2.00%, closed below 1.75%; open loans continue; state on-chain in `TreasuryLender`; today open (3.98720%, 2026-12-16); open since 2022-08-16 over the whole series (§1.7) |
| LD62 | Niara-direct against the pool's rate **(close)** | **decided** (LF38) | `max(B + S, r_pool)` where a pool market for the same loan currency and collateral exists on that chain, `B + S` elsewhere; accrual by the larger of the two integrals between updates (§1.7) |
| LD63 | Term mode for floating-rate loans **(close)** | **accepted** (LF41) | Size a floating loan with the rate at origination + 2 points; a CPI-U- or IPCA-linked loan with the index's last 12-month change (at least 0) + the spread + 2 points (§2.7.5) |
| LD64 | Calibration **(4th pass)** | **accepted** (LF41) | Back-test of parameters and of the methodology against past events before mainnet; quarterly calibration reports; a yearly outside review (§2.7.14) |
| LD65 | EURC as a fee asset with thin depth **(close)** | haircut **decided** (LF39); payment limit baseline | EURC stays a fee asset (LF11) with a 1.0% conversion haircut (LF39); one EURC fee payment at most a tenth of its measured `D2` (baseline) (§2.7.7, §5.4) |
| LD66 | Missing data **(close)** | **decided** (LF40) | A factor or sub-metric with no measured or officially confirmed value scores its worst band unless a documented proxy (DP1 to DP5) applies; confirmed facts still bound it; bands written for an unconfirmed state are its score; no provisional scores; each such input is a pre-mainnet check (§2.7.2, Appendix A) |
| LD67 | Exchange dependencies **(4th pass)** | items **decided** by the founder's brief (LF31, LF32); design **accepted** (LF41) | Fixed-income secondary market, commodity trading under currencies, issuer disclosure on every token (§12) |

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
| L41 | **The 0.5% P2P direct fee (§1.8, LD43; the borrower pays, LF24).** A fee charged by the platform on the principal of a loan between two people who know each other, deducted from what the borrower receives: is Niara then an intermediary of credit (L24), and does the fee count in the borrower's total cost for Decreto 22.626/1933 or consumer-law purposes? |
| L42 | **Other chains, other operators.** The same loans run on Base, Robinhood Chain, HyperEVM and Tempo (LF21, §1.6). Does a chain's operator matter legally: for example Robinhood Chain's sequencer excludes transactions linked to sanctioned addresses [S33], and Tempo's token roles let an issuer burn from an escrow [S34]? Who is liable to a lender or a borrower when such a rule blocks a repayment, a liquidation or a claim (compare L35)? |
| L43 | **Users who connect another wallet.** A user may borrow or lend from any wallet on the compatibility list, not only the Niara Wallet (LF21). Do the answers to L29 (identification per role) and L30 (disclosures) change when Niara's app shows the loan but the user signs with a third-party wallet? |

---

## 12. Exchange backlog created by Loans (LF31, LF32; LD67)

Loans depend on three things the Niara Exchange does not do yet. Each is a backlog item for the
Exchange design (`niara-exchange-solana/EXCHANGE-MULTICHAIN-DESIGN.md`), not built by the lending
program.

| # | Item | What Loans needs from it | Until it exists |
|---|---|---|---|
| **X1** | **Fixed-income secondary market** (LF32) | An order book for Niara-issued corporate bond tokens that have no automatic buyback clause, with on-chain settlement accumulators (§3.1.5) so the bond has a `D2` and a TWAP. It feeds methodology (1)'s liquidity and redemption factor and its pricing factor (§2.7.9). Government bonds redeem D+0 and do not need it | such a bond scores 10 on liquidity and at most 20 on pricing, and is not collateral (model FI-2, §2.7.13) |
| **X2** | **Commodity trading under currencies** | Tokenized commodities (gold tokens today; corn, iron ore, cattle and other main commodities later) listed in the Exchange's currencies area, with the issuer, the custody (warehouse, receipts, insurance, audits) and the price reference shown on every listing; settlement accumulators for `D2` and TWAP. Methodology (3c) reads them (§2.7.12) | a commodity token has no Exchange `D2` or TWAP; its liquidity rests on redemption alone |
| **X3** | **Issuer disclosure on every token** (LF31) | Niara trades only tokens issued by Niara or by partners, and shows **who the issuer is** on every token page, order ticket and confirmation: legal name, country, licence status, and who can mint, freeze, burn or upgrade the token on that chain (T1, §2.7.3). One registry, read by the Exchange and by Loans (§8.5) | Loans shows the issuer from its own rating reports (§2.7.7) |

The Exchange program change already required by the third pass (settlement accumulators for the
Niara-token TWAP, LD33, §3.1.5) is the base X1 and X2 build on.

---

## Appendix A: NOT CONFIRMED register

**At the close (LF42).** Every item below that is not marked resolved is a pre-mainnet check in
`docs/pre-mainnet-checklist.md`, section "Loans", under the same id, with its priority and owner.
Until an item is confirmed, the rating that needs it uses the worst band or a documented proxy (LF40,
§2.7.2), so confirming it can only keep or raise a grade, never lower one.

| # | Item | How to check |
|---|---|---|
| NL1 | cbBTC custody, mint/redeem rules, freeze or blocklist terms, audits: coinbase.com/cbbtc, its proof-of-reserves page and the help pages returned HTTP 403 to our reader; their content was seen only through search results | Read coinbase.com/cbbtc, coinbase.com/cbbtc/proof-of-reserves and Coinbase's terms in a browser; ask Coinbase who holds `DSFAkP…` and under what policy it is used |
| NL2 | BiT Global's role in WBTC custody (not named on wbtc.network) | wbtc.network/about; BitGo announcements |
| NL3 | cbBTC contract address on Base. **Partly resolved 2026-12-16:** `0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf` read on Base (symbol cbBTC, supply 48,964.53) and named by Chainlink's Base feed list [S30]; Coinbase's own page still refused our reader | coinbase.com/cbbtc in a browser |
| NL4 | ~~Chainlink feeds on Base for cbBTC/USD and USDC/USD~~ **Resolved 2026-12-16:** cbBTC/USD `0x07DA0E54543a844a80ABE69c8A12F22B3aA59f9D` (1,200 s / 0.3%) and USDC/USD `0x7e860098F58bBFC8648a4311b374B1D669a2bc6B`, from Chainlink's reference data directory and read on Base [S30] (§3.1.6) | — |
| NL5 | Content of the WBTC Solana audit by ChainSecurity (PDF linked from wbtc.network, not text-readable here) | Open the PDF |
| NL6 | How LBTC reaches Solana (native or bridged) and its Solana audits | docs.lombard.finance Solana SDK pages and audits page |
| NL7 | zBTC's Solana mint address as an official statement (seen only inside a swap link), Guardian count, freeze powers | docs.zeusnetwork.xyz (redirects to GitBook) |
| NL8 | DEX depth for cbBTC, SOL and the other BTC tokens on Solana, and (third pass) for cbBTC on Base, WHYPE on HyperEVM (and HYPE on HyperCore spot) and XAUT0 on HyperEVM and Solana. **Partly resolved 2026-12-16:** one snapshot measured for every rated collateral (§2.7.7); the 30-day median is NL33. Other BTC tokens on Solana not measured | Measure quotes for large sizes on the main Solana DEXes (price impact at 2%, both sides) before setting §2.7.5 and §3.3 |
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
| NL27 | XAUT0 and USDT0 on HyperEVM: who may add an address to the blocklist (`isBlocked`), and under what policy. **Partly resolved 2026-12-16:** TENET's docs say "the contract owner maintains an on-chain isBlocked list" [S38], so the owner, the 3-of-5 Safe `0xb64a89ad…c541`; its signers and its blocking policy are not named | Ask TENET / Tether for the signers and the policy |
| NL28 | Whether the HyperEVM RPC serves `eth_call` at past blocks for the HyperCore oracle precompile (`0x…0807`), which the mirror checker needs to compare a mirrored round with the source at the same block (§3.1.6) | Test against the public RPC and a full node before the mirror goes live |
| NL29 | ~~Tether's XAUT reserve and attestation reports~~ **Resolved 2026-12-16:** the ISAE 3000 (revised) opinion at 30.09.2026 was read (827,417.630 oz for the same number of tokens, Good Delivery bars in Switzerland) [S41] | — |
| NL30 | Sovereign foreign-currency ratings used for country risk: Brazil S&P BB, Moody's Ba1, Fitch BB (stable); United States S&P AA+, Moody's Aa1, Fitch AA+. From press reports: the Tesouro Nacional's page [S45] names the agencies but its ratings table did not load, and the agencies' sites refused our reader. Until confirmed, a live rating scores the sovereign component 0 (LF40); the worked examples of §2.7.9 are models | The agencies' own rating pages, or the Tesouro's table, in a browser |
| NL31 | Network factor inputs. **Partly resolved 2026-12-16 (close):** Ethereum's staked total read from the beacon chain's own API (719,760 validators with a balance, 44,634,906 ETH), so Lido's 9,644,434 ETH is 21.61% → N2 60 [S51]; Solana's client shares read from `getClusterNodes` weighted by stake (Agave-based 80.63%, Firedancer-based 18.06%) → N3 60 [S51]. Still open: Bitcoin's and Ethereum's client shares by stake or hash (N3 rests on proxy DP5: two or more official clients [S51]); Solana's stake by operator (vote accounts were read, not operators) | Client-diversity data from each project's official sources; operator attribution of Solana vote accounts |
| NL32 | ~~Stops of block production in the last 3 years (N1)~~ **Resolved 2026-12-16 (close)** from each chain's own record [S51]: Bitcoin none (no day under half the target blocks); Ethereum none (no hour without blocks in samples every 1,800 blocks, the one suspect window read block by block); Solana one, 2024-02-06, on its official status page; Hyperliquid none of an hour or more (its hourly funding record, and the four windows where an entry was missing or late checked in the chain's blocks) (§2.7.7) | — |
| NL33 | `D2` is one snapshot (2026-12-16, 2% impact); the factor asks for the median of 30 daily measurements | Run the depth script daily for 30 days on every chain |
| NL34 | USDG on Robinhood Chain: the signing threshold of the owner contract `0xcFA0…4C6F` (it answers neither Safe nor SimpleMultiSig calls); the breakdown of "cash, US treasuries and other assets"; USDG's `D2` on Robinhood Chain | Ask Paxos; read the monthly KPMG attestations [S43]; measure `D2` |
| NL35 | Circle: Circle Mint's redemption minimum and fee (redemption scored 70 under LF40: Circle's terms say "less fees where applicable" without the fee [S42]); who holds the externally owned proxy-admin keys of USDC and EURC on Base and HyperEVM, and under what policy | Circle Mint terms; ask Circle |
| NL36 | Tether: the licence of Tether International, S.A. de C.V. and of TG Commodities, S.A. de C.V. (issuer factor 50, the band for an unconfirmed licence); the composition of Tether's reserves beyond Treasury bills (about 69% of assets) | Tether's full attestation report; El Salvador's regulator |
| NL37 | BRS: Nora Finance's BCB authorisation; who holds the freeze authority `AnPh3S…1Mfh` (a plain account) and the two keys of the 1-of-2 mint multisig | Ask Nora; BCB records |
| NL38 | EURC. **Partly resolved 2026-12-16 (close):** Circle's EURC page says the reserves are "bankruptcy remote" with monthly attestation reports by a Big Four accounting firm, and its transparency page breaks EURC's reserves into bank deposits only [S42] → reserve 100, transparency 85. Still open: EURC's peg history on a deeper venue than Kraken since 2025-09-23 | Market data for EURC pairs on Circle's listed venues |
| NL39 | USDT0's own peg history (USDT's Bitstamp history was used, one band lower) and USDT0's `D2` on Tempo | Market data for USDT0 pairs; measure on Tempo's stablecoin DEX |
| NL40 | The address of Chainlink's ETH/USD feed on Base (listed in Chainlink's Base directory [S30], not recorded here) | Chainlink's Base feed list |
| NL41 | Base's Security Council: members, threshold and the delay before an upgrade of Base's L1 contracts (Base states Stage 1 [S50]) | Base's security council specification |
| NL42 | Commodity and equity models: the exchange references (for example B3 futures for corn and cattle) and a Brazilian peer index for the equity proxy were not read; the models use IMF monthly prices and stated inputs (§2.7.13) | Read the references a real product would use, at listing |
| NL43 | The reference CPI that Treasury published for the days that used October 2025, the month BLS did not publish (TreasuryDirect refused our reader). §5.2.1 computes 325.604 from the rule in 31 CFR 356 [S54]; Treasury's own figure would serve as a test vector for `post_index_fallback` | TreasuryDirect's CPI index ratio tables in a browser |
| NL44 | Keeper access to the official index sources: the rate limits and terms of BLS's public API and of IBGE's SIDRA and the BCB's SGS APIs for a keeper's automated reads were not read; the reads here were single requests without a key [S20, S52, S53] | The terms and limits each agency publishes for its API |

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

Fourth pass, 2026-12-16: EVM reads at Base 71,216,848, HyperEVM 54,062,845, Robinhood Chain
139,587,763 and 139,602,023, and Tempo about 54,144,383 (`rpc.tempo.xyz`): proxy admins of USDC and
EURC from the zos admin slot `0x10d6…390b` (the EIP-1967 admin slot was empty for these FiatToken
proxies), owners and roles, supplies; USDG's owner, `DEFAULT_ADMIN`, `supplyControl()` and
implementation; USDT0 on Tempo: `hasRole` for the Safe, the OFT and the wrapper, the Safe's
threshold and owners, every `RoleMembershipUpdated` event from block 5,253,168 in pages, and
transfer policy 3 in the TIP-403 registry. Solana (`api.mainnet-beta.solana.com`, finalized): the BRS
mint and its authorities (slots 482,255,841 and 482,255,883) and `getVoteAccounts`. Ethereum: Lido's
`getTotalPooledEther()`. Price, peg and FX series as listed in [S47]; depth quotes [S48]; network and
market data [S49]; the New York Fed's full SOFR Averages series [S46]. Every metric of §2.7.7 was
computed by scripts kept with the rating reports (§2.7.6).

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
- [S37] Aave governance: "BGD. Aave v3.2: Liquid Emodes" (2024-09-13; implementation report 2024-10-08) https://governance.aave.com/t/bgd-aave-v3-2-liquid-emodes/19037 ; governance proposal 178 https://vote.onaave.com/proposal/?proposalId=178 ; "BGD. Full deprecation of stable rate" https://governance.aave.com/t/bgd-full-deprecation-of-stable-rate/16473 ; code https://github.com/aave-dao/aave-v3-origin/tree/v3.2.0 (read 2026-12-16)
- [S38] TENET Network (USDT0; docs.usdt0.to redirects here): docs https://docs.tenet.network/ ; security https://docs.tenet.network/technical-documentation/security.md ; token features (blacklisting and freezing) https://docs.tenet.network/technical-documentation/token-features/additional-behavior.md ; deployments https://docs.tenet.network/technical-documentation/deployments.md ; terms of use (Everdawn Labs Limited, BVI law, effective 2025-01-14) https://tenet.network/terms (read 2026-12-16)
- [S39] Everdawn Labs, USDT0 audit reports (ChainSecurity, Guardian, Paladin): https://github.com/Everdawn-Labs/usdt0-audit-reports (read 2026-12-16)
- [S40] Tether: fees (redemption minimum and fee) https://tether.to/en/fees ; transparency https://tether.to/en/transparency ; Q3 2026 attestation news https://tether.io/news/tether-generates-1-5-billion-in-q3-net-operating-profit-as-reserve-buffer-doubles-to-almost-8-billion/ (read 2026-12-16)
- [S41] Tether Gold: https://gold.tether.to/ ; reports https://gold.tether.to/reports ; ISAE 3000 (revised) opinion at 30.09.2026 https://gold.tether.to/docs/reports/attestations/ISAE_3000R_-_Opinion_TGRR_30.09.2026_RC187322026DV0235.pdf ; FAQ https://gold.tether.to/faq (read 2026-12-16)
- [S42] Circle: transparency https://www.circle.com/transparency ; USDC https://www.circle.com/usdc ; EURC https://www.circle.com/eurc ; USDC terms https://www.circle.com/legal/usdc-terms (read 2026-12-16)
- [S43] Paxos: USDG https://www.paxos.com/usdg ; USDG transparency (attestations by KPMG LLP since 2026-02-27, Enrome LLP before) https://www.paxos.com/transparency/usdg ; USDG mainnet addresses https://docs.paxos.com/guides/stablecoin/usdg/mainnet ; contract repository and README (roles) https://github.com/paxosglobal/usdg-contract (read 2026-12-16)
- [S44] Nora, BRS: https://www.nora.finance/brs (read 2026-12-16)
- [S45] Tesouro Nacional, sovereign rating: https://www.gov.br/tesouronacional/en/federal-public-debt/about-federal-public-debt/sovereign-rating (the ratings table at sisweb.tesouro.gov.br did not load, NL30)
- [S46] New York Fed, SOFR Averages, full series: https://markets.newyorkfed.org/api/rates/secured/sofrai/search.json?startDate=2018-04-02&endDate=2026-12-16 (first value 2020-03-02; read 2026-12-16)
- [S47] Market data, daily: Bitstamp OHLC (USDC/USD, USDT/USD) https://www.bitstamp.net/api/v2/ohlc/usdcusd/ and https://www.bitstamp.net/api/v2/ohlc/usdtusd/ ; Kraken OHLC (USDGUSD, EURCUSD, EURUSD, XAUTUSD, PAXGUSD) https://api.kraken.com/0/public/OHLC ; Coinbase candles [S29] (ETH-USD added) ; FRED: DEXUSEU, DEXBZUS, CPIAUCNS (US CPI-U, not seasonally adjusted, used for the monthly range in §5.2.1; October 2025 missing) and the IMF primary commodity prices PMAIZMTUSDM (maize), PIORECRUSDM (iron ore), PBEEFUSDM (beef) via https://fred.stlouisfed.org/graph/fredgraph.csv?id=SERIES (read 2026-12-16)
- [S48] Depth quotes at 2% price impact (2026-12-16): Jupiter https://lite-api.jup.ag/swap/v1/quote ; KyberSwap https://aggregator-api.kyberswap.com/base/api/v1/routes and https://aggregator-api.kyberswap.com/hyperevm/api/v1/routes ; Hyperliquid `l2Book` (info API [S32])
- [S49] Network and market data (2026-12-16): mempool.space mining pools, 1 year https://mempool.space/api/v1/mining/pools/1y ; Solana `getVoteAccounts` (api.mainnet-beta.solana.com) ; Hyperliquid `validatorSummaries` (info API [S32]) ; CoinGecko markets https://api.coingecko.com/api/v3/coins/markets
- [S50] Base docs: withdrawals (finalization window, Beryl upgrade, proof maturity delay) https://docs.base.org/base-chain/specs/protocol/bridging/withdrawals ; security council (permissionless fault proofs, Security Council, Stage 1) https://docs.base.org/specifications/security/security-council-for-base ; Azul proofs https://docs.base.org/upgrades/azul/proofs ; contract addresses (WETH9) https://docs.base.org/base-chain/network-information/base-contracts (read 2026-12-16)
- [S51] Network records for N1 to N3 (read 2026-12-16, close): Solana status page incidents https://status.solana.com/api/v2/incidents.json (incident of 2024-02-06) ; Solana `getClusterNodes` and `getVoteAccounts` (api.mainnet-beta.solana.com, slot 482,267,466) ; Ethereum block timestamps (`eth_getBlockByNumber`, https://ethereum-rpc.publicnode.com, every 1,800th block from 2023-12-16 (block 18,794,662) to block 26,643,980, and block by block around the longest window) ; Ethereum beacon API `/eth/v1/beacon/states/head/validator_balances` (https://ethereum-beacon-api.publicnode.com) ; Ethereum clients https://ethereum.org/developers/docs/nodes-and-clients/ ; Bitcoin Knots https://bitcoinknots.org/ ; Bitcoin daily block heights, mempool.space https://mempool.space/api/v1/mining/blocks/timestamp/{unix time} ; HyperEVM block timestamps (`eth_getBlockByNumber`, https://rpc.hyperliquid.xyz/evm) and Hyperliquid L1 block times (explorer `blockDetails`, https://rpc.hyperliquid.xyz/explorer) ; Hyperliquid funding ("paid every hour") https://hyperliquid.gitbook.io/hyperliquid-docs/trading/funding and the BTC funding history from the info API (`fundingHistory`, https://api.hyperliquid.xyz/info, 2023-12-16 to 2026-12-16)
- [S52] IBGE, IPCA número-índice (December 1993 = 100), SIDRA table 1737, variable 2266: https://apisidra.ibge.gov.br/values/t/1737/n1/all/v/2266/p/all (read 2026-12-16)
- [S53] Banco Central do Brasil, SGS series 433, IPCA monthly change: https://api.bcb.gov.br/dados/serie/bcdata.sgs.433/dados?formato=json (read 2026-12-16)
- [S54] US Code of Federal Regulations, 31 CFR part 356, Appendix B (inflation-protected securities: reference CPI, index ratio, rounding, CPI not reported, index changes): https://www.ecfr.gov/current/title-31/subtitle-B/chapter-II/subchapter-A/part-356/appendix-Appendix%20B%20to%20Part%20356 (eCFR, current as of 2026-12-14; read 2026-12-16)
