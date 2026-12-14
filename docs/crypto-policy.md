# Niara crypto policy

Status: W7c, December 2026; corrected in W7d (transport, §3.5; X-Wing draft-11). Applies to every Niara repository; this first version inventories
`niara-wallet` (client, server, on-chain program, MCP agent). TESTNET ONLY.

Founder rule (2026-12-08): post-quantum protection and encryption come first across Niara, above
running on every device. Every piece of user data is encrypted to the same standard, with maximum
user autonomy. The threat to remove is **"harvest now, decrypt later"**: ciphertext or key
exchanges recorded today and decrypted once a cryptographically relevant quantum computer exists.

Sources are official documents only. Anything not confirmed from one is marked **(unconfirmed)**.

## 1. Policy

| Need | Rule | Source |
|---|---|---|
| Symmetric encryption | AES-256-GCM (96-bit random IV, never reused under one key), or ChaCha20-Poly1305. 256-bit keys only: Grover's algorithm halves the effective strength, 256 stays at 128. | NIST SP 800-38D; RFC 8439 |
| Key derivation | HKDF-SHA-256 (or SHA-512), with a domain-separated `info`. | RFC 5869 |
| Key establishment (anything kept beyond a session) | **Hybrid PQ/T KEM**: ML-KEM-768 combined with X25519 (X-Wing) or P-256. Never a classical-only ECDH for data with long-term exposure. | NIST FIPS 203; draft-connolly-cfrg-xwing-kem-11 (Internet-Draft, not an RFC) |
| Crypto agility | Every envelope, wrap and signed record carries an algorithm id and a version; readers refuse an unknown id rather than guess. Ids are listed in §5. | — |
| Signatures required by the ecosystem | WebAuthn passkeys sign with ES256 (P-256); Solana transactions with Ed25519. Both stay until the ecosystem offers a post-quantum option (§4). A quantum computer would let an attacker **forge** them from then on; it does not expose past data. | W3C WebAuthn Level 3; RFC 8032 |
| Signatures Niara owns (server, agent proposals, future services) | Plan hybrids: ML-DSA-65 + Ed25519 (or + P-256), both must verify. | NIST FIPS 204 |
| Randomness | `crypto.getRandomValues` in browsers, `node:crypto` on servers. | W3C Web Cryptography API |
| Keys at rest in browsers | Non-extractable `CryptoKey` in IndexedDB where WebCrypto supports the algorithm; otherwise the key bytes are kept encrypted (AES-256-GCM) under a non-extractable key, **and** (W7d) a long-term secret that JavaScript can read must never be enough alone: it is combined with a non-extractable `CryptoKey` (e.g. X-Wing + ECDH P-256), so a script can use the keys only while it runs in the page and can copy nothing that opens later data. Never in localStorage. | W3C Web Cryptography API (`extractable`) |
| Plaintext at rest on servers | None for user data. What cannot be encrypted (it must be read by the server or by a payer) is listed in §3 with its retention. | — |

NIST's transition plan (IR 8547) proposes deprecating quantum-vulnerable public-key algorithms by
2030 and disallowing them by 2035; its final status is **(unconfirmed)**. Niara does not wait for
those dates for confidentiality, because harvested data does not expire.

## 2. Classification

- **C-long (harvest-now risk)**: confidentiality of data kept or recorded for longer than a
  session. Must use a hybrid PQ KEM for key establishment and 256-bit symmetric keys.
- **C-short**: confidentiality that only matters for minutes or hours (nonces, short TTL records).
  Symmetric 256-bit is enough; classical key exchange is tolerated until §4 lands.
- **S (signature / integrity)**: forgery risk only once a quantum computer exists; no past data is
  exposed. Migrate with the ecosystem (§4).
- **Public**: data public by design (on-chain state, public keys). Nothing to protect, but see the
  metadata notes.

## 3. Inventory (niara-wallet)

### 3.1 Contacts (end-to-end encrypted, `docs/contacts-e2e-design.md`)

| Item | Algorithm | Key lives | Protects | Retention | Class | Status |
|---|---|---|---|---|---|---|
| Contact list box | AES-256-GCM (`A256GCM`) under a random 256-bit data key, padded to 1 KiB | data key only on the owner's devices | names, addresses, payment keys, favourites | until replaced or deleted | C-long | OK |
| Device wraps of the data key | **X-Wing** (ML-KEM-768 + X25519, `XWING768-HKDF256-A256GCM`) for PRF devices: encapsulation + HKDF-SHA-256 (salt: SHA-256 of ciphertext and public key; info: algorithm, chain, wallet, epoch, recipient) + AES-256-GCM. **Local (non-PRF) devices, W7d: X-Wing AND ephemeral-static ECDH P-256** (`XWING768+ECDHP256-HKDF256-A256GCM`): HKDF-SHA-256 over both shared secrets (info: algorithm, chain, wallet, epoch, device id, SHA-256 of the X-Wing ciphertext, the ephemeral P-256 key) + AES-256-GCM; the P-256 private key is a non-extractable `CryptoKey`, so a copied X-Wing seed opens nothing. Native WebCrypto `MLKEM768-X25519` when `SubtleCrypto.supports()` says so and a known-answer check passes, else `@noble/post-quantum` (§6). | device key: a non-extractable `CryptoKey` in IndexedDB (native, only where the engine can store one: Chromium 159 cannot, `docs/compatibility.md`), or the 32-byte X-Wing seed sealed with AES-256-GCM under a non-extractable key (JS); PRF devices re-derive it from the passkey | the data key | as long as the vault | C-long | **OK since W7c task B.** The W7 P-256 wraps are upgraded at the next unlock and the data key rotated in the same write (`docs/contacts-e2e-design.md` §9). W7d: W7c local keys are replaced at their next unlock (new X-Wing + P-256 keys, data key rotated, §11 of the design) |
| Device-key binding (v3) | WebAuthn ES256 assertion over the device's **whole** X-Wing public key (ML-KEM-768 half and X25519 half), a local device's P-256 public key too (W7d), and the algorithm id | the passkey | which keys may receive the data key | as long as the enrollment | S | OK (forgery risk only) |
| Vault signature | owner WriteProof: WebAuthn ES256, or the session key (ECDSA P-256) with its delegation | passkey / IndexedDB | integrity of the ciphertext | as long as the vault | S | OK |
| Local cache | AES-256-GCM under a non-extractable key (IndexedDB) | this browser | the list, the data key | until replaced | C-long, on the device | OK |
| "Delete all contacts" tombstone | WebAuthn ES256 assertion of a device's passkey over version, epoch, time, nonce (W7d: the server refuses the charges session key; tombstones from W7c may carry one) | — | that the owner deleted the list (no rollback, no restore over it) | until the next vault | S | OK: holds no ciphertext and no key |
| "Export contacts" file | none: decrypted JSON, made on the device and saved by the browser | — | the list, in the user's hands | the user decides | user-held | by design (user autonomy); the app says anyone with the file can read it |
| Legacy plaintext contacts (`niara-wallet:contacts:<wallet>`) | none (owner-signed JSON) | — | names, targets | **no TTL**, deleted after migration | C-long | **Plaintext** until each owner opens contacts once |

