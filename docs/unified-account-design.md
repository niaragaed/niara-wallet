# Niara unified account: design (T0, 2026-12-05)

Status: **design only. Nothing in this document is built.** "Today" sentences describe code that
exists in this repository or in the sibling repositories (read, not changed). Everything else is a
plan, written in the future or conditional tense on purpose. Niara Wallet is a **testnet-only**
project and is not audited; nothing here changes that.

Sources: official documentation, official repositories and read-only RPC calls made on
2026-12-05 (no transaction was sent on any network). Each fact names its source. **"Unverified"**
means no primary source could be read on this date; it is never filled in from memory. Two
source groups could not be read this time and are marked wherever they matter:

- solana.com answered HTTP 429 for every Kora and Solana Attestation Service (SAS) docs page
  (launch.solana.com redirects there). Kora and SAS facts come from their GitHub repositories
  instead, and the rest is unverified.
- The E3 design doc (W10) that proposes `wallet.niaraglobal.com` as the rpId is not in this
  repository or any sibling repository on this machine. §5.1 works from the proposal as the brief
  states it.

Related: [program-v2-spec.md](program-v2-spec.md) (D1 to D5, X1 to X5, §15.5 Tempo, §15.7
currencies), [hosted-connector-design.md](hosted-connector-design.md) (independent exit,
readable approval), [w3b-wallet-audit.md](w3b-wallet-audit.md) (the 13 wallets, ecosystem gaps),
[pre-mainnet-checklist.md](pre-mainnet-checklist.md).

Naming: this document's decisions are **T1 to T24** (§11). program-v2-spec already uses T1 and
T2 for the Tempo version; this document calls those **spec-T1** and **spec-T2**.

## Contents

