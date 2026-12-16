# Niara Wallet web app

Next.js 16 app for the `niara_wallet` program on **Solana devnet**. Testnet only: test tokens, no real value.

The production URL is https://wallet.niaraglobal.com. Locally it runs on http://localhost:3000. The program's config accepts only these two origins, so passkeys work on no other address (including Vercel preview URLs).

| Route | What it does |
|---|---|
| `/` | Onboarding: create a passkey, then the wallet and its test USDT account (through the relayer), then an optional payment key. A returning device signs in with its passkey. Once signed in: a balance for each charge currency (amounts as `US$ 1,234.50 USDC` in English, `US$ 1.234,50 USDC` in Portuguese; `€` and `R$` likewise), SOL, address, payment keys, the faucet (pick a test token) and activity. |
| `/receive` | **Receive any amount**: the address QR (a transfer request with no amount and no reference). What arrives that way is a **deposit, not a charge**. **Charge** asks for an exact amount in one charge currency, picked with USDT and USDC first and EURC and BRS under "Other currencies" (devnet test tokens): it is created **on-chain** (`create_charge` signed by this device's charges session key, or one passkey tap to open the session), shows its **transaction request** QR (built by `/api/pay`) and its `/c/<reference>` link, and shows Paid or Revoked from the chain. There is no transfer link for a charge. |
| `/charges` | The owner's charges. Each row's amount, token and state (Open, Paid, Revoked) come from the chain; the label and message come from the list and are shown only when they match the label hash on-chain. Revoke closes an open charge on-chain (session key, or one passkey tap); Remove hides a closed or old charge from the list. A charge from before charges moved on-chain shows "Old charge: create it again". |
| `/pay` | Scan a QR, paste a `solana:` link or type a payment key. Review, confirm with the passkey, send through the relayer. Transaction requests are accepted only from this app's own `/api/pay` (wallet.niaraglobal.com). A Niara charge is read from the chain: an open one matching the link is paid with `PayCharge` (which closes it), a paid, revoked or old one is refused. |
| `/contacts` | Redirects to Pay's contacts section (`/pay?tab=contacts`, W7). The contacts live inside Pay: a list with favourites (star) first, then alphabetical in the user's language ignoring case and accents (`sortContacts`); each row has the name, the star, "Pay" (pre-fills the transfer in the chosen currency) and remove (with confirmation); "Add contact" on the same screen. A name (at most 32 characters, no personal documents) and a Solana address or payment key, **end-to-end encrypted** on the owner's devices (see "Contacts, activity and receipts" and `docs/contacts-e2e-design.md`). A payment-key contact is resolved again before paying, and if it now points to another address than when it was saved (or to none), payment is blocked. The full address is always shown before sending. |
| `/agents` | Add an agent by its public key, set its limits (per-payment max, daily cap, token, recipients, expiry), edit, revoke. |
| `/approve#a=…` | An agent's signed request for something over its limits. Shows exactly what happens and who asked; the owner approves it with the passkey. Copy and "Send via WhatsApp" forward the request. |
| `/settings` | Devices (passkeys) of the wallet: add one (a `/join` link for the new device), remove one; the removed devices, read from the on-chain device history (`["device_history", wallet]`), with when they were added and removed. Approval policy: devices required and the daily single-device allowance for USDT and SOL, explained in plain words; protected by the current threshold. A link to the trading allowance (`/allowance`). After a device removal is confirmed, the browser asks the exchange engine to re-check the wallet's passkeys (`NEXT_PUBLIC_ENGINE_URL`, best effort). |
| `/allowance` | **Trading allowance** ("Allowance de negociação", E4b): per token, the amount the Niara Exchange's settlement vault authority (the cluster's compiled allowlist entry; devnet `84kn8Yg…uu8U`) may settle from the wallet, through `ApproveDelegation`. Amount chosen by the user (decimals from the mint), 7 days by default, 30 at most; needs the threshold. Shows, before signing, "the Exchange can settle any amount up to the amount granted, at any price, until the program checks each signed order" (PT: "a Exchange pode liquidar qualquer quantia até o valor concedido, a qualquer preço, até o programa conferir cada ordem assinada") and that the allowance is outside the daily allowance and every agent's limits (DL3). A renewal banner (here and on Home) from 48 hours before the expiry; renewing is the same grant again. Revoke with one device; "End it now" after the expiry. Delegations to any other authority are listed too. |
| `/sign` | **Sign for the Niara Exchange** (E4b, W5; W1/W2/W8; TESTNET ONLY): the wallet's passkey signs one order intent or cancellation for `https://niaraglobal.com` (exact origin only), with this device's passkey or with a passkey on another device. Protocol version 2, for the site: [`/sign` protocol](#sign-protocol-for-niaraglobalcom-version-2). Refuses to run in a frame; sends `Cross-Origin-Opener-Policy: unsafe-none` so the opener is kept. |
| `/setup` | Finishes a wallet created for 2 to 4 devices: add the other devices, type the daily single-device allowances, send `SetPolicy`. Until then the wallet is shown as a 1-device wallet. |
| `/join#w=<wallet>` | Opened on a new device: creates its passkey and shows a `/cosign` link for a device already on the wallet to approve adding it. |
| `/cosign#<request>` | Multi-device approval. Shows exactly what will happen and which devices already approved, re-checks every approval locally, then adds this device's passkey and either sends the transaction or hands the link (QR, copy, WhatsApp) to the next device. |
| `/a/<id>` | A short link (8 characters) for an `/approve` or `/cosign` link: redirects to the full link while it is valid (at most 30 minutes), else says it expired. |
| `POST /api/relay` | Fee relayer (see below). |
| `GET/POST /api/pay` | Solana Pay transaction request for an on-chain test-USDT charge: builds `pay_charge` (see below). |
| `POST /api/faucet` | `{ wallet, currency? }`: 100 of one devnet test token of the charge allowlist (USDT by default; USDC, EURC, BRS), once per wallet per token per UTC day; 5 requests per IP per hour across all tokens. |

## `/sign` protocol for niaraglobal.com (version 2)

What the Niara Exchange site (E4c) implements to get a passkey signature from the wallet. TESTNET
ONLY. The source of truth is `src/lib/sign-request.ts`; the text rules are the engine's
`webauthn-intent-spec.md` (`src/lib/exchange-sign.ts`).

**Origin.** Only `https://niaraglobal.com` may ask, exact match (no `www`: it answers 308 to the
apex; no other subdomain, port or `http`). Version 2 (W5) removed `https://www.niaraglobal.com`.

**Popup (preferred).** The site opens `https://wallet.niaraglobal.com/sign` with `window.open`
(without `noopener`).
1. The wallet posts `{ type: "niara-sign:ready", version: 2 }` to its opener, at most once a
   second for 60 s. The site must check `event.origin === "https://wallet.niaraglobal.com"`,
   `event.source === popup` and `version === 2`.
2. The site answers once, with `popup.postMessage(request, "https://wallet.niaraglobal.com")`:

   ```json
   { "type": "niara-sign:request", "kind": "intent", "text": "<exact text>", "nonce": "<site nonce>", "wallet": "<base58 address>" }
   ```

   Exactly these five members. `kind` is `"intent"` or `"cancel"`. `text` is 1 to 4,096 UTF-16
   units. `nonce` matches `[A-Za-z0-9_-]{8,128}` and is echoed in the result. `wallet` (new and
   required in version 2) is the canonical base58 address of the wallet that must sign, the same
   as the text's `Wallet:` line. The wallet accepts only the first request from its opener.
3. The wallet answers with `postMessage(result, "https://niaraglobal.com")`, never `"*"`.

**Redirect (when popups are blocked).** Navigate to
`https://wallet.niaraglobal.com/sign#kind=<intent|cancel>&text=<base64url of the UTF-8 text>&nonce=<nonce>&wallet=<base58>&return_url=<url>`.
`return_url` must be `https` on the allowed origin, with no credentials. The answer comes back as
`<return_url>#niara_sign=<base64url of the JSON result>`. Everything travels in fragments, so
no server sees it. A `return_url` off the allowlist gets no answer at all.

**Result.**

```json
{ "type": "niara-sign:result", "nonce": "<site nonce>", "ok": true, "kind": "intent", "wallet": "<base58>",
  "signature": { "scheme": "webauthn", "publicKey": "…", "authenticatorData": "…", "clientDataJSON": "…", "signature": "…" } }
{ "type": "niara-sign:result", "nonce": "<site nonce>", "ok": false, "error": "<error>" }
```

`signature` is exactly those five members, each unpadded base64url. `publicKey` is the 33-byte
compressed P-256 key of the device that signed. `signature` is r‖s (64 bytes, low-S). The
challenge is SHA-256(`niara-exchange:<kind>:v1` ‖ u32_le(len) ‖ text), with UV required.
`publicKey` is any active device of `wallet`, not necessarily the one the site saw last; the
engine checks it against the wallet's on-chain passkeys, as for any order.

**Errors.**

| `error` | Meaning |
|---|---|
| `invalid_request` | The request's form: members, `kind`, `nonce`, or `wallet` missing, not a canonical base58 address, or not the wallet the text names |
| `invalid_text` | The text does not parse under the engine's spec or does not rebuild to the same bytes (Solana devnet, the devnet exchange program) |
| `wrong_wallet` | This device holds another wallet |
| `device_removed` | This device's passkey is no longer on the wallet |
| `unknown_device` | The passkey from another device is not an active device of `wallet` on-chain |
| `cancelled` | The user rejected |
| `failed` | The passkey's answer did not check out (wrong challenge, origin, rpId, flags or signature) |

Version 1's `no_wallet` is gone: a device with no wallet can still sign with another device.

**Which passkey signs.** The screen shows a PT/EN summary and the exact text.
- This device holds `wallet`: "Sign with this device's passkey" (first choice) asks for this
  device's credential under its own rpId. The device must still be on the wallet.
- "Usar passkey de outro aparelho / Use a passkey on another device" (always offered, the only
  choice when this device has no wallet) asks with `allowCredentials: []`. The wallet's passkeys
  are discoverable (`residentKey: "required"`), so the browser offers its cross-device prompt (a
  QR code for a phone, or nearby devices) as well as local passkeys. It tries this device's rpId
  first, then each rpId the program config accepts on the wallet's origin. Before anything is
  returned, the wallet reads `wallet` on-chain: SHA-256 of the returned credential id must be the
  credential id hash of one of its passkeys, and the signature must verify under that passkey's
  on-chain public key. Otherwise the answer is `unknown_device` or `failed`.

The screen warns, but never blocks, when the token spent has no trading allowance that outlives
the order.

## Payment keys: anti-phishing warnings

The program accepts any payment key of 3 to 32 characters from `a-z 0-9 . _ -`; an on-chain rule against lookalikes is planned for phase 2 (see [docs/pre-mainnet-checklist.md](../docs/pre-mainnet-checklist.md)). Until then the app warns, without blocking, when a payment key is registered (onboarding) or resolved (Pay, `/approve`, `/cosign`, the Agents allowlist), if it ends like a domain or a name-service name (`.sol`, `.eth`, `.com`, `.bnb`, `.com.br` and similar) or matches a reserved name: banks and payment brands in Brazil, wallets and exchanges, Niara's names, and staff words such as `admin`, `support` and `suporte`. The list is kept in one file, `src/lib/alias-warning.ts`. The Pay confirmation always shows the full recipient address next to the payment key.

A payment key the owner registered before those rules keeps working, and Home explains why it is flagged, per reason (the name service a suffix imitates, or what a reserved name looks like, never the name itself). It offers two ways out: register a new payment key, and release the old one (`ReleaseAlias`: the program lets the wallet release its own alias, so the owner can).

## Language (`niara_lang` cookie)

The ecosystem rule: on a first visit the language is **English**, whatever the browser's language; `Accept-Language` and `navigator.language` are never used to choose. The user may switch (EN/PT; more languages later). The choice is stored in the first-party cookie `niara_lang` (`Max-Age` one year, `Path=/`, `SameSite=Lax`, `Secure`, no `Domain`), which the server reads: the root layout, `/sign`, `/approve`, `/c/<reference>` (closed pages and the no-JavaScript render), `/a/<id>`, the 404 and error pages all render in it with no flash. It stays until the user clears browsing data. `src/lib/lang.ts` is the one place that knows the cookie. A choice an earlier version kept in localStorage is migrated to the cookie once.

## Contacts, Statement and receipts

- There is ONE contact store, end-to-end encrypted (W7, `docs/contacts-e2e-design.md`): the whole list (favourites included) is one AES-256-GCM box under a random data key per wallet; the data key is wrapped per device with **X-Wing** (hybrid post-quantum ML-KEM-768 + X25519, W7c; `docs/crypto-policy.md`) to a device key that comes from the passkey's WebAuthn PRF output (HKDF) or, without PRF, is random and kept in this browser's IndexedDB (a non-extractable `CryptoKey` where the browser has native `MLKEM768-X25519` and can store its keys, else the seed sealed under a non-extractable key; Chromium 159 has the algorithm but cannot store the keys, so it uses it only to encapsulate; the JS path is `@noble/post-quantum` 0.7.1, not independently audited). Every envelope carries an algorithm id and readers refuse unknown ones. The server (`GET`/`POST /api/charges/contacts-vault`; Upstash `niara-wallet:contacts-vault:<wallet>` and `niara-wallet:contacts-recipients:<wallet>`, no TTL) stores ciphertext only, signed by the owner (charges session key or passkey); readers verify the signature and the GCM tags and refuse an older version than they saw. Code: `src/lib/contacts-crypto.ts` (formats), `src/lib/contacts-kem.ts` (X-Wing, native or JS), `src/lib/contacts-engine.ts` (sync, unlock, grants, rotation, migration), `src/lib/contacts-local.ts` (IndexedDB), `src/lib/contacts-client.ts` (wiring), `src/lib/server/contacts-vault-*.ts`.
- A new device whose passkey has PRF and is the same (synced) passkey opens the contacts directly; a device with a new passkey enrolls its key and waits until another device of the wallet opens contacts, which grants it automatically. A device's key counts only with a WebAuthn assertion of that device's own passkey over the key and its credential id hash (never a session key), checked by the granting device against the device active on-chain (`recipientValid`), so the server cannot substitute a key and a removed device is never granted (W7b). There is no recovery code: when the wallet's only device keeps its key in this browser (no PRF), Pay's contacts say "Add a second device so you don't lose your contacts". Removing a device (Settings, or a co-signed removal) re-encrypts the list under a new data key for the remaining devices only; if that cannot run right away, the next device that opens contacts does it first. Without WebCrypto, IndexedDB or WebAuthn, contacts are off with an explanation; payments keep working.
- W7c: a W7 vault (P-256 wraps) is upgraded at the next unlock by a device that still holds its W7 key: one write with X-Wing wraps under a **new** data key at a higher epoch; the W7 enrollments are pruned (`docs/contacts-e2e-design.md` §9). Pay's contacts also offer "Export contacts" (a JSON file made on the device, never sent) and "Delete all contacts" (after a confirmation: an owner-signed tombstone replaces the vault; every enrollment and plaintext record is deleted; other devices clear their copy). A device that finds no vault and no tombstone writes its cached list back instead of an empty one (§10).
- Migration: the pre-W7 plaintext hash `niara-wallet:contacts:<wallet>` is read once by the owner's device (`GET /api/charges/contacts`), written into the vault, read back and checked, and only then deleted on the server with exactly `DEL niara-wallet:contacts:<wallet>` (owner-signed `delete-legacy`). Any failure keeps the plaintext and retries on the next open. `POST /api/charges/contacts` answers 410.
- Paying a payment key that is not a contact offers "Add to contacts" (ticked by default, optional nickname); after the payment went through the contact is added to the encrypted list (opening the charges session and unlocking this device first if needed, one passkey prompt), and a failure never affects the payment. No CPF, date of birth or postal address is stored; a name that looks like a document number (9 or more digits) is refused when written (`validateContactName`).
- W6 briefly kept contacts in this browser's localStorage (`niara:contacts:v1:<wallet>`). That store is gone. If a browser still holds some, Pay and Contacts offer once "Sync N contacts from this device": they are added to the encrypted list in one signed write, and only then is the local key deleted. Nothing is migrated or deleted without that tap (`src/lib/legacy-contacts.ts`, `src/components/LegacyContactsSync.tsx`).
- Pay's search filters the contacts while typing (the list this browser last opened, then the synced one once the charges session is open) (nickname, payment key, start of an address; no case or accent sensitivity) and looks up a complete payment key that is not a contact on-chain (`src/lib/contact-search.ts`, `src/components/ContactSearch.tsx`).
- Balances after a transaction (W7): once a transaction this tab sent is confirmed ("confirmed" commitment, `chain.ts`), Home and Pay re-read balances and the Statement at once, with no page reload; while the RPC still answers with the old balances they are re-read with a short backoff for up to 10 s, then the latest values show with a subtle "atualizando / updating" mark (`src/lib/rpc/refresh.ts`). Home also reads the balances every 15 s while open (slower in a hidden tab), so an incoming payment updates balances, activity and receipts by itself.
- The Statement (Extrato) and the receipt name the other side by the contact's name from this browser's encrypted local cache (no session or network needed), else payment key, else short address (`src/lib/display-name.ts`), shows direction by icon and sign/colour (no words), and marks transfers an AI agent executed with the Nia-Orb (`src/components/icons/NiaOrb.tsx`: one placeholder SVG until the designer's vector replaces that file).
- Tapping a transfer opens its receipt; "Share receipt" draws a PNG on a canvas (`src/lib/receipt-image.ts`) and shares it with the Web Share API (files) or downloads it. While on devnet the picture carries "TESTNET — sem valor real / no real value". Nothing leaves the browser and no origin was added to the CSP.

## Relayer

- Checks the RPC's genesis hash and refuses anything but devnet.
- Rebuilds the transaction with itself as fee payer. It accepts only:
  - `ComputeBudget`;
  - one secp256r1 precompile with 1 to 4 inline signatures (one per approving device);
  - `create_wallet` or `execute`;
  - a charges session's `create_charge` or `revoke_charge` (below);
  - `expire_delegation`, alone (no precompile, no token account creation, no signer but the relayer as fee payer): the program refuses it before the delegation's expiry and refunds the record's rent to whoever paid it;
  - ATA `CreateIdempotent` for a niara_wallet wallet.
- Only the relayer signs, and only as payer.
- Every transaction is simulated first; the relayer's own spend (fee plus rent) is bounded before sending.
- Owner actions (`execute`) of one wallet go to the chain one at a time (`src/lib/server/owner-order.ts`). The program executes an owner action only at the wallet's current nonce and consumes it in the same transaction, so of two actions signed with the same nonce (two devices that read it before either landed) at most one can ever execute: nothing is paid twice. The relayer holds a per-wallet lock (Upstash, shared by every instance) from before the simulation until its transaction is confirmed, failed or past its blockhash; it simulates at `processed`. A second request for the wallet waits up to 25 s for that lock, then is simulated against a state that includes the first one: if its nonce is already used it is refused before it is sent (`409 stale-nonce`, no fee, nothing moved) and the page says so ("Another device of this wallet sent an action first, so this one was not sent and nothing moved. Review it and confirm again." / "Outro aparelho desta carteira enviou uma ação antes..."); confirming again signs the new nonce. If the earlier one has not settled after 25 s the answer is `409 busy` (nothing sent). A transaction the relayer stops following after 45 s keeps the lock until its 120 s TTL, longer than a blockhash lives. The relay route pins its own time limit, `export const maxDuration = 300` (W7f): the longest path is 25 s of waiting plus 45 s of following plus the reads around them, and 300 s is Vercel's default with Fluid compute and the Hobby maximum ([function limits](https://vercel.com/docs/functions/limitations); past it Vercel terminates the function with a 504). No `vercel.json` sets durations, and the project's dashboard value could not be read from here, which is why the route sets it. If the function is cut off anyway after sending (a crash, a redeploy), it never releases the lock: other requests of that wallet get `409 busy` until the 120 s TTL, by which time its transaction has landed or can no longer land; and even a transaction outliving the lock could only fail on-chain with BadNonce, because the program executes one action per nonce (`test/owner-order.test.ts`). An on-chain BadNonce (a transaction sent some other way) reaches the page as the same outcome. Before W7e the relayer simulated at `confirmed` and answered as soon as it had sent, so a second device's simulation still saw the old nonce, its transaction was sent too and failed on-chain with only "The transaction failed on-chain" on the page.
- Rate limits live in Upstash (shared by every instance; required in production). The main limit is per wallet, counted once the simulation passed (the program accepted the passkey or session-key signature), so a request that only names a wallet never uses up its budget: 20 owner actions per wallet per 10 minutes; a charges session's `create_charge` and `revoke_charge` count in a separate bucket (30 per wallet), so creating charges does not use up the wallet's own actions. Per IP there is only a high ceiling, because mobile carriers put many users behind one address (CGNAT): 300 relayed actions and 600 relay requests of any kind per IP per 10 minutes. New wallets are still capped per IP per day (no owner signature exists yet). Values and reasons: `docs/technical-reference.md`, "Rate limits".
- One rent-paying request per wallet at a time, across instances: a lock in Upstash (`SET NX EX 60`, released by its holder).
- Rent-paying owner actions (payment key, agent, delegation record) are capped at 3 per wallet per UTC day. Device additions and removals, which grow the device history (49 bytes each, up to 64 entries), are capped separately at 10 per wallet per UTC day. New charges and charges sessions whose rent the relayer advances (refunded when they close) are capped separately at 20 per wallet per UTC day. These caps, and the faucet's once-per-day-per-token limit, live on-chain as 0-lamport "marker" transfers, so they survive restarts.
- A charges session's `create_charge` and `revoke_charge` are relayed (the relayer pays and signs; the only other signature is the session key's, in the secp256r1 precompile, checked by the program). An agent's charge instructions are never relayed: the agent pays for itself.

The relayer can't move funds. Every owner action is a passkey signature that the program checks. That signature commits to the chain tag, program, wallet, action, nonce and expiry, so the relayer can't change any of them.

Approval links use the format `/approve#a=<base64url(JSON)>`: the request is in the URL fragment, which no server sees. Links issued before as `/approve?a=…` are still read. The agent signs `niara-wallet:approval:v1 | wallet | agent | borsh(action) | expiresAt | note` with its own ed25519 key. An agent can ask only for a payment (token or SOL) or for a change to its own limits.

What `/approve` shows is read back from the bytes the passkey will sign (`src/lib/approval-view.ts`), not from the link's JSON: the action is encoded to borsh and decoded again, and the page recomputes the challenge (`executePayloadHash`) with the wallet's current nonce, the request's expiry and the chain tag read from the program's config. It shows the paying wallet, the full mint address, every amount with its own mint's on-chain decimals (each mint of a limits change separately), the recipient, the reference, the nonce, the signature's expiry, the chain tag and the challenge. **Approve stays off** when the decoded action is not the proposal (or not an action an agent may ask for), or when a transfer's signed decimals differ from its mint's on-chain decimals. The passkey then signs exactly those shown values: if the wallet's nonce moved or the expiry is near, nothing is signed and the page rebuilds the request for a second review. The agent's note is labelled "Text written by the agent, not verified".

## Transaction requests for charges (`/api/pay`)

A charge is an account of the Niara program, `["charge", wallet, reference]` (docs/program-v2-spec.md §15.6). It exists while the charge is open and holds the exact amount and mint. It is paid only through a [transaction request](https://docs.solanapay.com/spec#specification-transaction-request) or the Niara app, and both build `pay_charge`:

```
solana:<url-encoded https://wallet.niaraglobal.com/api/pay?recipient=<wallet>&amount=<decimal>&spl-token=<mint of a charge currency>&reference=<key>&label=&message=>
```

- `GET` returns `{ label, icon }`. `POST { account }` returns `{ transaction, message }`: an unsigned legacy transaction whose fee payer and only signer is `account`. It holds an Associated Token Account `CreateIdempotent` for the recipient wallet, then niara_wallet `pay_charge`: the program checks that the charge account exists and that the amount, the mint and the destination's owner match exactly, runs `transfer_checked` from the payer's token account to the wallet's, and closes the charge (rent back to whoever created it), in one instruction. The reference is a read-only account of it, so `getSignaturesForAddress(reference)` finds the payment. There is no memo; the response `message` reads "Paying <amount> <currency> to Niara Wallet" (for example "Paying 12.5 USDC to Niara Wallet"), followed by the charge message or label if there is one.
- Nothing is built unless the link names an open on-chain charge whose amount and token match: a paid charge answers `409` ("This charge has already been paid."), a revoked one `410` ("Charge cancelled"), a link that does not match the charge `409`, a charge from before charges moved on-chain `409` ("Old charge: create it again"), an unknown reference `404`. If the RPC cannot answer it answers `503` and builds nothing (fail closed).
- Every parameter is checked by the server: the recipient must be an existing niara_wallet Wallet PDA, the mint one of the cluster's charge currencies (`src/lib/currencies.ts`), the amount above 0, within the mint's decimals (read from the mint account) and at most its currency's limit (USD 10,000, EUR 9,000, BRL 50,000 by default), exactly one valid reference; `account` must be an on-curve key holding enough of that token. The token program is the mint account's owner (SPL Token or Token-2022).
- Stateless apart from the chain, open CORS (`GET`, `POST`, `OPTIONS`), rate limited per IP and per recipient. The relayer never pays: the payer pays the fee (and the recipient token account's rent if it does not exist yet).

### Duplicate payments

A second payment is refused **by the program**: the first `pay_charge` closed the charge account, so any later `pay_charge` (from this endpoint, from a transaction built earlier, or built by hand) fails with `ChargeNotOpen`. The same holds for a revoked charge. Two wallets that fetch the transaction at the same time cannot both pay: whichever lands second fails and moves nothing.

Status comes from the chain everywhere (`src/lib/charge-chain.ts`): the account exists = Open; closed = the newest `ChargePaid` or `ChargeRevoked` event of that charge found through the reference. The Pay page, `/c/<reference>`, the Charges screen and the MCP `check_payment` all read it.

A plain transfer to the wallet, even one that lists the reference or carries the right amount, is a **deposit**: it never closes a charge, and the charge stays open and payable through its link.

The shared paid rule (`src/lib/payment-proof.ts`, the reference **and** exactly the amount to the expected account) still applies to what is not a Niara charge: an agent's approval request on `/approve`, a `/cosign` request, and a Solana Pay transfer link from elsewhere pasted into Pay. After an approval, the server marks the reference in the same Upstash store as the short links, so `/a/<id>` can answer "already paid" without an RPC call. Old approval links that carry no reference cannot be checked; the page says so.

The static "Receive any amount" QR has no amount, which a transaction request cannot express, so it stays a transfer request: a deposit to the address.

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

To make one: `node app/scripts/approval-link.ts <agent.json> --wallet <w> --to <r> --amount 8 [--currency USDC] --note "…"` (`--usdt 8`, the form from before W4, is still accepted: it means `--amount 8 --currency USDT`).

## Browser RPC proxy (`/api/rpc`)

The browser never calls an RPC node: its chain reads go to the same-origin `POST /api/rpc`, which forwards to `SOLANA_RPC_URL` (so the CSP `connect-src` is `'self'`, plus the exchange engine's origin when `NEXT_PUBLIC_ENGINE_URL` is set, and there is no WebSocket; transaction confirmation polls `getSignatureStatuses`). Accepted JSON-RPC methods: `getAccountInfo`, `getMultipleAccounts`, `getMinimumBalanceForRentExemption`, `getProgramAccounts` (only the niara_wallet program, always filtered), `getSignaturesForAddress` (limit 1 to 25), `getTransaction`, `getSignatureStatuses`, `getBlockHeight`. Anything else (including `sendTransaction`) is refused with 403, batches with 400, bodies over 4 KB with 413. Limit: 240 requests per IP per minute (shared through Upstash when it is configured, per instance otherwise).

## Environment variables (Vercel: Project → Settings → Environment Variables)

| Name | Kind | Required | Notes |
|---|---|---|---|
| `RELAYER_SECRET_KEY` | **secret** | yes | Fee payer key, as a JSON array or base58. Devnet only. Keep about 1 devnet SOL on it. |
| `FAUCET_SECRET_KEY` | **secret** | for the faucet | Holds the devnet test tokens (USDT, USDC, EURC, BRS) and some SOL for the token accounts it opens. Never a mint authority. Fill it with `scripts/fund-faucet.ts`. |
| `SOLANA_RPC_URL` | server-only | **yes in production** | The only RPC endpoint of the app: relayer, faucet, `/api/pay`, charge verification and the `/api/rpc` proxy the browser uses. **The endpoint only, no credential**: a URL with a query string (`?api-key=`), userinfo (`user:pass@`) or a fragment is refused (the build fails, every instance refuses to start and every RPC call fails closed); `https://` only (`http://` only for a local validator on 127.0.0.1/localhost). Never `NEXT_PUBLIC_*`. Only when it is missing does the server fall back to `https://api.devnet.solana.com`, whose per-method rate limit returns 429. 429/5xx are retried with exponential backoff and jitter. Transition: the current Alchemy URL keeps its key in the path (`/v2/<key>`), which is still accepted until the move to Helius (`https://devnet.helius-rpc.com` + `SOLANA_RPC_API_KEY`, [docs/crypto-policy.md §3.5.2](../docs/crypto-policy.md)). |
| `SOLANA_RPC_API_KEY` | **secret** (Vercel: Sensitive) | with a keyed provider | The RPC provider's API key, sent as the `X-Api-Key` header on every server-side RPC request (Helius: "the recommended method for HTTP requests"). Never in a URL, never logged, never `NEXT_PUBLIC_*`. Refused without `SOLANA_RPC_URL` (it would go to the public endpoint) and when it is not one token of visible ASCII. **Sent only to its provider**: accepted only when `SOLANA_RPC_URL` is exactly `https://devnet.helius-rpc.com` or `https://mainnet.helius-rpc.com` (the allowlist is in code, `RPC_KEY_HOSTS` in `src/lib/server/rpc-config.ts`, never in the environment); with any other host, a lookalike such as `devnet.helius-rpc.com.evil.tld` included, the build fails, every instance refuses to start and every RPC call fails closed. So a rollback to another provider deletes this variable. |
| `SOLANA_RPC_KEY_MODE` | server-only | no (plan B) | How `SOLANA_RPC_API_KEY` travels: `header` (default, `X-Api-Key`) or `query`, for a provider that refuses the header: the server then appends `?api-key=<key>` itself, to the request URL only, for the allowlisted hosts only. `SOLANA_RPC_URL` still never holds a query. Every request goes through one fetch (`rpcFetch` in `src/lib/server/rpc-config.ts`), which removes the key from every error it throws and every body it passes back; the client-error route removes it again. Any other value fails the build; without a key it is ignored. A rollback deletes it with the key. |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | **secret** | **yes in production** | Shared rate-limit counters, the short-link and charge stores, and the relayer's per-wallet lock. Vercel's Upstash integration sets `KV_REST_API_URL` and `KV_REST_API_TOKEN`, which work too. In production (`NODE_ENV=production`) without them every rate-limited route (`/api/relay`, `/api/faucet`, `/api/pay`, `/api/rpc`, `/api/short`, `/api/short/used`, `/api/charges/*`) and `/c`, `/a` answer 503: nothing falls back to one instance's memory. Only `next dev` and the local-validator e2e setup (`NIARA_ALLOW_LOCAL_VALIDATOR=1` with a 127.0.0.1 RPC) use memory. |
| `NEXT_PUBLIC_USDT_MINT` | public | no | Default `8iWQ7VxYrkUv471vEoZ664eLwDzWinPiCJpRvcTUA24y`, the Exchange's mock USDT (Token-2022, 6 decimals). |
| `NEXT_PUBLIC_ENGINE_URL` | public | no | The Niara Exchange engine (production `https://api.niaraglobal.com`; the same name niara-site uses). `https://`, no trailing slash (`http://localhost` outside production only). After a device is removed, the browser calls `POST <url>/v1/wallets/<wallet>/passkeys/recheck` (best effort, at most two retries) and the CSP `connect-src` lists its origin. Unset: no call; the engine's sweep cancels the removed passkey's orders within about 30 s. |
| `NIARA_ALLOW_LOCAL_VALIDATOR` | test only | **never on Vercel** | Lets the relayer use a local validator, and only when `SOLANA_RPC_URL` is on 127.0.0.1. |

Vercel project settings:

- Root Directory: `app`.
- Keep "Include files outside the Root Directory" on. The app imports `../client` (the program client and its IDL).
- Framework: Next.js. Node.js 26.x: `engines` in `app/package.json` pins the major and overrides the project setting.

## Develop and test

`npm run test:integration` runs `test/integration/` against a fresh local validator (the `/api/pay` transaction is built, simulated and sent for the Token-2022 test USDT).


```bash
npm ci
npm run dev                     # http://localhost:3000 (the port matters: it is in the program's config)
npm test                        # unit tests (relayer policy, approvals, Solana Pay, decoders, i18n)
npm run lint && npm run typecheck
```

End-to-end tests run in Chrome with a virtual WebAuthn authenticator. See [e2e/README.md](e2e/README.md); they can run against a local validator.

To fill the faucet, run this locally with a key that holds the test token or is its mint authority (the devnet deployer is the mint authority of the four "Niara test" tokens; see [docs/devnet-deploy.md](../docs/devnet-deploy.md#w4-test-mints-2026-12-05)):

```bash
node app/scripts/fund-faucet.ts <source-keypair.json> --faucet <FAUCET public key> --token USDC --amount 1000 --sol 0.2 [--mint] --dry-run
```

`--token` is USDT (default), USDC, EURC or BRS. The transaction is always simulated; drop `--dry-run` to send.
