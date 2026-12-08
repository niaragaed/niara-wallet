# Contacts, end-to-end encrypted (W7)

Status: design for W7, testnet only. Replaces the plaintext store `niara-wallet:contacts:<wallet>`
(an Upstash hash of signed but readable contact records, `app/src/lib/contacts.ts`).

Founder decision: Niara must not be able to read a wallet's contacts.

## 1. Threat model

| Adversary | Before W7 | After W7 |
|---|---|---|
| **Operator / database reader** (Upstash token holder, Niara staff, a subpoena of the store) | Reads every name, payment key and address. | Sees only ciphertext and the metadata in §7. Cannot decrypt: no key the server holds opens the data key. |
| **Database leak** (a dump of the store) | Same as above, published. | Same as the operator. |
| **Database tampering** (edit, swap, replay) | Detected per record (owner signature). | Detected: the whole vault is signed by an owner device over its ciphertext (§3.4), and AES-GCM authenticates every box and wrap. A rollback to an older vault that is still validly signed is refused when this browser already saw a newer one (§3.5). |
| **Removed device** (lost or sold phone, removed through the D3 flow) | Could read the store while its old session lasted. | Keeps whatever it decrypted before removal (unavoidable), but the removal rotates the data key (§4), so it cannot read anything written afterwards. |
| **XSS / malicious code from the origin** | Full access. | **Not protected.** The page decrypts in JavaScript; script running in the origin (an XSS bug, or a compromised Niara server serving modified code) can read the data key while the page is open. Mitigations: CSP (`app/src/lib/security/csp.ts`), non-extractable keys at rest, and no plaintext at rest. End-to-end encryption in a web app protects data **at rest on the server**, not against the server's own code. |
| **Key substitution by the server** (it lists its own ECDH key as one of your devices' keys, to be granted DK) | — | Refused (W7b, §3.5): a key counts only with a WebAuthn assertion of that device's own passkey over the key and its credential id hash, verified by the granting device against the device's **active** on-chain key and credential. Nothing is wrapped for a key that fails. The server can still hide a device's record, which delays its grant (denial of service, not disclosure). |
| **Other sites** | — | Same-origin policy: IndexedDB and WebAuthn credentials are bound to the origin. |

Out of scope: a malicious authenticator, a compromised OS or browser, traffic analysis beyond §7.

## 2. Key hierarchy

```
DK   data key, 256 random bits, one per wallet per epoch (AES-256-GCM)
 ├── box:   AES-GCM(DK) of the whole contact list (favourites included)
 └── wraps: one per recipient device key, ECDH-ES + HKDF + AES-GCM(DK)

Device key (one per enrolled browser / passkey): a P-256 ECDH key pair
 ├── "prf":   private key derived from the passkey's WebAuthn PRF output (reproducible on any
 │            authenticator that holds the same, synced passkey)
 └── "local": random, generated non-extractable by WebCrypto, kept in this browser's IndexedDB

LK   local key, AES-256-GCM, generated non-extractable, IndexedDB: encrypts this browser's cache
```

**Why device keys are ECDH key pairs, not symmetric keys.** The brief names "a key derived (HKDF)
from the PRF output" and "a non-extractable AES-GCM key in IndexedDB" as the device wraps, and also
asks that removing a device re-wraps the data key "for the remaining devices only". With symmetric
device keys, only the device itself can produce its wrap (its PRF output exists only on its own
authenticator; its IndexedDB key only in its own browser), so the device doing a removal could
never re-wrap for the others, and a newly joined device could never be granted the key. Making
each device key an ECDH key pair keeps both of the brief's roots (HKDF of the PRF output; a
non-extractable key in IndexedDB) and lets **any** device holding DK wrap it for any other device's
**public** key. That is what makes rotation (§4) and new-device grants (§5) possible.

### 2.1 PRF device key