### 3.2 Server data at rest (Upstash; in memory only in development and the e2e tests)

| Key | Value | Encrypted? | Retention | Class |
|---|---|---|---|---|
| `niara-wallet:contacts-vault:<wallet>` | the vault v2 (ciphertext, X-Wing wraps, algorithm ids, signature); a W7 vault v1 until its owner unlocks once; after "Delete all contacts", the signed tombstone | yes (§3.1) | until replaced or deleted | C-long |
| `niara-wallet:contacts-recipients:<wallet>` | v3 enrollments: X-Wing public keys (plus a P-256 public key for local devices, W7d), credential id hashes, kinds, enrollment times, signatures (W7b P-256 records are pruned on the next write) | public keys; no secrets | until the device is removed or all contacts are deleted | Public (metadata: how many devices, when) |
| `niara-wallet:contacts:<wallet>` | legacy plaintext contacts | **no** | no TTL; deleted after migration | C-long |
| `niara-wallet:charges:<wallet>` | each charge's reference, wallet, **label and message**, listing time | **no** | **no TTL** | C-long. The label and message are shown to the payer on `/c/<reference>`, so they are semi-public by purpose; the server still keeps them in plaintext indefinitely |
| `niara-wallet:charge:<reference>` | the wallet that owns the charge | no | no TTL | Public-ish (also derivable from the chain) |
| `niara-wallet:agent-names:<wallet>` | owner-signed agent labels | **no** | **no TTL** | C-long (owner-only data) |
| `niara-wallet:short:<id>` | the fragment of an approval or co-sign link (proposal JSON: wallet, agent, action, amount, note) | **no** | TTL = the link's expiry (hours) | C-short |
| `niara-wallet:paid:<reference>` | a transaction signature | no | 24 h | Public (on-chain) |
| `niara-wallet:charge-nonce:<nonce>` | wallet | no | 5 min, deleted on use | C-short |
| `niara-wallet:lock:<name>:<key>` | a random token | no | seconds | — |
| `niara-wallet:<limit>:<ip or wallet>:<window>` (rate limits) | a counter; **the key holds the client IP address** | **no** | the window (≤ 24 h) | C-short (personal data: IP) |
| Vercel runtime logs: one `[client-error] {...}` line per browser error report (W7g, `app/src/lib/client-error.ts`, `POST /api/client-error`) | build id, route **pattern** (`/c/[reference]`, never the path; no query, no fragment), source, error name, message and stack sanitized twice (in the browser and on the server: quoted text, emails, URL queries and fragments, key=value pairs, base58 runs ≥ 32, base64url runs ≥ 22 with a digit or symbol, amounts, decimals and numbers of 9+ digits removed), engine and major version. Never a contact, amount, address, key, signature, cookie or user-agent string. Same-origin only, ≤ 8 KiB, 20 per IP per 10 min (counter `client-error:ip:<ip>`) | **no** (plaintext log line, sanitized) | Vercel's log retention for the plan **(unconfirmed)** | C-short (diagnostics). Residual risk: free text that app code puts in an error message *unquoted* is kept; no app message does (every interpolation in `src/lib` is a field name, a limit or a public value), keep it that way |

### 3.3 Server secrets (Vercel environment)

| Secret | Algorithm | Protects | Class |
|---|---|---|---|
| `CHARGES_SESSION_SECRET` | HMAC-SHA-256 key (≥ 32 characters) signing the `niara_charges` cookie | read access to a wallet's charge list and contacts vault for ≤ 12 h | S (symmetric MAC: not quantum-broken; 256-bit key) |
| `RELAYER_SECRET_KEY` | Solana Ed25519 keypair | pays fees, signs relayed transactions | S |
| `FAUCET_SECRET_KEY` | Solana Ed25519 keypair | holds test tokens | S |
| `UPSTASH_REDIS_REST_TOKEN` / `KV_REST_API_TOKEN` | bearer token over HTTPS | the store | access control, not crypto |
| `NEXT_PUBLIC_*` | none (public by design; no secret may go there) | — | Public |

How Vercel encrypts environment variables at rest is the provider's responsibility
**(unconfirmed here)**. Anyone with access to the project's environment can read these secrets.

### 3.4 Cookies and browser storage

