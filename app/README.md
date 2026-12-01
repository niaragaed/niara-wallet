# Niara Wallet web app

Next.js 16 app for the `niara_wallet` program on **Solana devnet**. Testnet only: test tokens, no real value.

The production URL is https://wallet.niaraglobal.com. Locally it runs on http://localhost:3000. The program's config accepts only these two origins, so passkeys work on no other address (including Vercel preview URLs).

| Route | What it does |
|---|---|
| `/` | Onboarding: create a passkey, then the wallet and its test USDT account (through the relayer), then an optional payment key. A returning device signs in with its passkey. Once signed in: balances, address, payment keys, faucet and activity. |
| `/receive` | A static Solana Pay QR (transfer request; Phantom users should use a Charge). **Charge** asks for an exact amount with a fresh reference, watches the chain and shows Paid with the explorer link. A USDT charge shows a **transaction request** QR by default (built by `/api/pay`), with a second tab "Other wallets (transfer link)". |
| `/pay` | Scan a QR, paste a `solana:` link or type a payment key. Review, confirm with the passkey, send through the relayer. Transaction requests are accepted only from this app's own `/api/pay` (wallet.niaraglobal.com): their parameters are read and paid the normal way. |
| `/contacts` | The owner's contacts: a name (at most 32 characters, no personal documents) and a Solana address or payment key, stored in Upstash keyed by wallet (`/api/charges/contacts`), readable only inside the charges session, and signed by the owner (session key or passkey); the browser shows only contacts whose signature verifies (`src/lib/contacts.ts`). Pay can pick a contact; a payment-key contact is resolved again first, and if it now points to another address than when it was saved (or to none), payment is blocked. The full address is always shown before sending. |
| `/agents` | Add an agent by its public key, set its limits (per-payment max, daily cap, token, recipients, expiry), edit, revoke. |
| `/approve#a=…` | An agent's signed request for something over its limits. Shows exactly what happens and who asked; the owner approves it with the passkey. Copy and "Send via WhatsApp" forward the request. |
| `/settings` | Devices (passkeys) of the wallet: add one (a `/join` link for the new device), remove one. Approval policy: devices required and the daily single-device allowance for USDT and SOL, explained in plain words; protected by the current threshold. |
| `/setup` | Finishes a wallet created for 2 to 4 devices: add the other devices, type the daily single-device allowances, send `SetPolicy`. Until then the wallet is shown as a 1-device wallet. |
| `/join#w=<wallet>` | Opened on a new device: creates its passkey and shows a `/cosign` link for a device already on the wallet to approve adding it. |
| `/cosign#<request>` | Multi-device approval. Shows exactly what will happen and which devices already approved, re-checks every approval locally, then adds this device's passkey and either sends the transaction or hands the link (QR, copy, WhatsApp) to the next device. |
| `/a/<id>` | A short link (8 characters) for an `/approve` or `/cosign` link: redirects to the full link while it is valid (at most 30 minutes), else says it expired. |
| `POST /api/relay` | Fee relayer (see below). |
| `GET/POST /api/pay` | Solana Pay transaction request for a test-USDT charge (see below). |
| `POST /api/faucet` | 100 test USDT per wallet per UTC day. |

## Payment keys: anti-phishing warnings

The program accepts any payment key of 3 to 32 characters from `a-z 0-9 . _ -`; an on-chain rule against lookalikes is planned for phase 2 (see [docs/pre-mainnet-checklist.md](../docs/pre-mainnet-checklist.md)). Until then the app warns, without blocking, when a payment key is registered (onboarding) or resolved (Pay, `/approve`, `/cosign`, the Agents allowlist), if it ends like a domain or a name-service name (`.sol`, `.eth`, `.com`, `.bnb`, `.com.br` and similar) or matches a reserved name: banks and payment brands in Brazil, wallets and exchanges, Niara's names, and staff words such as `admin`, `support` and `suporte`. The list is kept in one file, `src/lib/alias-warning.ts`. The Pay confirmation always shows the full recipient address next to the payment key.

## Relayer

