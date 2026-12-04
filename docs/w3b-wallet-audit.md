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
| MetaMask | Yes, Wallet Standard ([docs](https://docs.metamask.com/metamask-connect/solana.md)) | Wallet Standard extension ([platforms](https://docs.metamask.com/metamask-connect/supported-platforms.md)) | In-app browser `https://link.metamask.io/dapp/{url}` ([platforms](https://docs.metamask.com/metamask-connect/supported-platforms.md)). No WalletConnect on Solana ([Reown install](https://docs.reown.com/appkit/react/core/installation.md)) | **Mainnet only; devnet not testable** (conflict, see note) | Ledger Solana accounts not supported ([help](https://support.metamask.com/configure/networks/navigating-solana)) |
| Phantom | Yes ([overview](https://docs.phantom.com/wallet-sdks-overview)) | Wallet Standard ([docs](https://docs.phantom.com/developer-powertools/wallet-standard)) | MWA on Android Chrome ([Solana Mobile](https://docs.solanamobile.com/get-started/web/apps.md)); browse `https://phantom.com/ul/browse/<url>?ref=<ref>` ([docs](https://docs.phantom.com/phantom-deeplinks/other-methods/browse)) | Devnet via Testnet Mode ([docs](https://docs.phantom.com/developer-powertools/testnet-mode)) | Ledger yes ([FAQ](https://docs.phantom.com/resources/faq)); Trezor not found |
| Solflare | Yes ([overview](https://docs.solflare.com/solflare/overview.md)) | Wallet adapter / SDK ([adapter](https://docs.solflare.com/solflare/technical/integrate-solflare/using-the-solana-wallet-adapter.md)) | MWA on Android Chrome ([Solana Mobile](https://docs.solanamobile.com/get-started/web/apps.md)); browse `https://solflare.com/ul/v1/browse/<url>?ref=<ref>` ([docs](https://docs.solflare.com/solflare/technical/deeplinks/other-methods/browse.md)) | Not found | Ledger USB (extension), Bluetooth (mobile), blind signing needed ([docs](https://docs.solflare.com/solflare/onboarding/web-app-and-extensions/import-your-ledger-device.md)) |
| Backpack | Implied ([connect](https://docs.backpack.app/deeplinks/provider-methods/connect.md)) | Not found | Browse `https://backpack.app/ul/v1/browse/<url>?ref=<ref>` ([docs](https://docs.backpack.app/deeplinks/other-methods/browse.md)) | Not found | Not found |
| Ledger | Through Phantom ([FAQ](https://docs.phantom.com/resources/faq)) and Solflare ([docs](https://docs.solflare.com/solflare/onboarding/web-app-and-extensions/import-your-ledger-device.md)) | Direct USB needs WebHID: Chromium desktop only here ([requirements](https://developers.ledger.com/docs/ledger-wallet-provider/requirements)) | **Mobile browsers not supported** (no WebHID/Web Bluetooth) ([requirements](https://developers.ledger.com/docs/ledger-wallet-provider/requirements)); use Solflare mobile (Bluetooth) | Through the software wallet | Blind signing for SPL (Solflare docs) |
| Trezor | Yes, Connect Solana methods ([solanaSignTransaction](https://connect.trezor.io/9/methods/solana/solanaSignTransaction/)) | Trezor Connect popup/iframe ([Connect 9](https://connect.trezor.io/9/)); **Connect 9 support ends 2026-12-31, use Connect 10** | Connect Mobile deep-links into Suite ([Connect 9](https://connect.trezor.io/9/)) | `isDevnet` flag on solanaSignTransaction | Model list: 404 |
| Tangem | Yes, via WalletConnect: "available for Solana and supported EVM networks" ([help](https://tangem.com/en/help-center/dapps-ai-agents/dapps-walletconnect/)) | WalletConnect QR | WalletConnect, pick Tangem | Not found: devnet untestable until a real test | NFC card is the signer |
| OKX Wallet (**unverified by official docs; only a real device proves it**; reached via Wallet Standard and WalletConnect, no wallet-specific code) | Marketing only ([site](https://web3.okx.com/)); dev docs 404 | Not found | WalletConnect (marketing FAQ) | Not found | Not found |
| Coinbase Wallet (**unverified by official docs; only a real device proves it**; reached via Wallet Standard and WalletConnect, no wallet-specific code) | Not found (403) | Not found | Not found | Not found | Not found |
| Binance Wallet (**unverified by official docs; only a real device proves it**; reached via Wallet Standard and WalletConnect, no wallet-specific code) | Not found ([about](https://web3.binance.com/en/about)) | Not found | Not found | Not found | Not found |
| Trust Wallet (**unverified by official docs; only a real device proves it**; reached via Wallet Standard and WalletConnect, no wallet-specific code) | Marketing only ([site](https://trustwallet.com/)); docs DNS failure | Not found | Not found | Not found | Not found |
| Kraken Wallet | Yes: "dApps EVM e Solana ... através do WalletConnect" ([support](https://support.kraken.com/hc/en-us/articles/connect-to-dapps-using-walletconnect)) | WalletConnect QR, scanned in the app | WalletConnect (the page documents QR only) | Not found | Not found |
| Rabby | Site title "Ethereum and EVM" ([site](https://rabby.io/)); "EVM-only" not stated in docs | — | — | — | — |

Rabby: off this page, as the founder ruled. The docs only say "Ethereum and EVM"; Solana support is not documented.

## Corrections after founder review (2026-12-04)

- **MWA** ([Solana Mobile, Browser Compatibility](https://docs.solanamobile.com/get-started/web/apps.md)): "Android - Chrome ✅ Primary Android browser; also works with Chrome PWAs."; "Firefox, Opera, Brave, etc. do not support MWA."; "MWA is not available on any iOS browser." Phantom, Solflare and Seed Vault are listed for Mobile Web.
- **Ledger** ([requirements, Browser support](https://developers.ledger.com/docs/ledger-wallet-provider/requirements)): "Mobile: Not supported (Web HID and Web Bluetooth APIs are not available)".
- **Phantom browse:** the founder cited `phantom.app`. The official page ([browse](https://docs.phantom.com/phantom-deeplinks/other-methods/browse)) prints only phantom.com: the format line is `https://phantom.com/ul/browse/<url>?ref=<ref>`, and the example is `https://phantom.com/ul/browse/https%3A%2F%2Fmagiceden.io%2Fitem-details%2F8yjN8iRuoiYiKW487cnW9vn6mLBR5E8aCNKsBRmTP9vN?ref=https%3A%2F%2Fmagiceden.io`. phantom.app does not appear on the page. The page uses phantom.com, so we use it too.
- **MetaMask conflict:**
  - [Developer docs](https://docs.metamask.com/metamask-connect/solana.md), section "Which Solana networks does MetaMask Connect support?": "Devnet and testnet are supported only in the MetaMask browser extension; on mobile, only mainnet is supported. You can configure custom RPC URLs for each network using the `api.supportedNetworks` option in `createSolanaClient`." That is MetaMask's own SDK, not the wallet's settings.
  - [Help center](https://support.metamask.com/configure/networks/navigating-solana), section "Finding your Solana address": "Solana accounts use Infura as the RPC provider." "There is no way currently to navigate Solana with a custom RPC URL."
  - The two disagree, so the page shows MetaMask as **"works on mainnet; cannot be tested on devnet"** until a real test proves otherwise.
  - Reown also states "MetaMask does not currently support WalletConnect connections on Solana" ([install](https://docs.reown.com/appkit/react/core/installation.md)).
- **CAIP-2** ([Solana namespace](https://namespaces.chainagnostic.org/solana/caip2), Draft): the reference is `truncate(genesisHash, 32)`. The test cases list Devnet `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1`, Mainnet `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` and Testnet `solana:4uhcVJyU9pJkvQyS88uRDiswHXSCkY3z`.
- **WalletConnect:**
  - Package: Reown's official Solana adapter `@reown/appkit-adapter-solana` 1.8.19, matching the `@reown/appkit` 1.8.19 pinned in niara-site. Publisher reown-npm-org, repo reown-com/appkit, published 2026-03-04.
  - Networks: `solana` / `solanaDevnet` from `@reown/appkit/networks` ([install](https://docs.reown.com/appkit/react/core/installation.md)).
  - Env var: `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID`, the same name as niara-site.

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
