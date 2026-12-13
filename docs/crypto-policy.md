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
| Transport: Vercel → Solana RPC (`SOLANA_RPC_URL`: Alchemy devnet in production; default `https://api.devnet.solana.com`) | TLS 1.3 | providers | Public data mostly (chain reads, signed transactions), but request patterns link IPs and wallets. **Not protected (classical X25519).** Alchemy's migration is partial: hybrid key exchange is live "on routes served through our edge provider, including our dashboard, sign-in and app APIs" and being extended "across the rest of our stack"; the post names no RPC host as migrated ([Alchemy blog, 19 Nov 2026](https://www.alchemy.com/blog/alchemy-post-quantum-cryptography)). The check confirms it for Solana devnet: on 2026-12-13, from Node.js 26.15.0 and 22.23.4, `solana-devnet.g.alchemy.com` refused a TLS 1.3 handshake offering only X25519MLKEM768 (handshake-failure alert) and negotiated X25519 with the default groups. For comparison, the public `api.devnet.solana.com` accepted X25519MLKEM768. The build log line names the configured host and its verdict; until Alchemy's RPC hosts accept the hybrid this link stays classical |

### 3.5.1 Checking the server-side links (W7f)

`scripts/pq-tls-check.mjs` opens three TLS 1.3 handshakes to port 443 of the hosts of
`KV_REST_API_URL` (or `UPSTASH_REDIS_REST_URL`) and `SOLANA_RPC_URL`, and of any hostname given as an
argument: one offering **only** X25519MLKEM768 (success proves this Node.js can offer it and the server
accepts it: a server that does not would ask for a group that was not offered and the handshake
fails), one with Node's default groups (what the app's `fetch` offers), and one offering only X25519
(the control). It prints hostnames, `process.versions.node` and `process.versions.openssl`, never a
path, query, token or key, sends no HTTP request and always exits 0.

It runs at the start of every Vercel build (`app/package.json`: `node ../scripts/pq-tls-check.mjs; next build`;
the `;` means neither a failure nor a missing file stops the build). In the build log, look for:

    [pq-tls-check] RESULT node=<version> openssl=<version> kv=<host>:<verdict> rpc=<host>:<verdict>

`pq-accepted`: the hybrid is negotiated; `pq-refused`: the host speaks TLS 1.3 but not the hybrid;
`client-cannot-offer`: that OpenSSL lacks the group; `unreachable`: no handshake at all. The build
runs on Vercel's build image with the project's Node.js version (26.x), not inside a Function, so
it shows what that Node.js and the provider negotiate from Vercel's network. That a Function on the
same Node.js version offers the same default groups is expected but **(unconfirmed)**: Vercel says it
is still rolling X25519MLKEM768 out for outgoing TLS from its managed runtimes (blog, 3 Dec 2026). Local run (2026-12-13, Node.js 26.15.0, OpenSSL 3.5.10):
`solana-devnet.g.alchemy.com` pq-refused; `api.devnet.solana.com` and `console.upstash.com`
pq-accepted, default groups negotiated `X25519MLKEM768`.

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
| TLS | browser → Vercel: X25519MLKEM768 by default since 2025-11-07 (§3.5); Vercel → Upstash: supported by Upstash and offered by Node.js 26, to be confirmed by the Vercel build log; Vercel → Alchemy devnet RPC: classical (refused the hybrid on 2026-12-13) | read the `[pq-tls-check] RESULT` line of the next production build (§3.5.1); for the RPC, a provider whose RPC hosts negotiate X25519MLKEM768, or Alchemy completing its migration | before mainnet |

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