| Item | Content | Protection | Class |
|---|---|---|---|
| Cookie `niara_charges` | `{wallet, expiry}` + HMAC-SHA-256 | httpOnly, Secure, SameSite; integrity only (not encrypted) | S; the wallet address is public |
| Cookie `niara_lang` | `en` or `pt` | none needed | — |
| localStorage `niara-wallet:session:v1` | wallet address, passkey public key, credential id, rpId | **plaintext on the device** (no secret, but the credential id links the device to the wallet) | Public-ish |
| localStorage `niara-wallet:setup:v1` | wallet address and device count during setup | plaintext, removed after setup | Public-ish |
| IndexedDB `niara-wallet` | the charges session key (ECDSA P-256, non-extractable) | WebCrypto | S |
| IndexedDB `niara-wallet-contacts` | the contacts device key and cache (§3.1) | WebCrypto / AES-256-GCM | C-long |

### 3.5 Signatures and hashes in the protocol

| Use | Algorithm | Where | Class |
|---|---|---|---|
| Passkey approvals (wallet actions, charges, contacts) | WebAuthn ES256 (P-256), verified on-chain by the `secp256r1` precompile and off-chain by `@noble/curves` | passkey on the device | S |
| Charges session key | ECDSA P-256, delegated by the passkey, ≤ 12 h | IndexedDB | S |
| Solana transactions (relayer, faucet, agents) | Ed25519 | server env / agent key file | S |
| Agent proposals and approvals | Ed25519 (agent key) | `~/.niara-agent/key.json`, mode 600, **plaintext file** | S |
| Program-derived addresses, markers, label commitments | SHA-256 | on-chain | Public. Note: the on-chain label hash is unsalted, so a short or guessable label can be confirmed by guessing |
| Transport: browser → Vercel | TLS 1.3 with the hybrid **X25519MLKEM768** key exchange (draft-ietf-tls-ecdhe-mlkem): Vercel enables it by default for every deployment since 2025-11-07, and browsers that support it negotiate it automatically (Vercel's docs list Chrome 131+, Firefox 132+, Safari 26+; not when local policy or a TLS-inspecting proxy turns it off). Older browsers fall back to a classical group | providers | C-long, **protected** (hybrid PQ key exchange) for supporting browsers. Sources: [Vercel changelog, 7 Nov 2025](https://vercel.com/changelog/post-quantum-crypto); [Vercel docs, Encryption and TLS](https://vercel.com/docs/cdn-security/encryption); [Vercel blog, 3 Dec 2026](https://vercel.com/blog/vercels-response-to-the-nsa-guidance-on-post-quantum-cryptography) ("enabled X25519MLKEM768 by default since November 7, 2025"). Server authentication still uses classical certificates (class S) |
| Transport: Vercel → Upstash (REST, `KV_REST_API_URL` / `UPSTASH_REDIS_REST_URL`) | TLS 1.3 | providers | C-long for what crosses it (the vault ciphertext is already end-to-end encrypted; the plaintext inventory of §3.2 is not). **Server side: supported.** Upstash states that "All Upstash products and APIs support X25519MLKEM768 today", that its servers prefer the hybrid, that TLS 1.2 connections stay classical, and that the client's runtime decides (Node.js 22.20 / 24.5 or later) ([Upstash blog, 8 Dec 2026](https://upstash.com/blog/post-quantum-tls-is-live-on-every-upstash-product)). **Client side:** the project runs Node.js 26.x (Vercel project setting); Node.js 26.15.0 (OpenSSL 3.5.10) offers X25519MLKEM768 in its default groups (`scripts/pq-tls-check.mjs`, 2026-12-13: with `console.upstash.com`, Upstash's console and not a database endpoint, pq-only accepted and the default groups negotiated `X25519MLKEM768`). The project's own Upstash host could not be probed from the development machine (`KV_REST_API_URL` is a Vercel *sensitive* variable, readable only by builds and functions), so the check runs in every Vercel build (below); **protected once that build log shows `kv=<host>:pq-accepted`** |
| Transport: Vercel → Solana RPC (`SOLANA_RPC_URL`: Alchemy devnet in production; default `https://api.devnet.solana.com`) | TLS 1.3 | providers | Public data mostly (chain reads, signed transactions), but request patterns link IPs and wallets. **Not protected (classical X25519).** Alchemy's migration is partial: hybrid key exchange is live "on routes served through our edge provider, including our dashboard, sign-in and app APIs" and being extended "across the rest of our stack"; the post names no RPC host as migrated ([Alchemy blog, 19 Nov 2026](https://www.alchemy.com/blog/alchemy-post-quantum-cryptography)). The check confirms it for Solana devnet: on 2026-12-13, from Node.js 26.15.0 and 22.23.4, `solana-devnet.g.alchemy.com` refused a TLS 1.3 handshake offering only X25519MLKEM768 (handshake-failure alert) and negotiated X25519 with the default groups. For comparison, the public `api.devnet.solana.com` accepted X25519MLKEM768. The build log line names the configured host and its verdict; until Alchemy's RPC hosts accept the hybrid this link stays classical. **W7g: Alchemy mainnet (`solana-mainnet.g.alchemy.com`) and its Solana websocket hosts (`solana-{devnet,mainnet}.streaming.alchemy.com`) refuse it too. Decision: move `SOLANA_RPC_URL` to Helius (devnet now, mainnet later), §3.5.2; the Alchemy key is revoked because it travelled under classical TLS** |

### 3.5.1 Checking the server-side links (W7f)

`scripts/pq-tls-check.mjs` opens three TLS 1.3 handshakes to port 443 of the hosts of
`KV_REST_API_URL` (or `UPSTASH_REDIS_REST_URL`) and `SOLANA_RPC_URL`, and of any hostname given as an
argument (`host` or `label=host`; a URL is refused, so a key cannot be passed in): one offering **only** X25519MLKEM768 (success proves this Node.js can offer it and the server
accepts it: a server that does not would ask for a group that was not offered and the handshake
fails), one with Node's default groups (what the app's `fetch` offers), and one offering only X25519
(the control). It prints hostnames, `process.versions.node` and `process.versions.openssl`, never a
path, query, token or key, sends no HTTP request and always exits 0.