- Request: `navigator.credentials.get({ publicKey: { …, allowCredentials: [this device's passkey],
  extensions: { prf: { eval: { first: SALT } } } } })` with
  `SALT = SHA-256("niara-wallet:contacts-prf:v1" || wallet)`. The client hashes the salt again
  with the context string `"WebAuthn PRF" || 0x00` before it reaches the authenticator's
  `hmac-secret`, and returns 32 bytes in `getClientExtensionResults().prf.results.first`
  ([W3C WebAuthn L3, PRF extension](https://www.w3.org/TR/webauthn-3/#prf-extension)).
- The PRF output depends only on the credential and the salt, so a synced passkey (the same
  credential on a new phone) gives the same device key (same spec section).
- `d = mapHashToField(HKDF-SHA256(ikm = prf, salt = wallet, info = "niara-wallet:contacts-device-ecdh:v1", 48 bytes), n)`;
  the public point is computed with `@noble/curves`; the private key is imported as a
  **non-extractable** ECDH `CryptoKey` from JWK
  ([MDN SubtleCrypto.importKey](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/importKey),
  [MDN HKDF params](https://developer.mozilla.org/en-US/docs/Web/API/HkdfParams)) and kept in IndexedDB
  so later visits need no prompt. The PRF bytes and `d` are dropped after import and never logged.
- New passkeys are created with `extensions: { prf: {} }`, which security keys need to enable PRF
  at creation (same spec section). Passkeys created before W7 are asked at assertion time; if the
  authenticator returns no PRF result, the device falls back to a local key.
- Feature detection is never assumed: `PublicKeyCredential.getClientCapabilities()` is used only
  as a hint (`"extension:prf"`,
  [W3C WebAuthn L3, getClientCapabilities](https://www.w3.org/TR/webauthn-3/#dom-publickeycredential-getclientcapabilities),
  [MDN](https://developer.mozilla.org/en-US/docs/Web/API/PublicKeyCredential/getClientCapabilities_static)),
  because a supporting client can still sit in front of an authenticator without PRF. The real
  check is the presence of `prf.results.first` in the assertion's extension results
  ([MDN WebAuthn extensions: prf](https://developer.mozilla.org/en-US/docs/Web/API/Web_Authentication_API/WebAuthn_extensions#prf)).

### 2.2 Local device key

`crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"])`: the
private key cannot be exported, not even by the app
([MDN generateKey](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/generateKey),
[MDN CryptoKey.extractable](https://developer.mozilla.org/en-US/docs/Web/API/CryptoKey/extractable)).
`CryptoKey` objects are serializable and are stored in IndexedDB as opaque handles
([MDN CryptoKey](https://developer.mozilla.org/en-US/docs/Web/API/CryptoKey),
[W3C WebCrypto, CryptoKey interface (serializable)](https://www.w3.org/TR/WebCryptoAPI/#cryptokey-interface)).
Some engines have refused to store non-extractable keys in the past; if the `put` fails, that
browser is treated as having no device storage (§6).

## 3. Formats

All integers little-endian; `str(s) = u32 len || utf8`; base64url without padding on the wire.

### 3.1 Plaintext (inside the box only)

```json
{ "v": 1, "contacts": [ { "id", "name", "kind": "address"|"alias", "target", "address", "fav": bool, "at": unixSec } ] }
```
Each entry is checked with the existing rules (`validateContactFields`: 1–32 characters, no
control characters, never 9+ digits, normalized payment key). At most 200 contacts. The JSON is
padded with spaces to a multiple of 1 KiB before encryption (§7).

### 3.2 Box

`{ v: 1, iv, ct }`: AES-256-GCM
([MDN AesGcmParams](https://developer.mozilla.org/en-US/docs/Web/API/AesGcmParams)), a fresh
random 96-bit `iv` on **every** write, 128-bit tag,
`AAD = "niara-wallet:contacts-box:v1" || str(chainTag) || wallet || u32 epoch || u32 seq`.
Binding `seq` stops the server from pairing an old box with a new header.

### 3.3 Wrap (one per recipient)

```
eph            fresh ephemeral ECDH P-256 key pair per wrap
shared         = ECDH(eph.private, recipient.public)         (deriveBits, 256 bits)
info           = "niara-wallet:contacts-wrap:v1" || str(chainTag) || wallet || u32 epoch
KEK            = HKDF-SHA256(ikm = shared, salt = eph.pub || recipient.pub, info) → AES-256-GCM
wrap           = { to: recipient.pub (65 B), eph: eph.pub (65 B), iv, ct = AES-GCM(KEK, iv, DK, AAD = info) }
```
([MDN deriveBits / ECDH](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/deriveBits),
[MDN deriveKey / HKDF](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/deriveKey))

### 3.4 Vault (the only server record of the list)

```
{ v: 1, wallet, epoch, seq, wraps: Wrap[], box: Box, at, nonce, message, proof }
message = "niara-wallet:contacts-vault:v1" || str(chainTag) || wallet || u32 epoch || u32 seq
          || SHA-256(u32 n || each wrap sorted by `to`: to || eph || iv || str(ct) || box.iv || str(box.ct))
          || i64 at || nonce(32)
```
`proof` is the existing owner `WriteProof` (`charge-verify.ts`): a passkey assertion, or the
12-hour charges session key with its passkey delegation. Agents can never write. The server
recomputes `message`, consumes the single-use nonce, checks the proof against the wallet's
on-chain device keys, and stores the vault only if `seq` is exactly the stored `seq + 1`
(compare-and-set under a lock). Readers verify the same signature against the chain, so
**the ciphertext is signed** and a bad signature or a bad GCM tag is refused.

### 3.5 Recipient (a device key's enrollment)

```
{ device: passkey (33 B, compressed), cred: SHA-256(credential id) (32 B), pub: 65 B, kind: "prf"|"local", at, nonce, message, proof }
message = "niara-wallet:contacts-recipient:v2" || str(chainTag) || wallet || device || cred || pub || u8 kind || i64 at || nonce
```
**The device-key binding (W7b).** The proof must be a WebAuthn assertion of **that** device's own
passkey over `message` (a session-key signature is not accepted here), and `device` with `cred`
must be a device **active on-chain now**, with that same `credential_id_hash`. Before wrapping DK
for any key (first vault, grant, rotation), the device doing it checks all of this against the
chain itself (`recipientValid` in `app/src/lib/contacts-crypto.ts`, called by `validRecipients` in
`contacts-engine.ts`); the server checks the same on write (`writeRecipient` in
`app/src/lib/server/contacts-vault-api.ts`), but security rests on the reader's check. So the
server cannot slip in its own public key, swap a device's key, or get a removed device granted.

Signing the binding needs a passkey prompt, so it happens only on a user action (unlock, a
change); a background sync with no valid binding for this browser's key answers "locked" and writes
nothing. Unlock keeps an existing key and only signs its binding. With PRF, unlocking takes two
prompts (PRF output first, then the binding over the key derived from it), once per browser.
v1 records (no `cred`, or signed by a session key) are no longer valid: each device signs its v2
binding at its next unlock; until then the next rotation leaves it out and it is granted again
automatically afterwards.

### 3.6 Server keys

```
niara-wallet:contacts-vault:<wallet>        string: Vault JSON (no TTL)
niara-wallet:contacts-recipients:<wallet>   hash: pub hex → Recipient JSON (no TTL)
niara-wallet:contacts:<wallet>              the old plaintext hash: read only for migration, then DEL
```

### 3.7 This browser (IndexedDB database `niara-wallet-contacts`)

```
device[wallet] = { device, kind, pub, privateKey: CryptoKey (ECDH, non-extractable), lk: CryptoKey (AES-GCM, non-extractable) }
cache[wallet]  = { iv, ct = AES-GCM(lk, { epoch, seq, dk, contacts }) }
```
Activity names and receipts read the cache, so names show without the charges session and
without the network. Nothing in localStorage; no plaintext at rest anywhere. The highest `seq`
seen is kept inside the cache: a vault with a lower `seq` is refused (rollback).

## 4. Rotation (device removal, D3)

After the removal is confirmed on-chain, the removing device:
1. reads the vault and the recipients, decrypts with the current DK;
2. generates DK′, `epoch + 1`, re-encrypts the list (fresh IV);
3. wraps DK′ only for recipients whose proof verifies and whose device is still on the wallet;
4. writes the vault (`seq + 1`). The server also drops recipient records of devices that are no
   longer on the wallet.

If step 4 fails (offline, or the removal needed co-signers and completed on another device),
nothing is lost: **any** device that later opens contacts sees a wrap addressed to a device no
longer on the wallet and rotates first (self-healing). Until then the removed device can still
unwrap the old DK, but it never had a reason to see more than the list it already held.

## 5. Devices and fallbacks

| Situation | Behaviour |
|---|---|
| Passkey with PRF, synced to a new phone | Derives the same device key → opens DK directly (one passkey prompt per browser). |
| Newly joined device (new passkey) with or without PRF | No wrap yet: it enrolls its public key (signed) and shows "pending: open Niara on one of your other devices". The next device that opens contacts wraps DK for it automatically (founder decision, W7b): only for devices active on-chain whose key binding verifies (§3.5); a removed device never. |
| Device without PRF and without a wrap, and no other device ever opens | Contacts unavailable, with the explanation. |
| Browser data cleared on a "local" device | Its device key is gone; it re-enrolls and waits for another device. **If it was the only device holding DK, the contacts are unrecoverable.** No recovery code (founder decision, W7b); instead, when the wallet's only device keeps its key in IndexedDB, Pay's contacts show "Adicione um segundo aparelho para não perder seus contatos / Add a second device so you don't lose your contacts". |
| No WebCrypto (`crypto.subtle` exists only in secure contexts, [MDN](https://developer.mozilla.org/en-US/docs/Web/API/Crypto/subtle)), no IndexedDB, or no WebAuthn | Contacts disabled with an explanation; payments keep working (paying by payment key, link, QR). |

**Device-to-device transfer (designed, not built in W7).** For a device that cannot wait for
another device to come online: the old device shows a QR with a fresh ephemeral ECDH public key
and a 6-digit check; the new device scans it, answers with its own ephemeral key through the
server (or a second QR), both derive `HKDF(ECDH)` and confirm the same short code on both screens
(protects against a substituted key), then the old device sends `AES-GCM(DK)` over that channel
and the new device wraps DK for its own device key and writes the vault. Same primitives as §3.3.

## 6. Migration from the plaintext store

On the first open by the owner with DK available (or when this device creates the vault):
1. `GET /api/charges/contacts` (charges session): the plaintext records; only those whose
   signature verifies are taken (the same set the app showed before W7).
2. Merge by id into the list, write the vault (`seq + 1`).
3. Read the vault back, decrypt it, and check that every migrated id is present with the same
   fields.
4. Only then `POST /api/charges/contacts-vault { action: "delete-legacy", seq, at, nonce, proof }`
   (owner-signed). The server checks the proof and that a vault with at least that `seq` exists,
   then runs exactly `DEL niara-wallet:contacts:<wallet>`.

Any failure keeps the plaintext hash and retries on the next open. Writing plaintext contacts is
refused from W7 on (`POST /api/charges/contacts` answers 410). W6 contacts still in a browser's
localStorage keep the one-time, explicit sync, now into the vault.

## 7. What the server still sees

- That a wallet uses contacts; vault size rounded up to 1 KiB of plaintext (about 4 to 5 contacts per step).
- Number of enrolled device keys and their public keys, which device (passkey, already public
  on-chain) enrolled each, and whether it is "prf" or "local".
- Write times, `seq` (number of edits), `epoch` (number of rotations), and the signer.
- Request metadata (IP, timing) for reads and writes, as for any request.
- Store backups or snapshots taken by the provider before the `DEL` are outside the app's control.

## 8. Open points

- **Recovery: decided, no recovery code (W7b).** A wallet whose only DK holders are "local"
  devices loses its contacts if all of them lose their browser data; the single-device notice (§5)
  asks the owner to add a second device.
- **Automatic grant: decided, yes (W7b)**, only for devices active on-chain whose key binding
  verifies (§3.5). Adding a device already needs the wallet's approval policy.
- The QR transfer of §5.