- Checks the RPC's genesis hash and refuses anything but devnet.
- Rebuilds the transaction with itself as fee payer. It accepts only:
  - `ComputeBudget`;
  - one secp256r1 precompile with 1 to 4 inline signatures (one per approving device);
  - `create_wallet` or `execute`;
  - ATA `CreateIdempotent` for a niara_wallet wallet.
- Only the relayer signs, and only as payer.
- Every transaction is simulated first; the relayer's own spend (fee plus rent) is bounded before sending.
- Rate limits are per IP and per wallet, in Upstash (shared by every instance; required in production). New wallets are capped per IP per day.
- One rent-paying request per wallet at a time, across instances: a lock in Upstash (`SET NX EX 60`, released by its holder).
- Rent-paying owner actions (payment key, agent) are capped at 3 per wallet per UTC day. That cap, and the faucet's once-per-day limit, live on-chain as 0-lamport "marker" transfers, so they survive restarts.

The relayer can't move funds. Every owner action is a passkey signature that the program checks. That signature commits to the chain tag, program, wallet, action, nonce and expiry, so the relayer can't change any of them.

Approval links use the format `/approve#a=<base64url(JSON)>`: the request is in the URL fragment, which no server sees. Links issued before as `/approve?a=…` are still read. The agent signs `niara-wallet:approval:v1 | wallet | agent | borsh(action) | expiresAt | note` with its own ed25519 key. An agent can ask only for a payment (token or SOL) or for a change to its own limits.

What `/approve` shows is read back from the bytes the passkey will sign (`src/lib/approval-view.ts`), not from the link's JSON: the action is encoded to borsh and decoded again, and the page recomputes the challenge (`executePayloadHash`) with the wallet's current nonce, the request's expiry and the chain tag read from the program's config. It shows the paying wallet, the full mint address, every amount with its own mint's on-chain decimals (each mint of a limits change separately), the recipient, the reference, the nonce, the signature's expiry, the chain tag and the challenge. **Approve stays off** when the decoded action is not the proposal (or not an action an agent may ask for), or when a transfer's signed decimals differ from its mint's on-chain decimals. The passkey then signs exactly those shown values: if the wallet's nonce moved or the expiry is near, nothing is signed and the page rebuilds the request for a second review. The agent's note is labelled "Text written by the agent, not verified".

## Transaction requests for charges (`/api/pay`)