It runs at the start of every Vercel build (`app/package.json`: `node ../scripts/pq-tls-check.mjs; node
scripts/check-rpc-config.ts && next build`; the `;` means neither a failure nor a missing file of the
check stops the build, while a refused `SOLANA_RPC_URL` does, §3.5.2). In the build log, look for:

    [pq-tls-check] RESULT node=<version> openssl=<version> kv=<host>:<verdict> rpc=<host>:<verdict>

`pq-accepted`: the hybrid is negotiated; `pq-refused`: the host speaks TLS 1.3 but not the hybrid;
`client-cannot-offer`: that OpenSSL lacks the group; `unreachable`: no handshake at all. The build
runs on Vercel's build image with the project's Node.js version (26.x), not inside a Function, so
it shows what that Node.js and the provider negotiate from Vercel's network. That a Function on the
same Node.js version offers the same default groups is expected but **(unconfirmed)**: Vercel says it
is still rolling X25519MLKEM768 out for outgoing TLS from its managed runtimes (blog, 3 Dec 2026). Local run (2026-12-13, Node.js 26.15.0, OpenSSL 3.5.10):
`solana-devnet.g.alchemy.com` pq-refused; `api.devnet.solana.com` and `console.upstash.com`
pq-accepted, default groups negotiated `X25519MLKEM768`.

**Runtime parity (W7h).** Node.js bundles its own OpenSSL, so the build's verdict holds for the
Functions if they run the same Node.js and OpenSSL. Every Function instance logs one line at cold
start (`app/src/instrumentation.ts` → `app/src/lib/server/runtime-line.ts`, Next.js `register()`), with exactly these two fields:

    [runtime] {"node":"<version>","openssl":"<version>"}

In Vercel → Project → Logs (runtime logs), search `[runtime]` for the deployment and compare each
line with the build's `[pq-tls-check] RESULT node=… openssl=…`. Same pair: the Functions offer the same
default groups the build measured (the host's answer can still differ by network path). Another pair
(Vercel says "the exact minor version can differ between the build and the function runtime"): any
3.5.x still sends X25519MLKEM768 first (§3.5.3); a 3.0.x would not, and must be reported.

### 3.5.2 Solana RPC providers (W7g)

Rule: every RPC host Niara's servers or agents talk to must accept X25519MLKEM768 (pq-only handshake
succeeds and the default groups negotiate it). Measured on 2026-12-13 with
`scripts/pq-tls-check.mjs label=host ...` from the development machine, Node.js 26.15.0 (OpenSSL
3.5.10), repeated for the main hosts on Node.js 22.23.4 (OpenSSL 3.5.9) with the same verdicts. No
key is needed: the script only performs the TLS handshake. QuickNode and Triton give every customer
their own subdomain, so a placeholder subdomain (`example.…`) was probed: it resolves to the
provider's shared TLS edge, but a real endpoint's host should be re-checked before use. A websocket
upgrade runs over the same TLS handshake as HTTPS on the same host, so the verdict covers
`wss://` too when the provider serves websockets on that host (Alchemy does not; its websocket hosts
were probed separately).

| Provider | Hosts probed (devnet / mainnet) | PQ (X25519MLKEM768) | Free tier | Cheapest paid | API key travels in | Websocket |
|---|---|---|---|---|---|---|
| **Helius** | `devnet.helius-rpc.com` / `mainnet.helius-rpc.com` (also `beta.`, `mainnet.global.z2.`) | **pq-accepted** both | Free: 1M credits/month, 10 req/s [1][2] | Developer: $49/month, 10M credits, 50 req/s [1][2] | URL query `?api-key=`, **or header `X-Api-Key`** ("the recommended method for HTTP requests") [3] | yes, devnet and mainnet, `wss://<host>/?api-key=`; a server client can send `X-Api-Key` on the upgrade [3][4]. Standard methods on Free [2] |
| **QuickNode** | `<name>.solana-devnet.quiknode.pro` / `<name>.solana-mainnet.quiknode.pro` | **pq-accepted** both (placeholder subdomain) | not confirmed (pricing page returned 404 on 2026-12-13) | not confirmed | URL path `/<token>/`, **or header `x-token`** ("Token in Header (Recommended)") [5] | yes, devnet and mainnet, `wss://…/<token>/` [6] |
| **Triton One** | `<name>.devnet.rpcpool.com` / `<name>.mainnet.rpcpool.com` | **pq-accepted** both (placeholder subdomain) | no free trial; devnet and testnet free on every subscription [7] | pay-as-you-go: $50 minimum deposit, $10 per million calls + $0.08/GB; no tier gating [8] | URL path `/<token>`, **or header `x-token`** [9] | yes, `wss://<name>.mainnet.rpcpool.com/<token>`; devnet websocket supported, URL format not confirmed [10] |
| **Ankr** | `rpc.ankr.com` (`/solana_devnet`, `/solana`) | **pq-accepted** | Public/Freemium: ≈1800 req/min; Freemium 200M API credits/month; HTTPS only. Devnet on free: not confirmed [11] | pay-as-you-go: $10 minimum deposit, $0.10 per 1M credits, Solana 500 credits per request, up to ≈4k req/s [11] | URL path only (`/<chain>/<token>`); header: not found [12] | Premium only [11]. Keeps ≈16 h of transaction history [13] |
| **Solana public** | `api.devnet.solana.com` / `api.mainnet-beta.solana.com`, `api.mainnet.solana.com` | **pq-accepted** all | free: 100 req/10 s per IP, 40 req/10 s per IP for one method, 40 connections, 100 MB/30 s [14] | — | no key | yes (`slotSubscribe` answered on both, 2026-12-13); not on the cited page. "Not intended for production applications" [14] |
| **Alchemy** | `solana-devnet.g.alchemy.com` / `solana-mainnet.g.alchemy.com`; websockets `solana-{devnet,mainnet}.streaming.alchemy.com` | **pq-refused** all four (handshake-failure alert; X25519 negotiated) | Free: 30M CU/month, 15 req/s [15] | pay-as-you-go: $0.50 per 1M CU, $0.45 after 300M [15] (the docs page says $0.525/M [16]: not settled) | URL path `/v2/<key>`, or header `Authorization: Bearer` [17] (examples are Ethereum; Solana not confirmed) | yes, on separate `streaming` hosts [18] |
| Others (not asked; for the record) | Chainstack `solana-{devnet,mainnet}.core.chainstack.com`, GetBlock `go.getblock.io`, Shyft devnet `devnet-rpc.shyft.to` | **pq-refused** | — | — | — | — |
| | dRPC `solana-devnet.drpc.org` / `solana.drpc.org`, Shyft mainnet `rpc.shyft.to` | pq-accepted | not researched | | | |

