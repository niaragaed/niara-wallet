# Security policy

Niara Wallet runs on **Solana devnet only** today, with test stablecoins that have no value. It has
**not been audited**. Do not use it with real funds. What has to change before mainnet is listed
in [docs/pre-mainnet-checklist.md](docs/pre-mainnet-checklist.md).

## Reporting a vulnerability

Report it privately through GitHub's private vulnerability reporting:
**[Security → Report a vulnerability](https://github.com/niaragaed/niara-wallet/security/advisories/new)**
in this repository. Please do not open a public issue or pull request for a vulnerability, and
do not post it elsewhere before it is fixed.

Include what you can of:

- the component (program, web app or MCP connector) and the commit or URL you tested;
- what an attacker can do, and what they need first (a key, a link, access to a store);
- steps to reproduce, on devnet or a local validator;
- a suggested fix, if you have one.

The follow-up happens in that private advisory.

## Scope

In scope:

- **The program** (`programs/niara_wallet`, deployed on devnet at
  `62hYjowYhyhzWNTxMeoNi4fzABn6LaS3qvGeCfitXYSA`): passkey (WebAuthn / secp256r1) verification,
  the owner actions, the approval threshold and daily allowances, agent limits, payment aliases,
  on-chain charges and charges session keys.
- **The charge currency allowlist** (`app/src/lib/currencies.ts`): one list per cluster, the only
  way a token becomes chargeable. It replaces the old "charges only in USDT" rule. A charge, a
  `/api/pay` transaction, a send through `/api/rpc` or a `/c/` page in a token outside the list,
  a token program other than the mint account's owner, or an amount above the currency's limit,
  is a finding. The mainnet entries are data only, each copied from the issuer's page cited next
  to it; a mainnet mint used on devnet is a finding too.
- **The web app** (`app/`, served at https://wallet.niaraglobal.com on devnet): the relayer
  (`/api/relay`), `/api/pay`, the RPC proxy, the charge list (on-chain charges; the store keeps labels),
  approval and multi-device links, short links, and what the pages show before a passkey signs.
- **The MCP connector** (`mcp/`, `niara-agent`): the agent key, `pay`, `create_charge`,
  `check_payment` and the approval links it produces.

Out of scope:

- anything that needs a compromised device, passkey provider or operating system;
- the devnet test tokens and the faucet having no value (they are devnet test assets by design);
- denial of service by volume against the public devnet RPC or the hosting provider;
- findings in third-party services (Solana devnet, Upstash, Vercel) themselves: report those to
  their owners.

Please test only on devnet or a local validator, only with wallets and keys you created, and
never against other people's wallets or charges.
