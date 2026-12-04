# W3b Step 0: wallet and ecosystem audit (2026-12-04)

Sources: official wallet docs only. "Not found" means not found on the wallet's official site when
fetched on this date (several official pages were 403/404/empty); nothing was filled in from memory.

## What /api/pay already gives every path

`POST /api/pay {account}` returns an unsigned **legacy** transaction whose fee payer and only signer is
`account` (`app/src/lib/server/pay-transaction.ts`). Wallet Standard `solana:signAndSendTransaction`,
MWA and WalletConnect can all sign and send it unchanged, so /api/pay needs no change.

## The 13 wallets

| Wallet | Solana | Desktop web page | Mobile | Devnet / custom RPC | Hardware |
|---|---|---|---|---|---|
| MetaMask | Yes, Wallet Standard ([docs](https://docs.metamask.com/metamask-connect/solana.md)) | Wallet Standard; QR fallback without extension ([platforms](https://docs.metamask.com/metamask-connect/supported-platforms.md)) | In-app browser `https://link.metamask.io/dapp/{url}` ([platforms](https://docs.metamask.com/metamask-connect/supported-platforms.md)) | Devnet/testnet **extension only; mobile is mainnet only**; custom RPC via `supportedNetworks` ([methods](https://docs.metamask.com/metamask-connect/solana/reference/methods.md)) | Not found |
| Phantom | Yes ([overview](https://docs.phantom.com/wallet-sdks-overview)) | Wallet Standard ([docs](https://docs.phantom.com/developer-powertools/wallet-standard)) | Browse `https://phantom.com/ul/browse/<url>?ref=<ref>` ([docs](https://docs.phantom.com/phantom-deeplinks/other-methods/browse)) | Devnet via Testnet Mode ([docs](https://docs.phantom.com/developer-powertools/testnet-mode)) | Ledger yes ([FAQ](https://docs.phantom.com/resources/faq)); Trezor not found |
| Solflare | Yes ([overview](https://docs.solflare.com/solflare/overview.md)) | Wallet adapter / SDK ([adapter](https://docs.solflare.com/solflare/technical/integrate-solflare/using-the-solana-wallet-adapter.md)) | Browse `https://solflare.com/ul/v1/browse/<url>?ref=<ref>` ([docs](https://docs.solflare.com/solflare/technical/deeplinks/other-methods/browse.md)) | Not found | Ledger USB (extension), Bluetooth (mobile), blind signing needed ([docs](https://docs.solflare.com/solflare/onboarding/web-app-and-extensions/import-your-ledger-device.md)) |
| Backpack | Implied ([connect](https://docs.backpack.app/deeplinks/provider-methods/connect.md)) | Not found | Browse `https://backpack.app/ul/v1/browse/<url>?ref=<ref>` ([docs](https://docs.backpack.app/deeplinks/other-methods/browse.md)) | Not found | Not found |
| Ledger | Not found (support article empty) | WebHID browser list not found ([DMK](https://developers.ledger.com/docs/transport/dmk-ts)) | Not found | Not found | Blind-signing article empty |
| Trezor | Yes, Connect Solana methods ([solanaSignTransaction](https://connect.trezor.io/9/methods/solana/solanaSignTransaction/)) | Trezor Connect popup/iframe ([Connect 9](https://connect.trezor.io/9/)); **Connect 9 support ends 2026-12-31, use Connect 10** | Connect Mobile deep-links into Suite ([Connect 9](https://connect.trezor.io/9/)) | `isDevnet` flag on solanaSignTransaction | Model list: 404 |
| Tangem | Not confirmed ([site](https://tangem.com/en/)) | Not found | App + NFC card; WalletConnect not found | Not found | It is the hardware (NFC card) |
| OKX Wallet | Marketing only ([site](https://web3.okx.com/)); dev docs 404 | Not found | WalletConnect (marketing FAQ) | Not found | Not found |
| Coinbase Wallet | Not found (403) | Not found | Not found | Not found | Not found |
| Binance Wallet | Not found ([about](https://web3.binance.com/en/about)) | Not found | Not found | Not found | Not found |
| Trust Wallet | Marketing only ([site](https://trustwallet.com/)); docs DNS failure | Not found | Not found | Not found | Not found |
| Kraken Wallet | Yes, lists Solana ([page](https://www.kraken.com/wallet)) | Extension offered; method not found | Not found | Not found | Not found |
| Rabby | Site title "Ethereum and EVM" ([site](https://rabby.io/)); "EVM-only" not stated in docs | — | — | — | — |

Rabby: off this page, as the founder ruled. The docs only say "Ethereum and EVM"; Solana support is not documented.

## Protocols

- **Wallet Standard:** `@wallet-standard/app` 1.1.1, `@wallet-standard/base` 1.1.1, `@wallet-standard/features` 1.1.1, `@solana/wallet-standard-features` 1.5.0. These are the same versions niara-site pins. Source: [wallet-standard](https://github.com/anza-xyz/wallet-standard).
- **MWA:** `@solana-mobile/wallet-standard-mobile` 0.7.1 (Solana Mobile, Apache-2.0). The register options and the "Android Chrome only" limit were not found in the docs I could fetch (the docs page returned 404).
- **WalletConnect/Reown:**
  - Free "Starter" tier at $0: 500 MAUs for embedded wallets/SIWX, 2.5M RPC calls, cut off at the limit. Self-custodial MAUs are "within acceptable limits". Source: [pricing](https://reown.com/pricing). **No paid plan is needed now.**
  - The Solana RPC method names and the devnet chain id were **not found** in Reown's docs (the RPC reference returned 404).
  - Packages: `@walletconnect/universal-provider` 2.26.1 and `@reown/appkit-adapter-solana` 2.0.0.

## Ecosystem repos (gaps; not fixed here)

| Repo | Stack today | Wallet env var names | Solana wallets today | Gaps vs the 13 |
|---|---|---|---|---|
| niara-site | wagmi 3 + viem 2 (EIP-6963), `@walletconnect/ethereum-provider` 2.26.0 (EVM), Wallet Standard (versions above) | `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID`, `WALLETCONNECT_PROJECT_ID`, `WALLETCONNECT_ENABLED`, `WALLETCONNECT_SOURCES`, `WALLETCONNECT_TIMEOUT_MS` | Any Wallet Standard extension | No MWA, no Solana WalletConnect, no browse links, no Trezor/Ledger direct |
| niara-PMEs | wagmi 3 + viem 2 (`injected()`), web3.js 1.99.0 | none | Phantom only (`window.phantom.solana`) | Not Wallet Standard; no WalletConnect at all; no MWA; every other Solana wallet missing |
| niara-register | `@walletconnect/ethereum-provider` 2.26.0 (EVM), EIP-6963, web3.js | `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID`, `WALLETCONNECT_PROJECT_ID` | Phantom/`window.solana` only | Same as PMEs |

## Decision for /c/

Reuse niara-site's Wallet Standard stack and versions. Add MWA, WalletConnect (Solana) and the
documented browse links (Phantom, Solflare, Backpack, MetaMask). These are new to the ecosystem:
none of the three repos has them to copy from.