Sources (read 2026-12-13): [1] https://www.helius.dev/pricing (its footer says last updated
2025-01-20) · [2] https://www.helius.dev/docs/billing/plans.md · [3]
https://www.helius.dev/docs/api-reference/authentication.md · [4]
https://www.helius.dev/docs/rpc/websocket.md · [5] https://www.quicknode.com/docs/solana/endpoint-security
· [6] https://www.quicknode.com/docs/solana/endpoints · [7] https://docs.triton.one/faq/billing-and-payments.md
· [8] https://triton.one/pricing · [9] https://docs.triton.one/security/authentication.md · [10]
https://docs.triton.one/solana/real-time-streaming/whirligig-websockets.md · [11]
https://www.ankr.com/docs/rpc-service/service-plans/ · [12]
https://www.ankr.com/docs/rpc-service/getting-started/basics-premium/ · [13]
https://www.ankr.com/docs/rpc-service/chains/chains-api/solana/ · [14] https://solana.com/docs/references/clusters
(read from its source, `apps/docs/content/docs/en/references/clusters.mdx` in
github.com/solana-foundation/solana-com, because solana.com answered 429) · [15] https://www.alchemy.com/pricing
· [16] https://www.alchemy.com/docs/reference/pricing-plans · [17]
https://www.alchemy.com/docs/how-to-use-api-keys-in-http-headers.md · [18]
https://www.alchemy.com/docs/reference/solana-subscription-api-endpoints

**Recommendation.**

