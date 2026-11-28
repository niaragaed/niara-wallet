# Niara Wallet web app

Next.js 16 app for the `niara_wallet` program on **Solana devnet**. Testnet only: test tokens, no real value.

The production URL is https://wallet.niaraglobal.com. Locally it runs on http://localhost:3000. The program's config accepts only these two origins, so passkeys work on no other address (including Vercel preview URLs).

| Route | What it does |
|---|---|
| `/` | Onboarding: create a passkey, then the wallet and its test USDT account (through the relayer), then an optional payment key. A returning device signs in with its passkey. Once signed in: balances, address, payment keys, faucet and activity. |
| `/receive` | A static Solana Pay QR. **Charge** asks for an exact amount with a fresh reference, watches the chain and shows Paid with the explorer link. |
| `/pay` | Scan a QR, paste a `solana:` link or type a payment key. Review, confirm with the passkey, send through the relayer. |
| `/agents` | Add an agent by its public key, set its limits (per-payment max, daily cap, token, recipients, expiry), edit, revoke. |
| `/approve#a=…` | An agent's signed request for something over its limits. Shows exactly what happens and who asked; the owner approves it with the passkey. Copy and "Send via WhatsApp" forward the request. |
| `/settings` | Devices (passkeys) of the wallet: add one (a `/join` link for the new device), remove one. Approval policy: devices required and the daily single-device allowance for USDT and SOL, explained in plain words; protected by the current threshold. |
| `/setup` | Finishes a wallet created for 2 to 4 devices: add the other devices, type the daily single-device allowances, send `SetPolicy`. Until then the wallet is shown as a 1-device wallet. |
| `/join#w=<wallet>` | Opened on a new device: creates its passkey and shows a `/cosign` link for a device already on the wallet to approve adding it. |
| `/cosign#<request>` | Multi-device approval. Shows exactly what will happen and which devices already approved, re-checks every approval locally, then adds this device's passkey and either sends the transaction or hands the link (QR, copy, WhatsApp) to the next device. |
| `POST /api/relay` | Fee relayer (see below). |
| `POST /api/faucet` | 100 test USDT per wallet per UTC day. |

## Relayer

- Checks the RPC's genesis hash and refuses anything but devnet.
- Rebuilds the transaction with itself as fee payer. It accepts only:
  - `ComputeBudget`;
  - one secp256r1 precompile with 1 to 4 inline signatures (one per approving device);
  - `create_wallet` or `execute`;
  - ATA `CreateIdempotent` for a niara_wallet wallet.
- Only the relayer signs, and only as payer.
- Every transaction is simulated first; the relayer's own spend (fee plus rent) is bounded before sending.
- Rate limits are per IP and per wallet. New wallets are capped per IP per day.
- Rent-paying owner actions (payment key, agent) are capped at 3 per wallet per UTC day. That cap, and the faucet's once-per-day limit, live on-chain as 0-lamport "marker" transfers, so they survive restarts.

The relayer can't move funds. Every owner action is a passkey signature that the program checks. That signature commits to the chain tag, program, wallet, action, nonce and expiry, so the relayer can't change any of them.

Approval links use the format `/approve#a=<base64url(JSON)>`: the request is in the URL fragment, which no server sees. Links issued before as `/approve?a=…` are still read. The agent signs `niara-wallet:approval:v1 | wallet | agent | borsh(action) | expiresAt | note` with its own ed25519 key. An agent can ask only for a payment (token or SOL) or for a change to its own limits.

## Multi-device approval

At creation the user picks how many devices must approve protected actions and transfers above the daily allowance: 1 (preselected), 2, 3 or 4. With more than 1, the first passkey creates the wallet, then `/setup` guides adding the other devices through `/join` and asks for the daily single-device allowance per asset (typed by the user; no default). `SetPolicy` is sent last; until then the wallet is a 1-device wallet and the app says so. Settings changes both at any time.

The rule the app shows: "Up to X USDT per day with one device; above that, N devices." Protected actions always need N devices: adding or removing a device, adding or changing an agent, token delegation (`approve`) and policy changes. Revoking an agent or a delegate needs one. When N equals the number of devices the app warns that losing one device blocks protected actions, and recommends N below the device count (e.g. 2 of 3: phone, laptop and a security key). The program enforces all of this; the app only follows it.

When an action needs more devices, this device signs and shows an approval link `/cosign#<base64url(JSON)>`. The request is in the URL **fragment**, never the query, so no server sees it. It carries the wallet, the borsh-encoded action, nonce, expiry and the assertions so far. All devices sign the same payload. The next device decodes the link, checks every assertion locally (P-256 signature, challenge, origin, user verification, membership, no repeated device), signs, and sends all assertions in one transaction through the relayer. A link is valid for 30 minutes and only until any other owner action changes the wallet's nonce.

Transaction size: authenticatorData is not repeated, and clientDataJSON is sent in a compact form the program rebuilds. A 2-of-2 payment fits in every case measured, including Chrome's random extra clientDataJSON member and the recipient's token account created in the same transaction. With 3 or 4 approvals it fits only when the devices produce identical messages; otherwise the relayer refuses the transaction as too large.

To make one: `node app/scripts/approval-link.ts <agent.json> --wallet <w> --to <r> --usdt 8 --note "…"`.

## Environment variables (Vercel: Project → Settings → Environment Variables)

| Name | Kind | Required | Notes |
|---|---|---|---|
| `RELAYER_SECRET_KEY` | **secret** | yes | Fee payer key, as a JSON array or base58. Devnet only. Keep about 1 devnet SOL on it. |
| `FAUCET_SECRET_KEY` | **secret** | for the faucet | Holds test USDT and a little SOL. Never a mint authority. Fill it with `scripts/fund-faucet.ts`. |
| `SOLANA_RPC_URL` | **secret** | no | Server RPC for the relayer and faucet; may include an API key. Default: `https://api.devnet.solana.com`. |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | **secret** | no | Shared rate-limit counters. Vercel's Upstash integration sets `KV_REST_API_URL` and `KV_REST_API_TOKEN`, which work too. Without them, limits are per instance. The daily caps that cost SOL are on-chain and don't depend on this. |
| `NEXT_PUBLIC_SOLANA_RPC_URL` | public | no | Browser RPC. Must be a public endpoint. Default: `https://api.devnet.solana.com`. |
| `NEXT_PUBLIC_USDT_MINT` | public | no | Default `8iWQ7VxYrkUv471vEoZ664eLwDzWinPiCJpRvcTUA24y`, the Exchange's mock USDT (Token-2022, 6 decimals). |
| `NIARA_ALLOW_LOCAL_VALIDATOR` | test only | **never on Vercel** | Lets the relayer use a local validator, and only when `SOLANA_RPC_URL` is on 127.0.0.1. |

Vercel project settings:

- Root Directory: `app`.
- Keep "Include files outside the Root Directory" on. The app imports `../client` (the program client and its IDL).
- Framework: Next.js. Node 22 or later.

## Develop and test

```bash
npm ci
npm run dev                     # http://localhost:3000 (the port matters: it is in the program's config)
npm test                        # unit tests (relayer policy, approvals, Solana Pay, decoders, i18n)
npm run lint && npm run typecheck
```

End-to-end tests run in Chrome with a virtual WebAuthn authenticator. See [e2e/README.md](e2e/README.md); they can run against a local validator.

To fill the faucet, run this locally with a key that holds test USDT or is the mint authority:

```bash
node scripts/fund-faucet.ts <source-keypair.json> --faucet <FAUCET public key> --usdt 1000 --sol 0.2 [--mint] --dry-run
```

Drop `--dry-run` to send.