1. [Founder decisions (inputs)](#1-founder-decisions-inputs)
2. [Current state](#2-current-state)
3. [EVM smart account (question 1)](#3-evm-smart-account-question-1)
4. [Chains: Base, Robinhood Chain, HyperEVM, Tempo (question 2)](#4-chains-base-robinhood-chain-hyperevm-tempo-question-2)
5. [Unified login (question 5)](#5-unified-login-question-5)
6. [Tempo account (question 3)](#6-tempo-account-question-3)
7. [Network fees without the native token (question 4 and the fee inputs)](#7-network-fees-without-the-native-token)
8. [Admin and partner login (question 6)](#8-admin-and-partner-login-question-6)
9. [Ecosystem changes (question 7)](#9-ecosystem-changes-question-7)
10. [Token checks before mainnet (question 8)](#10-token-checks-before-mainnet-question-8)
11. [Decision table](#11-decision-table)
12. [Phased plan to 2027-01-16](#12-phased-plan-to-2027-01-16)
13. [Monthly cost](#13-monthly-cost)
14. [Threat model](#14-threat-model)
15. [Founder actions](#15-founder-actions)

---

## 1. Founder decisions (inputs)

These are fixed for this document and are not re-argued:

| # | Input |
|---|---|
| F1 | One Niara login across Wallet, Register, SME and Exchange (niara-site). |
| F2 | Three wallets per user: **Solana** (primary, shown first), **EVM** (secondary: Base by default; the same address on Base, Robinhood Chain and HyperEVM), **Tempo** (tertiary). |
| F3 | Passkeys stay the root of control. The rpId is `niaraglobal.com` today; E3 (W10) proposes `wallet.niaraglobal.com` for new wallets. |
| F4 | KYC/KYB = A + C (D5): the app hands out the wallet after KYC; Register, Exchange and SME check an SAS attestation on Solana. No personal data on-chain or in the browser (LGPD). |
| F5 | Admin/partner login: only the founder for now; roles ready for partners; no shared credentials. |
| F6 | Fees without the native token: Solana through Kora for outside payers, plus a design for Niara Wallet users; Base through Circle Paymaster (USDC only, 10% surcharge); HyperEVM and Robinhood through a Niara paymaster; Tempo pays fees in USD stablecoins (plus native sponsorship if it exists). |
| F7 | Niara fees: USDT preferred, USDC accepted (CC2). Charge currencies per chain only from issuer-official addresses; USDT on Base is not official, so Base is USDC only. |
| F8 | The 13 wallets of W3b; browsers and devices as in the W3b brief. |
| F9 | Pre-revenue: minimise cost, flag every paid component. |
| F10 | Before mainnet: legal audit, then program audit, then multisig and timelock across the ecosystem (D1), then mainnet. |

The founder gave the admin login as the founder's own email. This document does not write that
address down: niara-PMEs already keeps its partner allowlist in an environment variable "because
this repository is public" (`src/lib/auth/resolveSocio.ts`), and this document follows that rule.

---

## 2. Current state

**Wallet (this repository).**
- The rpId for any `*.niaraglobal.com` page is `niaraglobal.com` (`app/src/lib/config.ts:31-33`).
  The program accepts only the origins in its config: `https://wallet.niaraglobal.com` and
  `http://localhost:3000` (`app/src/lib/config.ts:38`, program-v2-spec §1: 1 to 4 (rpIdHash, origin)
  pairs, checked on every assertion; 1 to 8 pairs unique on the pair after W5, program-v2-spec
  §15.8).
- The browser keeps only public data in `localStorage`: wallet address, passkey public key and
  credential id (`app/src/lib/session.ts:1`). Each owner action is a fresh passkey assertion; the
  charges session key is a non-extractable WebCrypto P-256 key (program-v2-spec §15.6).
- The relayer is the fee payer of every owner `execute`; Niara pays the SOL fee and the rent on
  devnet (program-v2-spec §1, "Rent"). Nothing charges the user for it yet (§15.7: "No path charges
  a Niara fee yet").
- No EVM or Tempo account exists. No login exists other than "this browser holds a passkey of this
  wallet".

**niara-site (Exchange).** No login. wagmi 3 + viem 2 on four EVM **testnets** (Base Sepolia,
Robinhood testnet, Tempo Moderato, HyperEVM testnet; `src/lib/web3/config.ts:60`), WalletConnect
EVM, Wallet Standard for Solana. Personal data in the profile form stays in component state only
(`src/components/profile/PersonalDataSection.tsx:98`).

**niara-PMEs (SME).** Supabase Auth with email and password (`signInWithPassword`); roles
`investor` and `issuer` in its own tables; "sócios" (partners) are Supabase users whose email is in
`NIARA_SOCIOS_EMAILS` (`src/lib/auth/resolveSocio.ts`). KYC is a **mock** adapter, and the investor's
tax id is stored in Supabase (`src/app/investir/kyc-actions.ts`). Solana: Phantom only.

**niara-register.** No login: records are signed by the user's wallet; the server issues W3C VC 2.0
credentials over on-chain records and stores nothing (`app/api/credentials/route.ts`). EVM through
WalletConnect and EIP-6963; Solana through `window.solana` only.

**Exchange engine.** Five v1 chains by CAIP-2: `solana-devnet`, `base-sepolia`,
`robinhood-testnet`, `hyperevm-testnet`, `tempo-testnet` (`niara-exchange-engine/docs/decisions.md`).

---

## 3. EVM smart account (question 1)

### 3.1 What our Solana program does that the EVM account must match

Up to 4 passkey owners; an approval threshold for protected actions; a daily single-approval
allowance per asset (one device below it, the threshold above it); agents with caps; independent
exit through an external key with a time-locked recovery (open X1 to X5).

### 3.2 Candidates

| Implementation | Passkey owners | Several devices + M-of-N threshold | Daily caps | EntryPoint | Audits | Source |
|---|---|---|---|---|---|---|
| **Safe 1.4.1 + Safe4337Module 0.3.0 + Safe passkey module 0.2.1** | Yes: each passkey is a `SafeWebAuthnSignerProxy` owner ("A proxy contract is uniquely deployed for each `Passkey` signer") | **Yes**: Safe's own `threshold` over its owners | AllowanceModule has periodic limits (`resetTimeMin`), but "does not support contract signatures", so a passkey cannot spend through it directly | **v0.7** ("The official deployments support the EntryPoint v0.7.0") | Passkey 0.2.0: Certora, with "the `SafeWebAuthnSharedSigner` contract has not been audited"; 0.2.1: Hats Finance competition (3 low, fixed), Certora ("No new issues"), Nethermind (scope includes the shared signer, "No issues"). 4337 module: Ackee (0.1.0, 0.3.0), several auditors (0.2.0). Dates are in PDFs not read here | [passkeys](https://docs.safe.global/home/passkeys-safe), [4337 CHANGELOG](https://github.com/safe-global/safe-modules/blob/main/modules/4337/CHANGELOG.md), [passkey audits](https://github.com/safe-global/safe-modules/tree/main/modules/passkey/docs), [allowances](https://github.com/safe-global/safe-modules/tree/main/modules/allowances) |
| Coinbase Smart Wallet | Yes ("Passkey owners and Ethereum address owners") | **No**: "Each owner can transact independently, without sign off from any other owner" | Not found | **v0.6** only | Cantina (Dec 2023, Apr 2024), Certora (Feb 2024), Code4rena (Mar 2024), from file names | [repo](https://github.com/coinbase/smart-wallet) |
| Alchemy Modular Account v2 | Yes (`WebAuthnValidationModule`) | Not found | ERC-20 limits (`AllowlistModule`), period not stated | develop branch: v0.9 | Spearbit and Quantstamp (Jan–Feb 2024), ChainLight and Quantstamp (Dec 2024) | [repo](https://github.com/alchemyplatform/modular-account) |
| ZeroDev Kernel (README is v4) | "Signer (e.g. passkey, multisig)" | Not found | "Policy ... spending limits" | v0.9 | Not found in the README | [repo](https://github.com/zerodevapp/kernel) |

**EIP-7702 options.** EIP-7702 delegates an existing secp256k1 EOA to contract code. The EOA's
private key still exists and can always override the code, so a 7702 account is not
passkey-rooted unless someone holds and destroys that key; it does not fit F3. Safe: "Existing Safe
contracts cannot be used with EIP-7702" and its 7702 approaches "are experimental and the contracts
are not yet audited" ([7702-safe](https://docs.safe.global/advanced/eip-7702/7702-safe)). Coinbase's
`EIP7702Proxy` is audited (Spearbit/Cantina, Feb–Apr 2025, [repo](https://github.com/base/eip-7702-proxy))
but wraps a wallet with no threshold. EntryPoint v0.8 adds "Native support for EIP-7702
authorizations" ([releases](https://github.com/eth-infinitism/account-abstraction/releases)).
Tempo is the exception: its `aa_authorization_list` accepts P256 and WebAuthn signatures (§6).
**Recommendation: no EIP-7702 on Base, Robinhood or HyperEVM.**

**Recommendation (T3): Safe 1.4.1 + Safe4337Module 0.3.0 (EntryPoint v0.7) + Safe passkey signer
0.2.1.** It is the only audited candidate with several passkey owners **and** a threshold, and its
contracts are already deployed at the same addresses on every chain we need (§3.3).

**The daily allowance is the gap.** No audited Safe module gives "one passkey spends up to X per
day; above that, the threshold". Options (T4):
- **(a) Launch without it.** On EVM, every outgoing transfer needs the Safe threshold. With
  threshold 1 (one device) nothing changes for the user. With threshold 2 or more, small payments
  also need two devices. Simplest, nothing new to audit.
- **(b) A small Niara module**, `NiaraDailyAllowanceModule`: it checks one owner's ERC-1271
  signature (the passkey signer proxy) and a per-token daily counter, then calls
  `execTransactionFromModule`. New code: it joins the program audit (D4).
- **(c) Extend Safe's AllowanceModule** to accept ERC-1271 signatures. That is a fork of audited
  code and needs a new audit; it is no cheaper than (b).

Recommendation: **(a) for the first EVM release, (b) before EVM agents exist.** The app says plainly
that the daily allowance is Solana-only until then.

### 3.3 The same address on Base, Robinhood Chain and HyperEVM

A Safe's address is CREATE2 from `SafeProxyFactory`, with a salt made from `keccak256(initializer)`
and a `saltNonce`, and the proxy creation code that names the singleton (from the SafeProxyFactory
1.4.1 source; not re-read for this document). It is the same on every
chain where:

1. the factory, the singleton (Safe or SafeL2 1.4.1), the 4337 module, the fallback handler and the
   passkey signer factory/verifier are at the same addresses;
2. the initializer bytes are identical: owners (the signer proxies, in the same order), threshold,
   modules, fallback handler;
3. the `saltNonce` is the same.

Each passkey signer proxy's address comes from its own factory and `(x, y, verifiers)`, so it is the
same on every chain too. The `verifiers` value packs the precompile address and the fallback
verifier, and the library tries the precompile first, so one value works on chains with and without
RIP-7212 (Safe passkey module design; not re-read for this document, to confirm in P2 by deploying
the same signer on Base Sepolia and HyperEVM testnet and comparing addresses).

**Checked on-chain (read-only `eth_getCode`, 2026-12-05).** Each address below has code of the same
size on Base (block 66,667,221), Robinhood Chain (block 131,122,166), HyperEVM (block 53,137,827) and
Tempo (block 52,449,590), and on Base Sepolia, Robinhood testnet and Tempo Moderato:

| Contract | Address | Note |
|---|---|---|
| Safe Singleton Factory | `0x914d7Fec6aaC8cd542e72Bca78B30650d45643d7` | ([repo](https://github.com/safe-global/safe-singleton-factory)) |
| Arachnid CREATE2 deployer | `0x4e59b44847b379578588920cA78FbF26c0B4956C` | |
| SafeL2 1.4.1 | `0x29fcB43b46531BcA003ddC8FCB67FFE91900C762` | address unverified against Safe's deployment list (docs page did not render); code found on all chains |
| SafeProxyFactory 1.4.1 | `0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67` | same caveat |
| Safe4337Module 0.3.0 | `0x75cf11467937ce3F2f357CE24ffc3DBF8fD5c226` | matches the CHANGELOG's "Expected addresses" |
| SafeWebAuthnSignerFactory | `0x1d31F259eE307358a26dFb23EB365939E8641195` | address unverified against Safe docs; code found |
| SafeWebAuthnSharedSigner | `0x94a4F6affBd8975951142c3999aEAB7ecee555c2` | same caveat |
| FCLP256Verifier (fallback) | `0xA86e0054C51E4894D88762a017ECc5E5235f5DBA` | same caveat; returns 1 for a valid P-256 signature on every chain |
| EntryPoint v0.7 / v0.8 / v0.9 | `0x0000000071727De22E5E9d8BAf0edAc6f37da032` / `0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108` / `0x433709009B8330FDa32311DF1C2AFA402eD8D009` | ([releases](https://github.com/eth-infinitism/account-abstraction/releases)) |

**Exception: HyperEVM testnet (998)** has the factory, the singleton, the 4337 module and the
EntryPoints, but **not** the FCL verifier, the shared signer or the signer factory. They would be
deployed there through the singleton factory (testnet gas only, §15).

**What would break the same address:**
- any change to the initializer: another module set, another fallback handler, other owners or a
  different owner order, another threshold, another singleton version;
- a chain where one of these contracts is missing or has different bytecode at its address (for
  example a chain that is not bytecode-compatible);
- an owner change made on one chain and not the others. The address stays the same, but the owner
  sets diverge: a removed device stays an owner on every chain where the removal was not executed
  (§14, E4). Safe has no cross-chain replay, so the app runs each owner change on every chain where
  the Safe is deployed, and shows "pending on chain X" until it is done.

**Versioning.** The address commits to the initializer. When a later release changes the module
set, existing users keep their old address and initializer. Niara records, per account, the
initializer version (`v1`) and `saltNonce`, and publishes the exact v1 parameters in this
repository, so anyone can recompute and deploy the Safe without Niara.

### 3.4 Funds sent before deployment

The Safe is **counterfactual**: its address is known from the passkey before any contract exists.
Funds sent to it are safe as long as the initializer is fixed (§3.3). They become spendable when the
Safe is deployed, which happens in the first UserOperation (`initCode`) and is paid like any other
fee (§7). A deposit never forces a deployment. The risk is a lost initializer, so the v1 parameters
are published and derivable from public data (the passkey public key, kept on Solana in
`Wallet.passkeys`).

### 3.5 Funds sent on an EVM chain we do not support

The address is the same on any EVM chain, so funds can arrive on a chain Niara does not run, for
example Ethereum or Arbitrum.
- **Recoverable** where Safe's contracts and the passkey contracts are at the same addresses (most
  large EVM chains, through the singleton factory). Deploying the same Safe there with the same
  initializer and sending the funds out needs that chain's native gas and a user signature. Niara
  offers this as a manual support action (T7), or the user does it alone through any Safe-compatible
  tool and an external owner (§5.4).
- **Lost** on a chain where those addresses cannot exist, unless Safe or Niara deploys them first.
- **Prevention:** the Receive screen shows the chain next to the address, and warns that "the same
  address on other networks is not monitored".

---

## 4. Chains: Base, Robinhood Chain, HyperEVM, Tempo (question 2)

### 4.1 Network facts

| | Base | Robinhood Chain | HyperEVM | Tempo |
|---|---|---|---|---|
| Mainnet chain id | 8453 ([docs](https://docs.base.org)) | 4663 ([connecting](https://docs.robinhood.com/chain/connecting)) | 999 ([HyperEVM](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm)) | 4217 ([connection details](https://tempo.com/developers/docs/quickstart/connection-details)) |
| Testnet chain id | 84532 (Base Sepolia) | 46630 | 998 | 42431 (Moderato) |
| eth_chainId (read, 2026-12-05) | 8453 / 84532 | 4663 / 46630 | 999 / 998 | 4217 / 42431 |
| Native gas token | ETH | ETH: "Robinhood Chain uses ETH as its native gas token" | HYPE: "HYPE is the native gas token on the HyperEVM" | **None**: "Tempo has no native token. Transaction fees are paid directly in USD-denominated stablecoins." ([fees](https://tempo.com/developers/docs/protocol/fees/spec-fee)) |
| Stack | L2 (Fjord and Azul upgrades, Base docs) | "an Arbitrum Layer-2 Chain ... using Ethereum blobs" | EVM on the Hyperliquid L1 ("USDC is natively minted on the Hyperliquid L1") | its own chain (no native token) |
| P-256 precompile at `0x100` (docs) | Yes: Fjord, 3,450 gas, raised to 6,900 in Azul "to match EIP-7951" ([precompiles](https://docs.base.org/specifications/base-protocol/execution/precompiles)) | Not stated by Robinhood. Arbitrum added RIP-7212 in ArbOS 32 ([ArbOS 32](https://docs.arbitrum.io/run-a-node/arbos-releases/arbos32)) | Not mentioned in the docs | P256/WebAuthn are native signature types; `eth_call` to `0x100` works |
| P-256 at `0x100` (read-only `eth_call`, valid vector returns 1, invalid returns empty) | **Yes** (mainnet and Sepolia) | **Yes** (mainnet and testnet) | **No** (empty for a valid signature, mainnet and testnet) | **Yes** (mainnet and Moderato) |
| Fallback verifier cost (`eth_estimateGas` of one 160-byte verification, including the 21,000 base) | not needed | not needed | FCL verifier 352,406; Daimo verifier 485,841 | not needed |
| ERC-4337 | EntryPoint v0.7/0.8/0.9 deployed (read); no Base page on bundlers or paymasters found | "first-class support for ERC-4337" and EIP-7702; EntryPoints v0.6/0.7/0.8 listed; bundler via Alchemy, also ZeroDev, Privy, Dynamic ([AA](https://docs.robinhood.com/chain/account-abstraction)) | EntryPoint v0.7/0.8/0.9 deployed (read); no AA page in the docs; bundler unverified | EntryPoints deployed (read), but Tempo says native features need "None" of them and a 4337 integration must "verify your provider's Tempo-compatible EntryPoint" ([EIP-4337](https://tempo.com/developers/docs/protocol/transactions/eip-4337.md)) |
| Circle Paymaster | **Yes** (v0.7 also on Arbitrum): v0.7 `0x6C973eBe80dCD8660841D4356bf15c32460271C9`, v0.8 `0x0578cFB241215b77442a541325d6A4E6dFE700Ec` (code present, read); testnet v0.7 `0x31BE08D3...0b58` | No (not listed; no code at Circle's addresses) | No (not listed; no code) | No (not listed) |
| USDC | `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` (Circle; Sepolia `0x036CbD53842c5426634e7929541eC2318f3dCF7e`) | Not listed by Circle | `0xb88339CB7199b77E23DB6E890353E22632Ba630f` (Circle; testnet `0x2B3370eE501B4a559b57D449569354196457D8Ab`); CCTP domain 19 | **No Circle USDC.** USDC.e "Bridged USDC (Stargate)" `0x20C000000000000000000000b9537d11c60E8b50` (read: symbol USDC.e, 6 decimals; not on Circle's list) |
| USDT | **Not issued by Tether on Base** ([Tether](https://tether.to/en/supported-protocols/)); USDT0 not deployed on Base ([USDT0 deployments](https://docs.usdt0.to/technical-documentation/deployments)) | Not found (Tether: no; USDT0: not listed) | USDT0 `0xB8CE59FC3717ada4C02eaDF9682A9e934F625ebb` (read: symbol USD₮0) | USDT0 `0x20C00000000000000000000014f22CA97301EB73` (read: symbol USDT0) |
| Other stablecoins | — | USDG (Paxos) `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168` ([contracts](https://docs.robinhood.com/chain/contracts); read: symbol USDG) | — | pathUSD `0x20c0000000000000000000000000000000000000`, OUSD `0x20c0000000000000000000006a37da5c996874be` (read) |

Circle sources: [paymaster](https://developers.circle.com/paymaster.md),
[addresses](https://developers.circle.com/paymaster/addresses-and-events.md),
[USDC addresses](https://developers.circle.com/stablecoins/usdc-contract-addresses.md),
[CCTP](https://developers.circle.com/cctp/cctp-supported-blockchains.md).

### 4.2 "Issuer-official" per chain (F7) and what it leaves

Tether's own list of chains ([supported protocols](https://tether.to/en/supported-protocols/)) names
none of the four. USDT0 describes itself as "omnichain deployments of multiple Tether-issued assets"
locked in an adapter on Ethereum ([USDT0 docs](https://docs.usdt0.to/)); Tether's page does not
mention USDT0. Under a strict reading of F7:

| Chain | USDT | USDC | Consequence |
|---|---|---|---|
| Base | no | **yes** (Circle) | USDC only (as the founder ruled) |
| HyperEVM | USDT0 only (not on Tether's page) | **yes** (Circle) | USDC; USDT0 only if the founder accepts it (T11) |
| Robinhood Chain | no | no | **No USDT or USDC at all.** Niara fees and charges impossible on Robinhood unless USDG (Paxos) is accepted (T12) |
| Tempo | USDT0 only | USDC.e (Stargate, not Circle) only | **No issuer-official USDT or USDC** (T11) |

### 4.3 The 13 wallets on these chains

These are other people's wallets (EOAs) that **pay into** a Niara account or connect to the Exchange;
a Niara EVM account itself is a Safe controlled by passkeys. Only official pages count; "not found"
means not found on the pages read on 2026-12-05.

| Wallet | Base | HyperEVM | Robinhood | Tempo | Source |
|---|---|---|---|---|---|
| MetaMask | not found | not found | Robinhood's docs give manual-add steps for MetaMask | not found | [Robinhood: add network](https://docs.robinhood.com/chain/add-network-to-wallet) |
| Phantom | Yes | Yes | not found | not found | [docs](https://docs.phantom.com): "across Solana, Ethereum, Bitcoin, Base, Polygon, and HyperEVM" |
| Solflare | no EVM found | no | no | no | [site](https://solflare.com) describes Solana only |
| Backpack | Yes | Yes | Yes | not found | [site](https://backpack.exchange): "Solana, Ethereum, Base, HyperEVM, Robinhood Chain and more" |
| Ledger | not found (help center returned an empty page) | | | | — |
| Trezor | not found (coins page lists assets, not EVM networks) | | | | [coins](https://trezor.io/coins) |
| Tangem | not found (supported-coins page 404) | | | | — |
| OKX Wallet | not found ("130+ native chains", none named) | | | | [site](https://web3.okx.com) |
| Coinbase Wallet / Base app | not found (help center 403) | | | | — |
| Binance Wallet | not found ("30+ Supported Networks", none named) | | | | [about](https://web3.binance.com/en/about) |
| Trust Wallet | Yes | not found | not found | not found | [site FAQ](https://trustwallet.com): "BNB Smart Chain, Polygon, Arbitrum and Base" |
| Rabby | not found (site title "Ethereum and EVM") | | | | [site](https://rabby.io) |
| Kraken Wallet | not found (article not read) | | | | [Kraken Wallet](https://support.kraken.com/categories/Kraken-Wallet) |

Robinhood also says the chain "is compatible with EVM Wallets (MetaMask and more)" and that its own
Robinhood Wallet supports it. Every EVM wallet that lets the user add a network (chain id and RPC)
can reach all four chains. **No wallet's official page confirmed that it allows adding a network,
so this stays unverified**, as do all the empty cells. Only a real device proves it, as in W3b.

### 4.4 Exchanges that withdraw stablecoins to these chains

**Not confirmed for any exchange on any of the four chains.** Pages read or attempted: Coinbase
(403), Binance (generic network FAQ only), Kraken (404 on the guessed path), OKX (generic
"Selecione a rede de saque"), Bybit (timeout), Mercado Bitcoin (403), Bitso (404), Robinhood (no
withdrawal list; Robinhood Chain is "Not connected to your Robinhood brokerage or crypto accounts",
[support](https://robinhood.com/us/en/support/articles/robinhood-chain-mainnet/)). A Kraken blog post
is titled "USDT0 and USDC.e now available on Tempo"
([blog](https://blog.kraken.com/product/new-features/usdt0-and-usdce-now-available-on-tempo); title
seen in a search result, page not read). **Unverified**: the founder checks the exchanges that matter
to Brazilian users from inside their apps (§15).

---

## 5. Unified login (question 5)

### 5.1 The rpId: resolved

Two facts decide it:

1. **WebAuthn scope.** A credential with rpId `niaraglobal.com` can be used from **every**
   `*.niaraglobal.com` origin (the rpId may be a registrable suffix of the page's domain:
   [WebAuthn L3 §5.1.3](https://www.w3.org/TR/webauthn-3/#sctn-related-origins)). A credential with
   rpId `wallet.niaraglobal.com` can be used only from `wallet.niaraglobal.com` (and its own
   subdomains).
2. **Who checks the origin.** Our Solana program checks the `(rpIdHash, origin)` pair of every
   assertion, so an assertion made on `exchange.niaraglobal.com` is refused on-chain. The EVM and
   Tempo verifiers check the signature over the challenge and the authenticator flags. **Whether they
   check the origin in clientDataJSON is unverified** (not stated on the pages read), so this design
   assumes they do not. With the rpId `niaraglobal.com`, any script running on any Niara subdomain
   (niara-site, PMEs, Register, a marketing page, a compromised dependency) could ask the user's
   passkey to sign a Safe UserOperation or a Tempo transaction that the chain accepts.

**Decision proposed (T1): new wallets use rpId `wallet.niaraglobal.com`, and the passkey is used
only on `https://wallet.niaraglobal.com`.** This is the E3 proposal, and the unified login keeps it
by not sharing the passkey with the other apps (§5.2):

- Devnet wallets keep their `niaraglobal.com` passkeys. The config gets a second pair
  `(sha256("wallet.niaraglobal.com"), "https://wallet.niaraglobal.com")`. The config holds up to 4
  pairs, so this needs a config change and no program change; the app's `rpIdForHost` returns the
  new rpId for new passkeys.
  **Correction (2026-12-06, E4b):** this does need a program change. The program keeps one rpId per
  origin: `validate_relying_parties` refuses a second pair with the same origin
  (`InvalidRelyingParties`, 6001) and `Config::relying_party` looks a pair up by origin alone.
  `scripts/t1-config-update.ts` reads the devnet config (2 pairs: `localhost` on
  `http://localhost:3000`, `niaraglobal.com` on `https://wallet.niaraglobal.com`) and simulates
  adding the T1 pair: refused with 6001. Nothing was sent. The app is ready for either fix: a new
  passkey takes `wallet.niaraglobal.com` only once the config accepts it on the page's origin
  (`acceptedRpIds` in `app/src/lib/config.ts`), and every device keeps its own rpId.
  **Program change (2026-12-06, W5, not yet deployed):** relying parties are now unique on the
  (rpId, origin) PAIR, with up to 8 pairs, and an assertion must match ONE pair (program-v2-spec
  §15.8). The T1 config is then `(localhost, http://localhost:3000)`, `(niaraglobal.com,
  https://wallet.niaraglobal.com)`, `(wallet.niaraglobal.com, https://wallet.niaraglobal.com)`.
  An existing-wallet passkey (`niaraglobal.com`) and a new one (`wallet.niaraglobal.com`) both pass
  on the wallet origin, and neither rpId passes with the other pair's origin. The config account
  grows from 609 to 1,129 bytes on that update, the admin paying any rent (none on devnet: the
  account already holds enough). Order: upgrade the program, then run
  `scripts/t1-config-update.ts`, which simulates the update only once the new binary is live. Then
  the admin sends it, which is the founder's call.
- Mainnet starts fresh (M1, recommended) with only the `wallet.niaraglobal.com` pair.
- Related Origin Requests are **not** used. They are for other domains, and Firefox is "still
  considering the feature" ([web.dev](https://web.dev/articles/passkey-related-origin-requests)).

### 5.2 One login for four apps: Niara as the identity provider

The wallet origin is the only place a passkey is ever touched. The other apps log in through it, the
way "Sign in with Google" works, using OAuth 2.0 authorization code with PKCE (an OpenID-Connect-like
flow):

1. On `exchange.niaraglobal.com`, `register.`, `pmes.` (or the SME's domain), "Sign in with Niara"
   redirects to `https://wallet.niaraglobal.com/auth/authorize?client_id=exchange&code_challenge=…&state=…`.
2. The wallet page asks for one passkey assertion over a **server-issued random challenge** with the
   domain `niara-login:v1`. It can never be confused with a transaction: transaction challenges are
   hashes of `niara-wallet:execute:v2` payloads (program-v2-spec §1), and login challenges are random
   values the server issued and consumes once.
3. The wallet server checks the assertion against the account's passkeys (the same public keys as
   `Wallet.passkeys`), then redirects back with a one-time `code` bound to the client, the PKCE
   verifier and a 60-second lifetime.
4. The app's **server** exchanges the code (with its client secret, server-side) for: the Niara
   account id, the three addresses, the KYC level (§5.5) and the roles (§8). It then sets **its own**
   session cookie.

**Sessions, with no secrets in the browser:**
- Each app's cookie is `__Host-niara_session`: `Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/`, and no
  `Domain` attribute. The `__Host-` prefix forbids `Domain`
  ([MDN](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Cookies)), so no cookie is ever
  shared across subdomains. A `Domain=niaraglobal.com` cookie would be sent to every subdomain and is
  forbidden by this design.
- The cookie holds an opaque random id. The session (account id, roles, KYC level, expiry) lives
  server-side in Upstash, which already exists. Lifetime: 12 hours idle, 7 days absolute (T9).
- The wallet keeps its own session the same way. One "Sign out everywhere" deletes the account's
  sessions in the shared store.
- A login session **never** authorizes moving funds. Every action that moves funds is a fresh passkey
  assertion on the wallet origin, as today. The Exchange signs orders through the wallet (a pop-up
  or redirect to `wallet.niaraglobal.com/sign`) or with an external wallet, as today.
- The browser keeps only public data: addresses, passkey public key and credential id (as
  `app/src/lib/session.ts` does today).

**Cost:** no paid identity product. The provider is about 300 lines in the wallet app plus an Upstash
key space. Clerk or Auth0 would be paid components and would not hold the passkey anyway.

### 5.3 One passkey (and several devices) for three chains

| | Solana | EVM (Base, Robinhood, HyperEVM) | Tempo |
|---|---|---|---|
| What the passkey is | an entry in `Wallet.passkeys` | a `SafeWebAuthnSignerProxy` (address from `(x, y, verifiers)`), one Safe owner | the root key of a native passkey account (§6) |
| Address from | PDA of `sha256(first passkey)` | CREATE2 of the Safe initializer (§3.3) | `keccak256(x ‖ y)`, last 20 bytes (§6) |
| Second device | `AddPasskey` (threshold) | `addOwnerWithThreshold` on **each deployed chain** (§3.3) | from T14 on mainnet: "Multiple signers arrive on mainnet with the T14 network upgrade" (§6) |
| Threshold | program | Safe `threshold` | unverified for T14 (multiple signers are documented, an M-of-N threshold is not) |
| Daily allowance | program | none until T4(b) | access keys with per-TIP-20 limits (§6) |

**Adding a device** is one screen. The new passkey is added on Solana first (the device list of
record), then the app proposes the same change on every EVM chain where the Safe is deployed and on
Tempo. Each chain needs the threshold of signatures, so with threshold 2 the user taps twice per
chain. One WebAuthn assertion can cover several chains only if every verifier accepts the same
challenge, and they do not (each chain signs its own hash). **The cost of three chains is several
taps per device change.** Device changes are rare, so this is accepted (T6).

**Removing a device** follows the same order. Until every chain shows "done", the app marks the
device as "still active on: …" (§14, E4).

### 5.4 Recovery and independent exit (X1 to X5) across chains

The passkey is bound to `wallet.niaraglobal.com`. If that domain is lost, **no passkey works on
any chain** (passkeys cannot be used from another origin). So independent exit needs a key that is
not a passkey, on each chain:

| Chain | Exit key | How the user exits without Niara | Delay (X1) |
|---|---|---|---|
| Solana | external ed25519 owner (program-v2-spec §5) | any Solana wallet signs `execute` | program's recovery delay (X1) |
| EVM | an EOA owner from a hardware or software wallet, added as a Safe owner | any Safe-compatible interface or a plain `execTransaction` call | none in Safe itself: a time-locked recovery needs a recovery module (Safe-ecosystem modules exist; **audit status unverified**) or our own module (with T4(b)) |
| Tempo | a secp256k1 "recovery signer" (Tempo's passkey page: "add a recovery signer") from T14 | any Tempo-capable wallet | unverified |

Recommendations:
- **X2 for all chains (T8):** the external key is offered at onboarding and required before an
  account holds more than a set amount (for example USD 1,000; founder sets it). The same hardware
  wallet (Ledger or Trezor) can hold the Solana key and the EVM key, which is one purchase.
- **X3:** the external key counts as one approval on every chain (Safe: an ordinary owner).
- **X5: never.** No Niara or config key can cancel a recovery on any chain.
- The EVM exit must not depend on Niara's bundler or paymaster: the external EOA owner pays gas in
  ETH or HYPE and calls the Safe directly. The app explains this, and the exit guide is published in
  this repository.

### 5.5 KYC in the flow, and the SAS attestation

**Order (A of D5):**
1. The user opens the wallet and creates a passkey. This is enough to log in, and no wallet exists yet.
   The account record holds the passkey public key, credential id and the KYC provider's reference id.
   It holds **no** name, CPF, document or date of birth.
2. KYC (people) or KYB (companies) happens on the provider's own page or SDK (K1, founder). The
   provider keeps the data. Niara receives a signed webhook: reference id, result, level and expiry.
3. On "approved": the relayer creates the Solana wallet (rent advance, D2). The EVM and Tempo
   addresses are computed (counterfactual, nothing to pay). The issuer signs the SAS attestation.
4. Register, Exchange and SME programs check the attestation on-chain (C). Their web apps read the
   KYC level from the login session (§5.2) to show or hide features.

**SAS** (program `22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG`, from the
[repository README](https://github.com/solana-foundation/solana-attestation-service); the solana.com
docs could not be read):
- **Credential** "Niara KYC": holds the name and the authorized signers. Its authority moves to the
  multisig (D1). The **issuer signer** is a separate key that signs attestations (§15).
- **Schema** `niara-kyc-v1`: `level: u8` (1 = KYC person, 2 = KYB company), `version: u8`. Nothing
  else: no country, no name, no hash of the CPF. A CPF hash can be reversed by trying every CPF, so
  under LGPD it would still be personal data.
- **Attestation:** subject = the Solana wallet PDA (K2; the PDA, not a passkey, so a device change
  does not invalidate it), expiry = the provider's re-check date. The verifier checks the PDA
  (seeds `attestation`, credential, schema, subject), the owner, the discriminator, the credential
  and schema fields, and `expiry != 0 && expiry <= now` means expired (README). "The `credential` you
  pass is the issuer you trust: anyone can create a credential and schema", so Register, Exchange and
  SME compile Niara's credential address into the program, behind the timelock (D1).
- **Revocation:** "can close them to revoke"; "A closed attestation has no account, so revocation
  needs no extra check" (README). Niara closes the attestation when the provider reports a failure,
  a sanctions hit or an expiry without renewal, or when the user asks for deletion (LGPD). Closing
  returns the rent. Pausing a schema "stops new issuance but does not invalidate existing
  attestations".
- **EVM and Tempo.** F4 puts the check on Solana. The EVM and Tempo addresses carry no attestation of
  their own: the apps link them to the account server-side (the login session), and an EVM or Tempo
  contract that must gate on KYC would need an EVM attestation. This is out of scope here (T13).
- **Privacy note.** The attestation shows publicly that a wallet is KYC'd by Niara. It holds no
  personal data. The app says this to the user before KYC.
- **Unverified (solana.com unreadable):** attestation rent, account size, the full field list and
  the audit status of SAS.

---

## 6. Tempo account (question 3)

From the Tempo docs ([transaction spec](https://tempo.com/developers/docs/protocol/transactions/spec-tempo-transaction),
[fees](https://tempo.com/developers/docs/protocol/fees/spec-fee),
[passkeys](https://tempo.com/developers/docs/accounts/authentication/passkeys.md),
[Account Keychain](https://tempo.com/developers/docs/protocol/transactions/AccountKeychain)):

- **Address of a passkey account:** `keccak256(abi.encodePacked(pubKeyX, pubKeyY))`, "Take last 20
  bytes as address". It depends only on the P-256 public key.
- **Can it equal our EVM address? No.** The EVM address is a CREATE2 address of a Safe (§3.3). The
  two come from different hash inputs, so they cannot be made equal. The only way to have one EVM
  address on Tempo too is to deploy the **same Safe** on Tempo (all its contracts are there, §3.3)
  and drive it through a relayer, which gives up Tempo's native features. **Recommendation (T5):
  native Tempo passkey account, shown as its own (tertiary) wallet with its own address**, as F2
  already separates it.
- **Today's limit:** "On mainnet and testnet, a passkey account is a single-key account and can't add
  a signer or swap its key." Multiple signers have been on testnet since 2026-11-24, and "Mainnet
  activation is scheduled for December 8, 2026" (T14). **Before T14 a Tempo account is one device
  only; T14 is required before Tempo goes to users.** Whether T14 brings an M-of-N threshold or only
  several independent signers is unverified.
- **Access keys** (Account Keychain): "expiry timestamps, recurring or one-time per-TIP20 token
  spending limits, and explicit call scopes". This covers our daily allowance and agent caps
  natively, but "`transferFrom()` is NOT limited". From T14, "Tempo rejects new admin access keys".
- **Fees in USD stablecoins:** any "TIP-20 token whose currency is USD" with Fee AMM liquidity, at a
  fixed 0.9970 per hop to the validator's token. Preference order: transaction, account, token,
  DEX, then pathUSD. USDT0, USDC.e, pathUSD and OUSD all report `currency() = USD` (read).
- **Sponsorship (native):** a fee payer co-signs with magic byte `0x78` and "MUST be recoverable via
  secp256k1 (only secp256k1 supported for fee payers)". Niara's Tempo sponsor is therefore a
  **secp256k1 key** (§15), not the Solana relayer key.
- **USDT0 and USDC.e:** USDT0 `0x20C00000000000000000000014f22CA97301EB73` and USDC.e "Bridged USDC
  (Stargate)" `0x20C000000000000000000000b9537d11c60E8b50`, both 6 decimals (read). Circle lists no
  Tempo USDC, and Tether lists no Tempo USDT, so F7 has no official currency on Tempo (§4.2, T11).
- **EIP-7702 on Tempo** accepts "secp256k1, P256, or WebAuthn" authorizations. ERC-4337 is not
  needed ("Contracts used: None required for native features").
- **Stripe:** **not found** on the Tempo pages read. The Tempo docs index mentions a "Funding and
  payout infrastructure" guide using "Bridge APIs", which was not read. What Stripe offers Niara on
  Tempo is **unverified**; the founder asks Stripe directly (§15).
- **Observed cost:** `eth_estimateGas` returned 277,342 for an empty call and 283,853 for a P-256
  verification on Tempo mainnet. Tempo's gas schedule differs from Ethereum's. Real fees are paid in
  USD at the price `eth_gasPrice` returns (0.6 gwei-equivalent read on mainnet); the per-transaction
  USD cost is **unverified** until a testnet run.

---

## 7. Network fees without the native token

### 7.1 Solana, outside payers: Kora

Outside payers are the Phantom, Solflare or MetaMask users of `/c/` who hold USDC or USDT but no SOL.

**What Kora is** ([repo](https://github.com/solana-foundation/kora), MIT): a JSON-RPC server that
co-signs as fee payer after validating the transaction against `kora.toml`. Its pricing is
`[validation.price] type = "margin" # free / margin / fixed`.
- **Hosting:** "Railway, Docker, or any cloud platform"; `cargo install kora-cli`. There is no
  Foundation-hosted service. Third-party hosted nodes exist (the README names a providers page that
  could not be read; prices unverified). **Recommendation: self-host** next to the bundler (§13).
- **Keys:** signer types `memory`, `turnkey`, `privy`, `vault`, `openfort` (`signers.example.toml`),
  with a pool (`round_robin`, `random`, `weighted`). The README warns that "Kora uses the
  solana-keychain package which has not been audited". **Recommendation:** a dedicated fee-payer key
  holding only a small SOL float (for example 1 SOL), refilled by hand. `memory` from a secret on
  the host is acceptable at that size (T10). Turnkey or Vault are paid or need another server.
- **Audit:** "audited by Runtime Verification" (report dated 2025-11-19). AUDIT_STATUS.md (updated
  2026-03-18): "Commits after the audited-through SHA are considered unaudited". We pin the
  audited-through commit `8c592591…`, or a release that names it. A published advisory
  ([GHSA-725g-w329-g7qr](https://github.com/solana-foundation/kora/security/advisories/GHSA-725g-w329-g7qr))
  concerns Token-2022 transfer fees. None of our mints has the TransferFee extension (§10).
- **Does Kora recognise a fee paid inside our program's CPI? Unverified.** The fee docs were not
  readable, and nothing in the repository files read mentions payment detection inside inner
  instructions. **Design assumption: no.** It does not matter for outside payers. Their transaction
  is `pay_charge` (our program pays the merchant by CPI) **plus a separate top-level
  `transfer_checked` of the fee** from the payer's own USDC or USDT account to Kora's token account,
  and that top-level transfer is the kind Kora validates.
- **Configuration:** `allowed_programs` = System, Token, Token-2022, Associated Token, ComputeBudget
  and the niara_wallet program; `allowed_spl_paid_tokens` = mainnet USDT and USDC only (CC2);
  `fee_payer_policy.*.allow_transfer = false` (the fee payer is never a source);
  `max_signatures` = 2; reCAPTCHA or our own rate limit on `signTransaction`; API key between
  `/api/pay` and Kora (never in the browser).
- **ATA rent:** Kora's own USDT and USDC receiving accounts are created once by Niara (about
  0.002 SOL each). The **merchant's** account must exist before a charge is payable. `create_charge`
  creates it idempotently, paid by the charge creator (the merchant under D2). The payer's source
  account exists by definition. No path makes Kora's fee payer pay ATA rent; `allow_create_account`
  stays off.

### 7.2 Solana, Niara Wallet users (funds in program accounts)

Kora cannot charge these users. Their tokens sit in accounts owned by the wallet PDA, so the fee can
only move inside `execute`, by CPI, signed by the PDA. **Design: keep our own relayer (already the fee
payer, hardened in W3c) and add a passkey-signed fee to the owner action:**
- `execute` gains `relayer_fee: Option<{ mint, amount }>`, inside the signed payload. The signed
  domain moves to `niara-wallet:execute:v3` (program-v2-spec §13). The program transfers
  `amount` of `mint` from the wallet's token account to a **fee treasury PDA's** token account in the
  same instruction, before the action. The fee counts toward nothing else (not the allowance).
- `mint` must be USDT or USDC (compiled allowlist, CC2). The amount is quoted by the relayer, shown on
  the confirmation screen and signed by the passkey, so the relayer cannot raise it.
- Agents: `agent_transfer` and `agent_pay_charge` gain the same optional fee, inside the agent's
  caps.
- With no USDT or USDC balance, the relayer either sponsors (Niara's choice, rate-limited) or refuses.
- **Program change:** joins the program audit (D4). Nothing in the relayer changes except quoting.

### 7.3 Base: Circle Paymaster

- Permissionless: "You don't need to sign up for a Circle Developer account or generate any API
  keys". "The Paymaster only supports USDC". "There is a 10% surcharge on gas fees". It supports
  "any wallet adhering to that standard", so a Safe with the 4337 module works. v0.7 on Base matches
  Safe4337Module 0.3.0 (§3.2).
- First use: the counterfactual Safe pays its own deployment in USDC "with a signed permit", so the
  user never holds ETH.
- **A bundler is still needed** (Circle provides only the paymaster). Options: a provider's free tier
  (prices and limits **unverified**; paid above), or **self-hosting an open-source bundler** next to
  Kora. A bundler fronts ETH for gas and is repaid by the EntryPoint within the same transaction, so
  it needs a small ETH float (for example 0.01 ETH). **Recommendation: self-host** (T10).
- Niara's own fee on Base: USDC (F7), a USDC transfer to the fee treasury in the same UserOperation
  batch.

### 7.4 HyperEVM and Robinhood: Niara paymaster

Circle does not cover either chain (§4.1).
- A **verifying paymaster** (ERC-4337 v0.7; Niara contract, based on eth-infinitism's sample, **new
  code to audit**): Niara's server signs `paymasterAndData` only after checking that the UserOperation's
  batch includes a transfer of the quoted fee (USDC, or USDT0 if T11 allows it) to Niara's fee
  treasury. The paymaster's EntryPoint deposit (HYPE on HyperEVM, ETH on Robinhood) is a **capital
  float**, refilled by hand.
- Robinhood: there is no official USDT or USDC (§4.2). Until T12 is decided, Niara **sponsors**
  Robinhood fees without charging (a cost, capped per account per day) or Robinhood stays read-only.
- HyperEVM has no P-256 precompile, so each passkey verification costs ~330,000 gas through the FCL
  fallback (§4.1). That is about 10 times Base and Robinhood, and it goes into the fee quote.
- The paymaster signer key is separate from every other key (§15). Its owner (withdraw deposit,
  change signer) goes to the multisig (D1).

### 7.5 Tempo

Fees are paid in USD stablecoins natively (§6), so no paymaster is needed. Niara **sponsors** through
the `0x78` fee-payer signature with a secp256k1 key when Niara pays (onboarding), and otherwise lets
the account pay its own fee in USDT0 or USDC.e (if T11 allows them). Niara's fee is a TIP-20 transfer
in the same native batch (`calls`).

---

## 8. Admin and partner login (question 6)

**Separate identity, separate rpId.** Admin passkeys use rpId `admin.niaraglobal.com`, served only on
`https://admin.niaraglobal.com`, so a user-side passkey can never act as an admin and an admin
passkey can never sign a wallet transaction.

**Login = passkey, with email as the identifier and the recovery channel:**
- Enrolment: an email in the **environment allowlist** `NIARA_ADMIN_EMAILS` (the founder's address
  only, today; the same pattern as niara-PMEs' `NIARA_SOCIOS_EMAILS`) receives a one-time link (15
  minutes, single use), and the admin creates a passkey. At least two passkeys per admin, on
  different devices.
- Daily login: passkey only. The email link alone never logs in after enrolment. It only starts
  recovery, which needs a second admin's approval once a second admin exists. Until then it needs a
  24-hour delay with a notice to the founder's email.
- No shared credentials: each person has their own passkeys. Service keys (Kora, bundler, paymaster,
  SAS issuer, Tempo sponsor) are never in the console. They live in the host's secret store (§15).

**Roles** (stored server-side; a person can hold several):

| Role | Can | Cannot |
|---|---|---|
| `owner` (founder) | everything below; add or remove admins | sign on-chain alone after D1 |
| `compliance` | see KYC status and reference ids, close an attestation (through the issuer service, with a reason) | see documents (they stay at the provider) |
| `operations` | refill floats, pause Kora/bundler/paymaster sponsorship, see relayer health | change on-chain config |
| `support` | read an account's public state (addresses, devices, charges); start the §3.5 rescue as a proposal | move funds, see KYC data |
| `partner-viewer` | dashboards with aggregate numbers | see any single account |

**Audit log:** an append-only table (Postgres in the existing Supabase, insert-only by row-level
security). Each row records who, role, action, target, reason and time, plus the SHA-256 of the
previous row (a hash chain). Once a day the head hash is written to Solana in a memo by the operations
key (cost: one transaction a day). Every admin action, login and failed login is logged.

**Path to the multisig (D1):** every action with an on-chain effect becomes a **proposal**, not an
action: the console builds the transaction, and the multisig members sign it with their own hardware
keys, behind the timelock. This covers config changes, the SAS credential's signer list, paymaster
owner actions, the delegate allowlist and program upgrades. Today these need the founder's devnet keys.
After D1 they need M-of-N members (G2), and partners join as members, never with a shared key. The
console's roles stay for off-chain work only.

---

## 9. Ecosystem changes (question 7)

From [w3b-wallet-audit.md](w3b-wallet-audit.md) ("Ecosystem repos") and the code read on
2026-12-05. **Nothing is changed in those repositories by this task.**

| Repo | Login | Wallets (the 13) | KYC/KYB | Chains |
|---|---|---|---|---|
| niara-site (Exchange) | Add "Sign in with Niara" (§5.2): server route for the code exchange, `__Host-` session cookie, no `Domain` cookie | Add MWA, Solana WalletConnect and browse links (W3b); keep wagmi/EIP-6963 and WalletConnect EVM; add Niara Wallet as a signer through `wallet.niaraglobal.com/sign` | Read the KYC level from the session; the Exchange settlement program checks SAS (C) | Add Base, Robinhood, HyperEVM and Tempo **mainnets** next to the testnets (today testnets only); per-chain currency list from §4.2 |
| niara-PMEs (SME) | Replace `signInWithPassword` with Niara login; keep Supabase as the data store, keyed by the Niara account id; replace `NIARA_SOCIOS_EMAILS` with the central roles (§8) | Replace `window.phantom.solana` with Wallet Standard + MWA + WalletConnect (W3b gap "every other Solana wallet missing") | Replace the mock adapter with the central KYC status; **stop storing `tax_id`** once the provider holds it (LGPD); SME program checks SAS (C) | Solana devnet as today |
| niara-register | Optional Niara login, to register under a KYB'd identity (records stay wallet-signed) | Replace `window.solana` with Wallet Standard + MWA + WalletConnect; keep EIP-6963 and WalletConnect EVM | Register program checks SAS (C) for regulated record types | Its indexer already covers the four EVM testnets; add mainnets later |
| niara-wallet | Becomes the identity provider (§5.2); new rpId (§5.1); EVM and Tempo accounts | Already done in W3b for `/c/` | Issuer service, webhook, attestation (§5.5) | EVM and Tempo (§3, §6) |

Every repo: the same Reown/WalletConnect project id variable (`NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID`,
already shared) and the same Wallet Standard versions (W3b "Protocols").

---

## 10. Token checks before mainnet (question 8)

Read with `getAccountInfo` (`jsonParsed`, finalized) on mainnet, 2026-12-05, slots
478,009,595 to 478,009,701.

| Code | Mint | Program | Decimals | Mint authority | Freeze authority | Extensions |
|---|---|---|---|---|---|---|
| USDT | `Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB` | SPL Token | 6 | `Q6Xprf…Gi` (SPL multisig 2-of-3) | same multisig | none (classic program) |
| USDC | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` | SPL Token | 6 | `BJE5MM…uG` (SPL multisig 2-of-4) | `7dGbd2…rCrar` (not inspected) | none |
| EURC | `HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr` | SPL Token | 6 | `Hy9168…4XY` (SPL multisig 2-of-4) | `6FF2CP…JCC` (not inspected) | none |
| **EURCV** | `DghpMkatCiUsofbTmid3M3kAbDTPqDwKiYHnudXeGG52` | **Token-2022** | **2** | `A6r1Nr…UYF` (a plain system account: one key or an off-chain scheme; not an SPL multisig) | same `A6r1…` | TransferHook, MetadataPointer, MintCloseAuthority, PermanentDelegate, TokenMetadata |
| BRS | `BRSxQRUaGswjLs7ewcH7uXj3r7SgmfKSSLLXyCKHZtUo` | SPL Token | 6 | `mintBG…jTs` (SPL multisig **1-of-2**) | `AnPh3S…1Mfh` (not inspected) | none |

**What each matters for charges:**
- **Freeze authority (all five).** The issuer can freeze any holder's token account, including a
  Niara wallet's or a merchant's. A charge to a frozen account fails, and a frozen balance cannot
  leave even through independent exit. This is an issuer risk the user accepts by holding the token,
  and the app says so on the currency's info screen.
- **BRS mint authority is 1-of-2.** One key can mint. This is weaker than the others (2-of-3,
  2-of-4), so it goes to the legal and treasury review. It does not change charges.
- **EURCV** (removed from Niara on 2026-12-06: no longer a charge currency on any cluster, so T15
  and T24 are void; kept for the record):
  - **TransferHook**, `programId: null` today (no hook), authority `A6r1…`. The issuer can **set a
    hook program at any time**. After that, every `transfer_checked` must pass the hook's extra
    accounts. Our `pay_charge`, `PayCharge`, `agent_pay_charge`, `TransferToken` and the delegation
    paths do a plain `transfer_checked` CPI without them, so **every EURCV movement through the
    program would fail**, including the user's own exit. **Before mainnet** (T15) either: the program
    resolves and forwards the extra accounts of any transfer hook (spl-transfer-hook-interface, for
    every mint, an audit item); or EURCV is removed from the mainnet allowlist and the app refuses to
    hold it in program accounts.
  - **PermanentDelegate** `A6r1…`: the issuer can transfer or burn EURCV **from any account**,
    including a Niara wallet PDA's token account, without any signature of ours. A charge paid in
    EURCV can later be taken back by the issuer. Our records ("paid") stay true, but the balance can
    change. Disclosed on the currency screen, and on the legal audit list.
  - **MintCloseAuthority** `A6r1…`: the mint can be closed only at zero supply (Token-2022 rule), so
    low practical risk. Noted.
  - **TokenMetadata**: name "EUR CoinVertible", additional fields `registrar`, `operations` and
    **`paused = "false"`**. What enforces "paused" is not on-chain in the mint (no Pausable
    extension). It is presumably the hook or the freeze authority. **Unverified**; ask SG-FORGE.
  - **2 decimals**: the app already reads decimals from the mint (§15.7). Charge limits in EUR stay
    as configured.
  - **Kora and Token-2022:** a third-party guide says one hosted Kora service does not support
    Token-2022 mints yet (unverified for self-hosted Kora). EURCV is not a fee currency (CC2), so
    this only matters if a payer pays an EURCV charge and the fee in USDC or USDT. That is a
    Token-2022 `pay_charge` next to an SPL Token fee transfer, and it must be tested on devnet with a
    Token-2022 mint (the devnet USDT is one).
- **Legal audit item (L1): EURCV's US selling restriction ("Permitted Transferee").** SG-FORGE
  restricts who may acquire EURCV. Niara offering EURCV charges to US persons, or to anyone outside
  SG-FORGE's "Permitted Transferee" definition, must be cleared by the legal audit before EURCV is
  on the mainnet allowlist. The legal text is on SG-FORGE's product page
  ([CoinVertible](https://www.sgforge.com/product/coinvertible/)); it was not re-read here.

**EVM-side allowlist (per F7):** Base USDC only; HyperEVM USDC (USDT0 per T11); Robinhood none (per
T12); Tempo none (per T11). EURC on Base was not checked; it is added only from Circle's EURC
addresses page.

---

## 11. Decision table

| # | Decision | Kind | Recommendation | Section |
|---|---|---|---|---|
| T1 | rpId for new wallets | founder decision | `wallet.niaraglobal.com`, passkeys used only on the wallet origin; devnet wallets keep `niaraglobal.com` through a second config pair on the same origin (needs the W5 program upgrade, program-v2-spec §15.8) | §5.1 |
| T2 | How the other apps log in | code decision | Wallet as identity provider: authorization code + PKCE, per-app `__Host-` cookies, server-side sessions in Upstash | §5.2 |
| T3 | EVM account implementation | founder decision | Safe 1.4.1 + Safe4337Module 0.3.0 (EntryPoint v0.7) + Safe passkey 0.2.1; no EIP-7702 | §3.2 |
| T4 | EVM daily allowance | founder decision | (a) none at first (every transfer needs the threshold), then (b) a Niara module audited with the program, before EVM agents | §3.2 |
| T5 | Tempo account type | founder decision | Native Tempo passkey account (own address), not the Safe | §6 |
| T6 | Device changes across chains | code decision | Solana first, then each deployed chain; "still active on" until every chain is done | §5.3 |
| T7 | Rescue of funds on unsupported EVM chains | founder decision | Manual support action, best effort, no promise; warning on Receive | §3.5 |
| T8 | External exit key on every chain (X2 extended) | founder decision | Offered at onboarding, required above a balance the founder sets (for example USD 1,000) | §5.4 |
| T9 | Session lifetimes | code decision | 12 h idle, 7 days absolute; "sign out everywhere" | §5.2 |
| T10 | Self-host Kora and the bundler vs providers | founder decision | Self-host both on one small server; small floats; `memory` signer for Kora | §7 |
| T11 | Whether USDT0 (HyperEVM, Tempo) and USDC.e (Tempo) count as "issuer-official" | founder decision | Not under F7 as written. Accept USDT0 only if Tether confirms it in writing; otherwise Tempo has no Niara fee currency and is sponsor-or-self-pay only | §4.2 |
| T12 | Robinhood Chain currency | founder decision | No charges and no Niara fees on Robinhood until an official USDC/USDT exists, or USDG (Paxos) is accepted after the legal audit | §4.2 |
| T13 | KYC gate for EVM/Tempo contracts | founder decision | None on-chain at first: the apps gate by session; revisit if an EVM contract must gate | §5.5 |
| T14 | When Tempo goes to users | founder decision | Only after Tempo T14 (multi-signer, scheduled for mainnet 2026-12-08) is live and tested on Moderato | §6 |
| T15 | EURCV transfer hook | founder + code decision | Program forwards transfer-hook extra accounts for every mint (audit item); if not ready, EURCV off the mainnet allowlist | §10 |
| T16 | Passkey-signed relayer fee in `execute` | code decision | `relayer_fee: Option<{mint, amount}>`, domain v3, USDT/USDC only, paid to a treasury PDA | §7.2 |
| T17 | Merchant ATA at charge creation | code decision | `create_charge` creates the destination ATA idempotently, paid by the creator | §7.1 |
| T18 | Niara paymaster for HyperEVM/Robinhood | code decision | Verifying paymaster (v0.7), server checks the fee transfer in the batch; new contract joins the audit | §7.4 |
| T19 | Admin login | founder decision | Passkey on `admin.niaraglobal.com`, email allowlist in env for enrolment/recovery only, roles of §8 | §8 |
| T20 | Audit log anchoring | code decision | Hash chain in Postgres, daily head hash in a Solana memo | §8 |
| T21 | KYC provider (K1) | founder decision | Not chosen here: a provider with a Brazilian CPF/CNPJ base, webhooks and LGPD processing terms; compare on price per check | §5.5 |
| T22 | SAS attestation subject and schema (K2) | code decision | Subject = Solana wallet PDA; schema `level`, `version` only | §5.5 |
| T23 | Founder email for admin | founder decision | The address given in the brief differs from the repositories' commit identity; the founder confirms which one is the admin identity | §8, §15 |
| T24 | EURCV legal (L1) | founder decision | Legal audit clears "Permitted Transferee" before EURCV goes on mainnet | §10 |

---

## 12. Phased plan to 2027-01-16

Working days counted Monday 2026-12-07 to Friday 2027-01-15, without 2026-12-25 and 2027-01-01:
**28 days.** Everything below runs on **devnet and testnets only**. Mainnet waits for F10 (legal
audit → program audit → multisig and timelock → mainnet), which is outside this window and depends on
external firms.

| Phase | Days | Content | Depends on |
|---|---|---|---|
| P0 Decisions | 1 | Founder answers T1, T3, T4, T5, T8, T10, T11, T12, T14, T19, T23 | this document |
| P1 Login and admin | 6 | New rpId on devnet (second config pair, devnet admin key); `/auth/authorize` and `/auth/token`; Upstash sessions; admin console on `admin.niaraglobal.com` with roles and the audit log | P0 (T1, T19) |
| P2 EVM accounts | 7 | Safe address derivation (published v1 parameters); counterfactual display; deploy on first outgoing on Base Sepolia (Circle Paymaster testnet v0.7) and Robinhood testnet; deploy the missing passkey contracts on HyperEVM testnet; self-hosted bundler; verifying paymaster prototype; device sync across chains | P0 (T3, T4, T10) |
| P3 Tempo | 3 | Native passkey account on Moderato; sponsorship with a secp256k1 key; access-key limits; multi-signer (Moderato has it since 2026-11-24) | P0 (T5, T14) |
| P4 Solana fees | 4 | Self-hosted Kora on devnet for `/c/` payers (USDT/USDC fee transfer); `relayer_fee` in the program (devnet upgrade); idempotent merchant ATA; Token-2022 + SPL Token mixed test | P0 (T10), T16, T17 |
| P5 KYC and SAS | 3 | Devnet credential and schema; issuer service behind the (mock) provider webhook; attestation create and close; a check snippet for Register/Exchange/SME. Own KYC/KYB design (K1 to K10, replaces the provider model of §5.5): [kyc-kyb-design.md](kyc-kyb-design.md) | P1 |
| P6 Ecosystem specs | 2 | One change spec per repo (§9), with the exact routes and env vars, for later approval (other repos stay read-only now) | P1 |
| Buffer | 2 | — | — |
| **Total** | **28** | | |

After 2027-01-16, in F10 order: legal audit (L1 EURCV, KYC/LGPD, fees, USDT0/USDC.e/USDG status);
program audit (Solana program incl. v3 domain, relayer fee, transfer hooks; Niara EVM paymaster;
T4(b) module if built); multisig and timelock (Squads or equivalent on Solana; Safe + a timelock on
EVM for the paymaster and module owners; SAS credential authority); then mainnet.

---

## 13. Monthly cost

Pre-revenue view. **Paid** marks every component that costs money. Prices are **unverified** unless a
source is given; the founder confirms them on each vendor's pricing page before signing up.

| Item | Paid? | Monthly estimate | Note |
|---|---|---|---|
| Wallet, site, PMEs, Register hosting (existing Vercel) | existing | no change | Login adds routes, not projects |
| Upstash (sessions, already used) | existing; **paid above free tier** | likely within the current plan | Unverified |
| Supabase (audit log, PMEs) | existing | no change | |
| One small server for Kora + bundler (Railway or similar) | **paid** | about USD 5–20, unverified | Self-hosting avoids paid paymaster/bundler providers |
| RPC providers (Solana, Base, Robinhood, HyperEVM, Tempo) | **paid above free tiers** | USD 0 at testnet volume; unverified for mainnet | Public RPCs are "rate-limited and not recommended for production use" (Robinhood docs) |
| Circle Paymaster | no account fee | 0 to Niara | The **user** pays the 10% gas surcharge in USDC |
| Gas floats: SOL (Kora, relayer), ETH Base (bundler), ETH Robinhood and HYPE (paymaster deposits), Tempo sponsor in USD stablecoin | **capital, recovered from fees** | one-off, for example SOL 1, ETH 0.02 per chain, HYPE 1, USD 20 on Tempo | Robinhood sponsorship without fees (T12) is a real cost; cap it |
| SAS attestations | **paid in SOL rent, refunded on close** | rent per attestation unverified (docs unreadable) | Measure on devnet in P5 |
| Solana memo for the audit log | **paid** | about 30 transactions a month, a fraction of a cent each | |
| KYC/KYB provider | **paid per check** | depends on K1; unverified | The largest running cost; pay per approved user |
| WalletConnect/Reown | free "Starter" tier (W3b) | 0 | |
| Domains (`wallet.`, `admin.` are subdomains) | existing | 0 | |
| Key custody (KMS or HSM) | **paid if used** | about USD 1–5 per key, unverified | Optional pre-mainnet; recommended after |
| One-off, not monthly: legal audit, program audit, hardware wallets for multisig members | **paid** | quotes needed | F10 order |

---

## 14. Threat model

| # | Threat | Effect | Mitigation |
|---|---|---|---|
| E1 | XSS or a compromised dependency on any Niara subdomain asks the user's passkey to sign | EVM/Tempo transactions signed without the user meaning to (verifiers may not check the origin) | rpId `wallet.niaraglobal.com`, passkey used only on the wallet origin (T1); strict CSP on the wallet; readable approval (4b) |
| E2 | A login assertion replayed as a transaction signature, or the reverse | Funds moved | Login challenges are server-random and single-use under the domain `niara-login:v1`; transaction challenges are payload hashes |
| E3 | Stolen app session cookie | Attacker browses as the user | A session never moves funds; `HttpOnly`, `__Host-`, short lifetime, server-side revocation |
| E4 | A removed device stays an owner on an EVM chain where the removal was not executed | That device can still spend there | Removal runs on every deployed chain; the app shows "still active on"; the external exit key can finish it |
| E5 | Wrong initializer on a later release | Counterfactual funds unreachable | Versioned initializer, published v1 parameters, a test that recomputes every stored address |
| E6 | Funds on an unsupported EVM chain | Loss | Same address deployable through the singleton factory; warning; T7 rescue |
| E7 | Niara domain lost or config changed | Passkeys unusable on every chain | External exit key per chain (T8); EVM exit through any Safe tool; Solana exit through any wallet; X5 = never |
| E8 | Kora or bundler key stolen | SOL/ETH float drained | Small floats, fee payer never a source (`allow_transfer = false`), program allowlist, rate limits, manual refills |
| E9 | Paymaster signer stolen | HYPE/ETH deposit drained by sponsored junk operations | Per-account and global daily caps checked server-side, small deposit, owner in the multisig (D1) |
| E10 | Relayer overcharges the fee | User loses tokens | Fee is part of what the passkey signs (T16); the confirmation screen shows it |
| E11 | KYC issuer key stolen | False attestations | Issuer key separate from the credential authority; the authority (multisig) can remove the signer; attestations expire; programs trust only Niara's credential |
| E12 | A personal data leak through the attestation or the browser | LGPD breach | Schema holds only `level`; no CPF hash; documents only at the provider; browser holds only public data |
| E13 | Issuer actions on tokens (freeze, EURCV permanent delegate, a future transfer hook) | Charges fail; balances change; exit blocked | Disclosure per currency; T15 (hook support or EURCV out); legal L1 |
| E14 | An admin account taken over by email | Console access | Email is for enrolment and recovery only; recovery needs a delay or a second admin; passkeys on `admin.` only; audit log anchored on-chain |
| E15 | One admin acts on-chain alone | Config, issuer or paymaster changes | After D1 every on-chain effect is a multisig proposal behind the timelock |
| E16 | Phishing domain imitates the wallet | User registers a passkey there | A passkey for `wallet.niaraglobal.com` cannot be created or used on another domain; app education; published hash per release (4c) |
| E17 | Tempo account before T14 | Single device, no recovery | Tempo not offered to users before T14 is live and tested (T14) |
| E18 | HyperEVM fallback verifier cost spikes | Fees rise ~10× vs Base | Quote per chain; a cap on the fee the app will propose |

---

## 15. Founder actions

Everything here needs the founder's own account, key, payment or decision; no code can do it.

**Decisions:** T1, T3, T4, T5, T7, T8, T10, T11, T12, T13, T14, T15, T19, T21, T23, T24 (§11), plus
the open X1–X5, G1–G4, K1–K3 of program-v2-spec.

**Confirm (T23):** the admin email in the brief differs from the email used as the repositories' commit
identity; confirm which one is the admin identity before it goes into `NIARA_ADMIN_EMAILS`.

**Accounts:**
- KYC/KYB provider contract, with LGPD processing terms (K1, T21).
- Server host for Kora and the bundler (T10).
- RPC provider accounts for mainnet later (free tiers for testnets).
- DNS: `admin.niaraglobal.com` (new subdomain).
- Ask **Tether** whether USDT0 on HyperEVM and Tempo counts as Tether-issued for F7 (T11); ask
  **Circle** about USDC on Tempo and Robinhood; ask **Paxos** about USDG (T12); ask **SG-FORGE**
  about EURCV's `paused` field and transfer hook plans; ask **Stripe** what it offers on Tempo.
- Check from inside each exchange's app which of Base, HyperEVM, Robinhood and Tempo it withdraws USDC
  or USDT to (§4.4).

**Keys (each separate, none shared):**
- Devnet config admin: add the `wallet.niaraglobal.com` pair (P1).
- Kora fee-payer key (Solana), the bundler key (Base), the paymaster signer and the paymaster owner
  (HyperEVM, Robinhood), the Tempo sponsor key (secp256k1), the SAS credential authority and the SAS
  issuer signer.
- At least two admin passkeys on two devices (§8).
- Hardware wallets for the future multisig members (D1, G2), and one for the founder's own external
  exit key test (T8).

**Payments:**
- Gas floats: SOL (Kora), ETH on Base (bundler), ETH on Robinhood and HYPE (paymaster deposits), a USD
  stablecoin on Tempo (sponsor). Testnet floats come from faucets; mainnet floats after F10.
- HyperEVM testnet gas to deploy Safe's passkey contracts there (§3.3).
- Legal audit, program audit, KYC per check, the server host.