Phantom mobile cannot build transfers of the Token-2022 test USDT from a transfer request ("insufficient SOL" with SOL in the wallet). A USDT charge therefore defaults to a [transaction request](https://docs.solanapay.com/spec#specification-transaction-request):

```
solana:<url-encoded https://wallet.niaraglobal.com/api/pay?recipient=<wallet>&amount=<decimal>&spl-token=<test USDT>&reference=<key>&label=&message=>
```

- `GET` returns `{ label, icon }`. `POST { account }` returns `{ transaction, message }`: an unsigned legacy transaction whose fee payer and only signer is `account`. It holds an Associated Token Account `CreateIdempotent` for the recipient wallet, then `transfer_checked` (Token-2022, mint program read on-chain) of the exact amount, from the payer's token account, with the reference appended as a read-only non-signer key. There is no memo; the response `message` (the optional Solana Pay field) reads "Paying <amount> USDT to Niara Wallet", followed by the charge message or label if there is one.
- Every parameter is checked by the server: the recipient must be an existing niara_wallet Wallet PDA, the mint the test USDT, the amount above 0 and at most 10,000 with 6 decimals, exactly one valid reference; `account` must be an on-curve key holding enough test USDT.
- Stateless, open CORS (`GET`, `POST`, `OPTIONS`), rate limited per IP and per recipient. The relayer never pays: the payer pays the fee (and the recipient token account's rent if it does not exist yet).

### Security and limitations: duplicate payments

Before building a transaction, `POST /api/pay` asks the configured RPC for the newest 20 signatures on the charge `reference` (`getSignaturesForAddress`, `confirmed`) and applies the shared paid rule (`src/lib/payment-proof.ts`): a successful transaction that lists the reference **and** credits exactly the charged amount of test USDT to the recipient's token account. If one exists the endpoint answers `409 { "error": "This charge has already been paid." }` and builds nothing. A transaction that only lists the reference, or pays another amount, mint or account, is "reference used, payment not valid": it does not count, and the charge stays payable. A charge its owner revoked answers `410` ("Charge cancelled"). If the RPC or the charge list cannot answer it answers `503` and builds nothing (fail closed).

This guard runs **when the transaction is built**, not when it lands. Two wallets that fetch the transaction and confirm within a few seconds of each other can still both pay, and a wallet that already holds a built transaction can still send it. A full fix needs an on-chain charge account that the transfer program checks and closes atomically (post-hackathon). Until then the MCP `check_payment` tool lists every payment that credited the wallet and says plainly when a charge was paid more than once, with the total received.

The Niara app applies the same rule in the browser, through the `/api/rpc` proxy: **Pay** (a pasted or scanned Solana Pay link with a reference) and **/approve** (an agent's request) look the reference up before offering to pay. If a valid payment exists (the same rule as above), the button is off and the page says "Payment already made" ("Pagamento já efetuado") with the transaction link; if the lookup fails, the button stays off (fail closed). After an approval, the server marks the reference in the same Upstash store as the short links, so `/a/<id>` can answer "already paid" without an RPC call. The marker is only a cache, written after the server itself found the payment on-chain.

**What this cannot do.** The plain **transfer link** (the second tab, "Other wallets") is built by the payer's own wallet and never calls Niara, so a paid or revoked charge **cannot be blocked on that path**: that wallet will happily build and send another transfer. A payment that lands after the owner revoked the charge shows as "Paid after revocation" on the Charges screen, so the owner can refund it. Only the payer-facing pages above and `/api/pay` check the reference; `check_payment` still reports a charge that was paid more than once. Old approval links that carry no reference cannot be checked either; the page says so.

The static Receive QR has no amount, which a transaction request cannot express, so it stays a transfer request with the note "Phantom: use a Charge".

## Multi-device approval

At creation the user picks how many devices must approve protected actions and transfers above the daily allowance: 1 (preselected), 2, 3 or 4. With more than 1, the first passkey creates the wallet, then `/setup` guides adding the other devices through `/join` and asks for the daily single-device allowance per asset (typed by the user; no default). `SetPolicy` is sent last; until then the wallet is a 1-device wallet and the app says so. Settings changes both at any time.

The rule the app shows: "Up to X USDT per day with one device; above that, N devices." Protected actions always need N devices: adding or removing a device, adding or changing an agent, token delegation (`approve`) and policy changes. Revoking an agent or a delegate needs one. When N equals the number of devices the app warns that losing one device blocks protected actions, and recommends N below the device count (e.g. 2 of 3: phone, laptop and a security key). The program enforces all of this; the app only follows it.

When an action needs more devices, this device signs and shows an approval link `/cosign#<base64url(JSON)>`. The request is in the URL **fragment**, never the query, so no server sees it. It carries the wallet, the borsh-encoded action, nonce, expiry and the assertions so far. All devices sign the same payload. The next device decodes the link, checks every assertion locally (P-256 signature, challenge, origin, user verification, membership, no repeated device), signs, and sends all assertions in one transaction through the relayer. A link is valid for 30 minutes and only until any other owner action changes the wallet's nonce.

Transaction size: authenticatorData is not repeated, and clientDataJSON is sent in a compact form the program rebuilds. A 2-of-2 payment fits in every case measured, including Chrome's random extra clientDataJSON member and the recipient's token account created in the same transaction. With 3 or 4 approvals it fits only when the devices produce identical messages; otherwise the relayer refuses the transaction as too large.

## Short links (`/api/short`, `/a/<id>`)

An agent's approval link is about 560 characters, and a multi-device link longer. `POST /api/short { link }` takes an `/approve#a=…` or `/cosign#…` link and returns `{ url: "<origin>/a/<id>", expiresAt }`; `GET /a/<id>` answers with a 302 to the full link.

- The server checks the request the way its page will (for an approval, the agent's ed25519 signature and expiry; for a multi-device link, its shape and expiry) and refuses any other link.
- It stores the request in Upstash under a random 8-character base62 id, until the request expires and at most 30 minutes. In production without Upstash it refuses (503); only development and the local-validator tests keep them in memory.
- 30 requests per IP per 10 minutes.
- The short link authorizes nothing: the page it opens decodes and verifies the same signed request as before, and the program checks it again. Unlike the full link, the request is stored on the server for that time.
- The multi-device panels and the approve share box show the short link when the server makes one, else the full link. Pasting a short link in Setup works too.

To make one: `node app/scripts/approval-link.ts <agent.json> --wallet <w> --to <r> --usdt 8 --note "…"`.

## Browser RPC proxy (`/api/rpc`)

The browser never calls an RPC node: its chain reads go to the same-origin `POST /api/rpc`, which forwards to `SOLANA_RPC_URL` (so the CSP `connect-src` is `'self'` and there is no WebSocket; transaction confirmation polls `getSignatureStatuses`). Accepted JSON-RPC methods: `getAccountInfo`, `getMultipleAccounts`, `getMinimumBalanceForRentExemption`, `getProgramAccounts` (only the niara_wallet program, always filtered), `getSignaturesForAddress` (limit 1 to 25), `getTransaction`, `getSignatureStatuses`, `getBlockHeight`. Anything else (including `sendTransaction`) is refused with 403, batches with 400, bodies over 4 KB with 413. Limit: 240 requests per IP per minute (shared through Upstash when it is configured, per instance otherwise).

## Environment variables (Vercel: Project → Settings → Environment Variables)

| Name | Kind | Required | Notes |
|---|---|---|---|
| `RELAYER_SECRET_KEY` | **secret** | yes | Fee payer key, as a JSON array or base58. Devnet only. Keep about 1 devnet SOL on it. |
| `FAUCET_SECRET_KEY` | **secret** | for the faucet | Holds test USDT and a little SOL. Never a mint authority. Fill it with `scripts/fund-faucet.ts`. |
| `SOLANA_RPC_URL` | **secret** | **yes in production** | The only RPC URL of the app: relayer, faucet, `/api/pay` and the `/api/rpc` proxy the browser uses. A private endpoint (it may include an API key). Never `NEXT_PUBLIC_*`. Only when it is missing does the server fall back to `https://api.devnet.solana.com`, whose per-method rate limit returns 429. 429/5xx are retried with exponential backoff and jitter. |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | **secret** | **yes in production** | Shared rate-limit counters, the short-link and charge stores, and the relayer's per-wallet lock. Vercel's Upstash integration sets `KV_REST_API_URL` and `KV_REST_API_TOKEN`, which work too. In production (`NODE_ENV=production`) without them every rate-limited route (`/api/relay`, `/api/faucet`, `/api/pay`, `/api/rpc`, `/api/short`, `/api/short/used`, `/api/charges/*`) and `/c`, `/a` answer 503: nothing falls back to one instance's memory. Only `next dev` and the local-validator e2e setup (`NIARA_ALLOW_LOCAL_VALIDATOR=1` with a 127.0.0.1 RPC) use memory. |
| `NEXT_PUBLIC_USDT_MINT` | public | no | Default `8iWQ7VxYrkUv471vEoZ664eLwDzWinPiCJpRvcTUA24y`, the Exchange's mock USDT (Token-2022, 6 decimals). |
| `NIARA_ALLOW_LOCAL_VALIDATOR` | test only | **never on Vercel** | Lets the relayer use a local validator, and only when `SOLANA_RPC_URL` is on 127.0.0.1. |

Vercel project settings:

- Root Directory: `app`.
- Keep "Include files outside the Root Directory" on. The app imports `../client` (the program client and its IDL).
- Framework: Next.js. Node 22 or later.

## Develop and test

`npm run test:integration` runs `test/integration/` against a fresh local validator (the `/api/pay` transaction is built, simulated and sent for the Token-2022 test USDT).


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