- **Devnet, now: Helius** (`SOLANA_RPC_URL=https://devnet.helius-rpc.com`, key in
  `SOLANA_RPC_API_KEY`, sent as `X-Api-Key`). PQ on devnet and mainnet,
  free plan large enough for the testnet (10 req/s against the proxy's own per-IP limits), a
  documented header option, websockets on the same host, and access rules in its dashboard
  (allowed domains, IPs, CIDRs: https://www.helius.dev/docs/rpc/protect-your-keys.md). The public
  `api.devnet.solana.com` is PQ too, but its 100 req/10 s per IP is shared by every caller behind
  Vercel's egress addresses and it is "not intended for production"; it stays the fallback only.
- **Mainnet, later: Helius** on a paid plan sized at launch (Developer, $49/month, is the floor),
  so the integration, the key handling and the PQ check stay the same; **Triton One** as the
  second provider for failover (PQ, `x-token` header, pay-as-you-go). Before mainnet, re-run the check
  on the real endpoint hosts. The key already travels in the provider's header (W7h, below); a second
  provider with `x-token` needs its header name added to `rpc-config.ts`.
- Not acceptable today: Alchemy (refuses the hybrid on every Solana host), Chainstack, GetBlock.

The measured verdicts are from one network; the one that counts is the Vercel build log line
`rpc=<host>:pq-accepted` (§3.5.1). A Vercel Function's outgoing TLS uses the same Node.js major,
but Vercel says its outgoing rollout is still in progress **(unconfirmed for Functions)**.

**The key travels in a header, never in a URL (W7h).** TLS hides a URL on the wire, but a URL is
logged, cached and copied far more often than a header. The server reads `SOLANA_RPC_URL` (the
endpoint only) and `SOLANA_RPC_API_KEY`, sent as `X-Api-Key` on every server-side RPC request: the
shared web3.js `Connection` of the relayer (and its owner-order follow-up), faucet, `/api/pay` and
charge verification, and the `/api/rpc` proxy (`app/src/lib/server/rpc-config.ts`, `env.ts`). The
server opens no RPC websocket (confirmations poll `getSignatureStatuses`), so no other path carries
the key. A `SOLANA_RPC_URL` with a query string or userinfo is refused three times: the build fails
(`app/scripts/check-rpc-config.ts`, before `next build`), every function instance refuses to start
(`app/src/instrumentation.ts`), and every RPC call fails closed (503 on `/api/rpc`); the error names
the rule, never the value. **The key goes only to its provider (W7i):** `SOLANA_RPC_API_KEY` is
accepted only with a `SOLANA_RPC_URL` whose host is exactly `devnet.helius-rpc.com` or
`mainnet.helius-rpc.com` (https, default port; the allowlist `RPC_KEY_HOSTS` is in code, not in the
environment), so a rollback to the Alchemy URL that forgets to delete the key, or a lookalike host
such as `devnet.helius-rpc.com.evil.tld`, is refused the same three times instead of sending the
Helius key to another host. `scripts/pq-tls-check.mjs` applies the same rules and reports
`rpc=refused-url` without contacting the host. Helius's authentication page documents the header:
"Send your API key in the `X-Api-Key` header. This is the recommended method for HTTP requests", and
for websockets "Server-side WebSocket clients should send `X-Api-Key` on the upgrade request instead
of putting the key in the URL" ([3], read 2026-12-14; its examples use `mainnet.helius-rpc.com` and it
names no network restriction). Two other Helius pages still show only `?api-key=` (the websocket
quickstart, for devnet and mainnet, [4]; and the agent guide `https://www.helius.dev/auth.md`, which
says to pass the key "as `?api-key=...`, not in a header"): **the header on `devnet.helius-rpc.com`
is therefore confirmed by the founder's smoke test after the switch, not by a page.** **Plan B, if the
header gets 401 (W7i):** `SOLANA_RPC_KEY_MODE=query` (default `header`) makes the server append
`?api-key=<key>` itself, for the allowlisted hosts only; `SOLANA_RPC_URL` stays the bare endpoint and
a query in it is still refused. The keyed URL is built only inside `rpcFetch`
(`app/src/lib/server/rpc-config.ts`), the one fetch of the shared `Connection` and of the `/api/rpc`
proxy, and is never stored, returned or logged; `rpcFetch` removes the key (raw, percent-encoded,
form-encoded, JSON-escaped) from every error it throws and every response body and status text it
passes on, since web3.js copies the upstream's text into its error messages and the proxy forwards
bodies to the browser; the client-error route removes it again. The build line then reads
`[rpc-config] ok host=devnet.helius-rpc.com api-key query parameter (added by the server)`. A key in a
URL is still a key in a URL, inside our process: query mode is the fallback, not the target. Transition: the
Alchemy URL in production carries its key in the path (`/v2/<key>`), which is neither a query nor
userinfo, so it keeps working unchanged until the switch; after it, `SOLANA_RPC_URL` is the bare
`https://devnet.helius-rpc.com` and the Alchemy key is revoked.

**Switch steps (founder, W7h, corrected in W7i).** In this order; the Alchemy key is revoked last, so
a rollback stays possible until the smoke test passes. Since W7i a `SOLANA_RPC_API_KEY` is accepted
only with a Helius `SOLANA_RPC_URL`: a key next to any other URL fails the build (the live deployment
stays) and every instance refuses to start, so the key and the URL always change together.

1. Deploy the W7i code first, with the environment unchanged: `SOLANA_RPC_URL` the Alchemy path URL
   and **no** `SOLANA_RPC_API_KEY` (the build log reads `[rpc-config] ok host=solana-devnet.g.alchemy.com
   no key header`). If `SOLANA_RPC_API_KEY` was already added ahead of time, delete it before this
   deployment, or this build fails. Vercel's "Redeploy" rebuilds the same commit, so an old deployment
   redeployed with the new variables would call Helius without the header and get 401.
2. Vercel → Project → Settings → Environment Variables: add `SOLANA_RPC_API_KEY` = the Helius devnet
   key, **Sensitive**, for Production and Preview. Do not add `SOLANA_RPC_KEY_MODE` (the default,
   `header`, is what is tested first).
3. Edit `SOLANA_RPC_URL` to exactly `https://devnet.helius-rpc.com` (no path, no `?`) for Production
   and Preview. Steps 2 and 3 both come before the redeploy.
4. Redeploy the W7i production deployment (and a preview). In the build log: `[rpc-config] ok
   host=devnet.helius-rpc.com X-Api-Key header` and `[pq-tls-check] RESULT node=26.… openssl=3.5.…
   kv=…:pq-accepted rpc=devnet.helius-rpc.com:pq-accepted`.
5. Smoke test: the app loads a wallet's balance and activity (through `/api/rpc`); `POST /api/rpc`
   with `{"jsonrpc":"2.0","id":1,"method":"getBlockHeight"}` answers 200 with a `result`; one relayed
   action (or a faucet claim) lands. Runtime logs show no `[rpc-config]` line and no 401/503 from
   `/api/rpc`.
6. **If the smoke test gets 401 with the header** (Helius devnet refusing `X-Api-Key`: see "Plan B" above):
   before considering a rollback, add `SOLANA_RPC_KEY_MODE` = `query` for Production and Preview
   (not secret: it holds no key) and redeploy. The build log then reads `[rpc-config] ok
   host=devnet.helius-rpc.com api-key query parameter (added by the server)`. Run the smoke test of
   step 5 again.
7. **Rollback, if the smoke test still fails:** set `SOLANA_RPC_URL` back to the Alchemy URL **and**
   delete `SOLANA_RPC_API_KEY` **and** `SOLANA_RPC_KEY_MODE` (if set), then redeploy. All three, then
   one redeploy: with the Helius key still present the rollback build is refused (the key must never
   go to Alchemy) and the failing deployment stays live. In the build log: `[rpc-config] ok
   host=solana-devnet.g.alchemy.com no key header` and no `note: SOLANA_RPC_KEY_MODE is set` line.
   Check the app once more.
8. Once the smoke test passes, revoke the Alchemy key in Alchemy's dashboard; check the app once
   more. If query mode was needed, it stays until a later test shows the header works on devnet.

The MCP connector (`NIARA_RPC_URL`, default `https://api.devnet.solana.com`, pq-accepted) runs on
the user's machine with the user's Node.js; its websocket confirmations use the same host.

### 3.5.3 Node.js is pinned (W7g)

The post-quantum key exchange of every server-side link (§3.5, §3.5.2) comes from the Node.js
runtime's OpenSSL: Node.js 26.15.0 ships OpenSSL 3.5.10 and offers X25519MLKEM768 in its default
groups. So the Node.js major is part of the crypto policy. `engines.node` is **`26.x`** in
`package.json` and `app/package.json` (and their lockfiles, with `@types/node` 26), and CI runs Node.js 26
(`.github/workflows/ci.yml`). Vercel: "Only major versions are available", the `engines` value
overrides the Project Settings version, and a lower-bounded range such as `>=22.0.0` resolves to the
newest available major ([Vercel docs, Node.js versions](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions)):
the former `>=22.18` would have moved the app to the next major, and its OpenSSL, without a commit.
With `26.x`, Vercel still rolls out minor and patch releases itself ("Vercel automatically rolls out
minor and patch updates when needed, such as to fix a security issue"), and "the exact minor version
can differ between the build and the function runtime"; the `[pq-tls-check]` line of each build
(§3.5.1) shows the version actually used. A move to another major is a reviewed commit that changes
all of these places together and re-runs the check.

**The MCP connector is not pinned to 26 (W7h).** It runs on the user's machine with the user's
Node.js, where Vercel's reason for the pin does not apply. Its `engines.node` is
**`^22.20.0 || >=24.5.0`**: every Node.js release whose default TLS 1.3 groups put X25519MLKEM768
first. Node.js leaves the groups to OpenSSL (`tls.DEFAULT_ECDH_CURVE` is `'auto'`,
https://nodejs.org/api/tls.html), and OpenSSL 3.5.0 made the default group list
`?*X25519MLKEM768 / ?*X25519:?secp256r1 / ?X448:?secp384r1:?secp521r1 / ?ffdhe2048:?ffdhe3072`:
"two key shares (X25519MLKEM768 and X25519) will be sent by default by the TLS client"
(https://github.com/openssl/openssl/blob/openssl-3.5.0/CHANGES.md). Node.js bundles OpenSSL 3.5 from:

- **22.20.0** (2025-09-24), the oldest major: "Node.js now bundles OpenSSL 3.5.2"
  (https://nodejs.org/en/blog/release/v22.20.0); 22.19.0 and earlier bundle 3.0.x.
- 24.5.0 (2025-07-31): "This release is distributed with OpenSSL 3.5.1"
  (https://nodejs.org/en/blog/release/v24.5.0); 25.0.0 and 26.0.0 shipped with 3.5.x from the start.
- 20.x and 23.x never left OpenSSL 3.0.x, which has no ML-KEM.

The release index https://nodejs.org/dist/index.json (its `openssl` field, read 2026-12-14) agrees
for every release, and no release inside the range bundles an older OpenSSL. Measured on the
development machine: the ClientHello of Node.js 22.23.4 (OpenSSL 3.5.9) and 26.15.0 (OpenSSL 3.5.10)
with default options lists `supported_groups` X25519MLKEM768, X25519, secp256r1, … and sends
`key_share` X25519MLKEM768 then X25519. npm only warns (`EBADENGINE`) outside the range, so the
connector's README says it too. `mcp/` keeps `@types/node` 22, the oldest runtime it supports.

Pinning CI to Node.js 26 surfaced one difference from Node.js 22: Node.js 26 has its own WebCrypto
`MLKEM768-X25519` (with `SubtleCrypto.supports`), and it passes `contacts-kem.ts`'s known-answer check
and the three X-Wing draft-11 vectors (`app/test/xwing-vectors.test.ts`, run against the runtime's
implementation when it has one). The unit tests' contacts world (`app/test/helpers/contacts-world.ts`)
now starts on the JS path on every Node.js version and no longer deletes the runtime's
`SubtleCrypto.supports` when its shim is removed.

### 3.6 On-chain (public by design)

Wallet accounts (device public keys, credential id hashes, policy, agents), charges (amount,
recipient, mint, label hash), device history and charge sessions are public on Solana. Their
integrity rests on ES256 and Ed25519 signatures (class S).

## 4. Migration plans

| Area | Today | Plan | Trigger |
|---|---|---|---|
| Contacts device wraps | X-Wing since W7c task B (W7 vaults upgraded at the next unlock, data key rotated) | delete the read-only v1 code once no v1 vault remains in the store | when a store scan finds no `"v":1` vault |
| Charge labels and messages | plaintext in the store, unsalted hash on-chain | encrypt to a key carried in the link's fragment (never sent to the server) so payers can still read them; salt the on-chain commitment | next charges iteration |
| Agent names | plaintext, owner-signed | move into an encrypted owner vault (same construction as contacts) | next agents iteration |
| Legacy contacts | plaintext until each owner opens contacts | migration on open (W7); a server-side cutoff date after which the remaining hashes are deleted | founder decision |
| Rate-limit keys | raw IP in the key | HMAC-SHA-256(IP) under a server key; same counting | small change, next server iteration |
| Short links | proposal JSON in plaintext, hours | encrypt to a key in the link (the `/a/<id>` link carries `#k=`) | next approvals iteration |
| WebAuthn ES256 | the only passkey algorithm browsers and authenticators ship | follow W3C WebAuthn and FIDO Alliance work on post-quantum (e.g. ML-DSA in COSE, draft-ietf-cose-dilithium); no deployable standard confirmed **(unconfirmed)** | when authenticators ship it |
| Solana Ed25519 | the chain's signature scheme | follow Solana's post-quantum work (e.g. Winternitz-signature vaults); no adopted standard confirmed **(unconfirmed)** | when the chain supports it |
| Niara server signatures (future) | none yet besides HMAC | ML-DSA-65 + Ed25519 hybrid (FIPS 204) | first server-signed artifact |
| TLS | browser → Vercel: X25519MLKEM768 by default since 2025-11-07 (§3.5); Vercel → Upstash: supported by Upstash and offered by Node.js 26, to be confirmed by the Vercel build log; Vercel → Alchemy devnet RPC: classical (refused the hybrid on 2026-12-13) | read the `[pq-tls-check] RESULT` line of the next production build (§3.5.1); RPC: switch `SOLANA_RPC_URL` to Helius devnet (§3.5.2, pq-accepted on 2026-12-13), then revoke the Alchemy key; Node.js pinned to 26.x so the TLS stack changes only by a commit (§3.5.3) | RPC: now (founder action, §3.5.2 steps); the rest before mainnet |

## 5. Algorithm ids (registry)

| Id | Meaning | Used by |
|---|---|---|
| `A256GCM` | AES-256-GCM, 96-bit IV, 128-bit tag | contacts box |
| `P256-HKDF256-A256GCM` | ephemeral ECDH P-256 + HKDF-SHA-256 + AES-256-GCM (W7, legacy; read only for migration) | contacts wraps v1 |
| `XWING768-HKDF256-A256GCM` | X-Wing (ML-KEM-768 + X25519, draft-connolly-cfrg-xwing-kem-11) + HKDF-SHA-256 + AES-256-GCM | contacts wraps v3 (W7c), PRF devices |
| `XWING768+ECDHP256-HKDF256-A256GCM` | X-Wing encapsulation AND ephemeral-static ECDH P-256 with the device's non-extractable key, HKDF-SHA-256 over both shared secrets (info binds the algorithm, chain, wallet, epoch, device id, the X-Wing ciphertext by SHA-256 and the ephemeral key) + AES-256-GCM | contacts wraps of local (non-PRF) devices (W7d) |
| `MLKEM768-X25519` | device key: X-Wing alone | contacts enrollments of PRF devices (W7c) |
| `MLKEM768-X25519+ECDH-P256` | device key: an X-Wing key and a P-256 ECDH key, both signed by the binding | contacts enrollments of local devices (W7d); the W7c local X-Wing-only form is refused |

A new algorithm gets a new id; an id is never reused for a different construction.

## 6. Libraries

| Library | Version | Use | Audit |
|---|---|---|---|
| `@noble/curves` | 1.9.7 (app) | P-256, Ed25519, X25519 | see the author's README |
| `@noble/post-quantum` | **0.7.1, pinned exactly**, integrity `sha512-+P9981IiAnVh+rmcubozzVwrEy3XsN/tMhTnvsjV9VDaYpOnNCqWqKo2FLWxbu92YHfjGIlE5XnW175UK+ln+Q==`, publisher `paulmillr` (the only npm maintainer); depends on `@noble/curves`, `@noble/hashes`, `@noble/ciphers` 2.4.0 exactly | X-Wing (`ml_kem768_x25519`) where the browser has no native ML-KEM | **Not independently audited.** The author's README (github.com/paulmillr/noble-post-quantum) says "The library has not been independently audited yet" and that version 0.6.1 (April 2026) was **self-audited**; 0.7.1 is later than that. An independent ACVP-based reproducibility study against NIST vectors exists for 0.7.0 (arXiv 2608.13784), which the README itself says is "not an audit". The README also says the pure-JS code "does not claim constant-time execution". |

Why 0.7.1 rather than the self-audited 0.6.1: 0.7.1 pins its noble dependencies exactly (0.6.1
uses `~2.2.0` ranges), and the reproducibility study covers 0.7.0. Neither has an independent
audit. Using the browser's native ML-KEM where available (WICG "Modern Algorithms in the Web
Cryptography API", a Community Group draft of 23 October 2026, not a W3C standard) reduces reliance
on the JS code. Today that reduction is small: Chromium 159 has native `MLKEM768-X25519` but cannot store
its keys in IndexedDB, so it runs only encapsulation natively and keeps device keys on the JS path;
Firefox 159 and WebKit have no native ML-KEM. **Commissioning an independent audit, or switching to an audited implementation,
is an open item before mainnet.**

## 7. Sources

- NIST FIPS 203, Module-Lattice-Based Key-Encapsulation Mechanism Standard: https://csrc.nist.gov/pubs/fips/203/final
- NIST FIPS 204, Module-Lattice-Based Digital Signature Standard: https://csrc.nist.gov/pubs/fips/204/final
- NIST SP 800-38D, GCM: https://csrc.nist.gov/pubs/sp/800/38/d/final
- NIST IR 8547 (draft), Transition to Post-Quantum Cryptography Standards: https://csrc.nist.gov/pubs/ir/8547/ipd
- RFC 5869 (HKDF), RFC 7748 (X25519), RFC 8032 (Ed25519), RFC 8439 (ChaCha20-Poly1305): https://www.rfc-editor.org/
- X-Wing, draft-connolly-cfrg-xwing-kem-11: https://datatracker.ietf.org/doc/html/draft-connolly-cfrg-xwing-kem-11 (draft-11 (23 September 2026) differs from draft-10 only editorially: the date, an author's affiliation and the line-wrapping of the X25519 base point's hex. The construction, the sizes and the Appendix C test vectors are byte-for-byte the same, so nothing in Niara's wraps changes; its vectors are unit-tested in `app/test/xwing-vectors.test.ts` and in every engine by `app/e2e/browser-compat.spec.ts`)
- Hybrid ML-KEM in TLS, draft-ietf-tls-ecdhe-mlkem: https://datatracker.ietf.org/doc/draft-ietf-tls-ecdhe-mlkem/
- Vercel, "Vercel now supports post-quantum cryptography" (changelog, 7 Nov 2025): https://vercel.com/changelog/post-quantum-crypto
- Vercel docs, Encryption and TLS (X25519MLKEM768 by default for TLS 1.3): https://vercel.com/docs/cdn-security/encryption
- Upstash blog, "Post-Quantum TLS Is Live on Every Upstash Product" (8 Dec 2026): https://upstash.com/blog/post-quantum-tls-is-live-on-every-upstash-product
- Alchemy blog, "How Alchemy is preparing for post-quantum cryptography" (19 Nov 2026): https://www.alchemy.com/blog/alchemy-post-quantum-cryptography
- Vercel blog, "Vercel's response to the NSA guidance on post-quantum cryptography" (3 Dec 2026; incoming default since 2025-11-07, outgoing rollout in progress): https://vercel.com/blog/vercels-response-to-the-nsa-guidance-on-post-quantum-cryptography
- W3C Web Authentication Level 3: https://www.w3.org/TR/webauthn-3/
- W3C Web Cryptography API: https://www.w3.org/TR/WebCryptoAPI/
- WICG, Modern Algorithms in the Web Cryptography API: https://wicg.github.io/webcrypto-modern-algos/
- MDN, SubtleCrypto: https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto
- noble-post-quantum README (audit statement): https://github.com/paulmillr/noble-post-quantum
