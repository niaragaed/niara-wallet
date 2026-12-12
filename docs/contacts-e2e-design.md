# Contacts, end-to-end encrypted (W7)

Status: W7, with the device-key binding of W7b, the post-quantum wraps, export and delete-all of
W7c (§9, §10), and the W7d review fixes (§11: local devices wrapped with X-Wing + a non-extractable
P-256 key; delete-all needs the passkey; `docs/crypto-policy.md`). Testnet only. Replaces the plaintext store `niara-wallet:contacts:<wallet>`
(an Upstash hash of signed but readable contact records, `app/src/lib/contacts.ts`).

Founder decision: Niara must not be able to read a wallet's contacts.

## 1. Threat model

| Adversary | Before W7 | After W7 |
|---|---|---|
| **Operator / database reader** (Upstash token holder, Niara staff, a subpoena of the store) | Reads every name, payment key and address. | Sees only ciphertext and the metadata in §7. Cannot decrypt: no key the server holds opens the data key. |
| **Database leak** (a dump of the store) | Same as above, published. | Same as the operator. |
| **Database tampering** (edit, swap, replay) | Detected per record (owner signature). | Detected: the whole vault is signed by an owner device over its ciphertext (§3.4), and AES-GCM authenticates every box and wrap. A rollback to an older vault that is still validly signed is refused when this browser already saw a newer one (§3.5). |
| **Removed device** (lost or sold phone, removed through the D3 flow) | Could read the store while its old session lasted. | Keeps whatever it decrypted before removal (unavoidable), but the removal rotates the data key (§4), so it cannot read anything written afterwards. |
| **XSS / malicious code from the origin** | Full access. | **Not protected while it runs.** The page decrypts in JavaScript; script running in the origin (an XSS bug, or a compromised Niara server serving modified code) can read the data key and the list while the page is open. What it can take **away** is limited (W7d, §11): on a local (non-PRF) device the wrap also needs a P-256 private key that is a non-extractable `CryptoKey`, so the X-Wing seed it may copy opens no later wrap offline. Mitigations: CSP (`app/src/lib/security/csp.ts`), non-extractable keys at rest, no plaintext at rest, delete-all only with the passkey. End-to-end encryption in a web app protects data **at rest on the server**, not against the server's own code. |
| **Harvest now, decrypt later** (the store's ciphertext recorded today, attacked with a future quantum computer) | — | Since W7c the data key is wrapped with **X-Wing** (ML-KEM-768 + X25519): recovering it needs breaking both ML-KEM and X25519. The W7 P-256 wraps are replaced at the next unlock under a **new** data key (§9). AES-256 keeps 128-bit strength against Grover. |
| **Key substitution by the server** (it lists its own device key as one of your devices' keys, to be granted DK) | — | Refused (W7b, §3.5): a key counts only with a WebAuthn assertion of that device's own passkey over the key and its credential id hash, verified by the granting device against the device's **active** on-chain key and credential. Nothing is wrapped for a key that fails. The server can still hide a device's record, which delays its grant (denial of service, not disclosure). |
| **Other sites** | — | Same-origin policy: IndexedDB and WebAuthn credentials are bound to the origin. |

Out of scope: a malicious authenticator, a compromised OS or browser, traffic analysis beyond §7.

## 2. Key hierarchy

```
DK   data key, 256 random bits, one per wallet per epoch (AES-256-GCM)
 ├── box:   AES-GCM(DK) of the whole contact list (favourites included)
 └── wraps: one per recipient device key, X-Wing encapsulation + HKDF + AES-GCM(DK)   (W7c)

Device key (one per enrolled browser / passkey): an X-Wing (MLKEM768-X25519) key pair   (W7c;
W7 used P-256 ECDH, §9)
 ├── "prf":   the 32-byte X-Wing seed derived from the passkey's WebAuthn PRF output (reproducible
 │            on any authenticator that holds the same, synced passkey)
 └── "local": random; native WebCrypto: generated non-extractable; JS: a random seed kept sealed
              under LK, in this browser's IndexedDB; W7d: PLUS a P-256 ECDH key pair, private key
              generated non-extractable (MLKEM768-X25519+ECDH-P256). Its wrap needs both (§3.3)

LK   local key, AES-256-GCM, generated non-extractable, IndexedDB: encrypts this browser's cache
```

**Why device keys are key pairs (ECDH in W7, a KEM since W7c), not symmetric keys.** The brief names "a key derived (HKDF)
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
- W7c: `seed = HKDF-SHA256(ikm = prf, salt = wallet, info = "niara-wallet:contacts-device-xwing:v3", 32 bytes)`,
  the X-Wing seed. With native WebCrypto whose keys this browser can store (§3.7) it is imported
  with `importKey("raw-seed", seed, "MLKEM768-X25519", false, ["decapsulateBits"])`
  (**non-extractable**) and wiped; otherwise the JS X-Wing derives the key pair from it and the
  seed is kept sealed under LK (§3.7). Kept in
  IndexedDB so later visits need no prompt. The PRF bytes are never logged
  ([MDN HKDF params](https://developer.mozilla.org/en-US/docs/Web/API/HkdfParams)).
- W7 (read only, for the upgrade): `d = mapHashToField(HKDF-SHA256(prf, salt = wallet, info =
  "niara-wallet:contacts-device-ecdh:v1", 48 bytes), n)`, a P-256 key. An unlock with PRF derives
  it too, in memory only, so a new browser on a PRF passkey can upgrade a W7 vault (§9).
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

W7c: with native WebCrypto whose keys this browser can store (§3.7),
`crypto.subtle.generateKey("MLKEM768-X25519", false, ["encapsulateBits", "decapsulateBits"])`; the
private key cannot be exported, not even by the app. Otherwise (the JS path), a random 32-byte seed sealed with AES-256-GCM under LK; the seed is in
memory while the page uses it (W7 used `generateKey({ name: "ECDH", namedCurve: "P-256" }, false,
["deriveBits"])`)
([MDN generateKey](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/generateKey),
[MDN CryptoKey.extractable](https://developer.mozilla.org/en-US/docs/Web/API/CryptoKey/extractable)).
`CryptoKey` objects are serializable and are stored in IndexedDB as opaque handles
([MDN CryptoKey](https://developer.mozilla.org/en-US/docs/Web/API/CryptoKey),
[W3C WebCrypto, CryptoKey interface (serializable)](https://www.w3.org/TR/WebCryptoAPI/#cryptokey-interface)).
Some engines have refused to store non-extractable keys in the past; if the `put` fails, that
browser is treated as having no device storage (§6).

W7d: a local device key is **two** key pairs, algorithm id `MLKEM768-X25519+ECDH-P256`: the X-Wing
pair above, and `generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"])`, whose
private key is **non-extractable** in every engine (ECDH P-256 `CryptoKey`s are stored and read
back from IndexedDB by Chromium, Firefox and WebKit: `docs/compatibility.md`). The data key is
wrapped for such a device with both (§3.3), so the X-Wing seed that the JS path decrypts into page
memory is not enough to open anything. PRF devices keep X-Wing only: their key is re-derived from
the passkey and is the same on every browser of a synced passkey, which a per-browser P-256 key
would break.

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

W7c: `{ alg: "A256GCM", iv, ct }`, with `AAD = "niara-wallet:contacts-box:v2" || str("A256GCM") ||
str(chainTag) || wallet || u32 epoch || u32 seq`. W7 (v1): `{ iv, ct }`, AAD below. AES-256-GCM
([MDN AesGcmParams](https://developer.mozilla.org/en-US/docs/Web/API/AesGcmParams)), a fresh
random 96-bit `iv` on **every** write, 128-bit tag,
`AAD = "niara-wallet:contacts-box:v1" || str(chainTag) || wallet || u32 epoch || u32 seq`.
Binding `seq` stops the server from pairing an old box with a new header.

### 3.3 Wrap (one per recipient)

W7c (`alg: "XWING768-HKDF256-A256GCM"`):

```
to             = SHA-256(recipient X-Wing public key, 1216 B)                     (32 B, hex)
(ss, kem)      = X-Wing.Encaps(recipient.pub)            ss 32 B, kem 1120 B (ML-KEM 1088 || X25519 32)
info           = "niara-wallet:contacts-wrap:v3" || str(alg) || str(chainTag) || wallet || u32 epoch || to
KEK            = HKDF-SHA256(ikm = ss, salt = SHA-256(kem || recipient.pub), info) → AES-256-GCM
wrap           = { alg, to, kem, iv, ct = AES-GCM(KEK, iv, DK, AAD = info) }
```
X-Wing is draft-connolly-cfrg-xwing-kem-11 (an Internet-Draft; draft-11 (23 September 2026) differs from draft-10 only editorially: the date, an author's affiliation and the line-wrapping of the X25519 base point's hex. The construction, the sizes and the Appendix C test vectors are byte-for-byte the same, so nothing in Niara's wraps changes). Its Appendix C vectors run in the unit tests (`app/test/xwing-vectors.test.ts`: keygen from the seed, encapsulation with the fixed randomness, decapsulation, on `@noble/post-quantum` and through `contacts-kem.ts`) and in every browser (`app/e2e/browser-compat.spec.ts`, native too where offered). The WICG "Modern Algorithms in the
Web Cryptography API" draft names it `MLKEM768-X25519` (`encapsulateBits` / `decapsulateBits`).
`app/src/lib/contacts-kem.ts` uses the browser's own implementation when
`SubtleCrypto.supports()` reports every operation **and** a known-answer check against the JS
implementation passes; otherwise `@noble/post-quantum` 0.7.1 (not independently audited:
`docs/crypto-policy.md` §6). Both give the same bytes. A wrong ciphertext does not throw (ML-KEM's
implicit rejection): the GCM tag fails instead.

W7d, local devices (`alg: "XWING768+ECDHP256-HKDF256-A256GCM"`):

```
to             = SHA-256(recipient X-Wing public key 1216 B || recipient P-256 public key 65 B)   (32 B, hex)
(ss1, kem)     = X-Wing.Encaps(recipient.pub)                       ss1 32 B, kem 1120 B
eph            = a fresh ephemeral ECDH P-256 key pair per wrap      eph.pub 65 B (uncompressed)
ss2            = ECDH(eph.private, recipient.ec)                     (deriveBits, 256 bits)
info           = "niara-wallet:contacts-wrap-local:v1" || str(alg) || str(chainTag) || wallet || u32 epoch
                 || to || SHA-256(kem) || str(eph.pub)
KEK            = HKDF-SHA256(ikm = ss1 || ss2, salt = SHA-256(recipient.pub || recipient.ec), info) → AES-256-GCM
wrap           = { alg, to, kem, eph, iv, ct = AES-GCM(KEK, iv, DK, AAD = info) }
```
The algorithm id, the wallet, the epoch, the device id (`to`), the X-Wing ciphertext and the
ephemeral P-256 key are all bound in `info` (and so in the AAD). The X-Wing ciphertext enters by
its SHA-256: HKDF implementations cap `info` at 1024 bytes (Node's and OpenSSL's among them) and
the ciphertext alone is 1120. Opening needs **both** shared secrets: the X-Wing secret (the seed or
the native key) and the device's P-256 private key, a non-extractable `CryptoKey` used through
`deriveBits`. Whoever lacks either gets a key that fails the GCM tag. Against a quantum attacker
who later breaks P-256, the wrap is still X-Wing; against an attacker who copied the X-Wing seed,
it is still ECDH with a key that never left the browser.

W7 (v1, read only):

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

W7c: `{ v: 2, … }` with `message = "niara-wallet:contacts-vault:v2" || … || SHA-256(u32 n || each
wrap sorted by to: str(alg) || to || str(kem) || [str(eph), local wraps only, W7d] || iv || str(ct)
|| str(box.alg) || box.iv || str(box.ct)) || …`: the algorithm ids are signed with the ciphertext
(an X-Wing wrap hashes exactly as in W7c, so W7c signatures still verify). Readers (and the server)
refuse an id they do not know (`unknown-alg`), including a missing one. W7 (v1):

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

W7c (binding v3): `{ alg: "MLKEM768-X25519", device, cred, pub: X-Wing public key (1216 B,
base64url), kind, at, nonce, message, proof }` with `message = "niara-wallet:contacts-recipient:v3"
|| str(chainTag) || wallet || device || cred || str(alg) || str(pub) || u8 kind || i64 at || nonce`.
The passkey signs the **whole** X-Wing public key, so both its ML-KEM-768 half and its X25519 half,
and the algorithm id. v2 records (P-256 keys) are refused by readers and pruned by the server.
W7d, local devices: `{ alg: "MLKEM768-X25519+ECDH-P256", …, pub, ec: P-256 public key (65 B,
uncompressed, base64url), kind: "local", … }`, the same domain (v3) with `str(ec)` signed right
after `str(pub)`: the passkey signs **both** public keys. Readers and the server require
`kind: "prf"` with `MLKEM768-X25519` and `kind: "local"` with `MLKEM768-X25519+ECDH-P256`; any
other id, and a local record in the W7c X-Wing-only form, is refused (`unknown-alg`) and pruned.
W7b (v2), for reference:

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
niara-wallet:contacts-vault:<wallet>        string: Vault JSON (v2; a W7 v1 until upgraded), or the
                                            "Delete all contacts" tombstone (no TTL)
niara-wallet:contacts-recipients:<wallet>   hash: recipient id (SHA-256 of the X-Wing key, followed by the P-256 key for a local device, hex) → Recipient JSON (no TTL)
niara-wallet:contacts:<wallet>              the old plaintext hash: read only for migration, then DEL
```

### 3.7 This browser (IndexedDB database `niara-wallet-contacts`)

```
device[wallet] = { v: 3, kind, alg, pub (X-Wing),
                   secret: { kind: "native", key: CryptoKey (MLKEM768-X25519, non-extractable) }
                         | { kind: "js", iv, ct = AES-GCM(lk, seed, AAD = "niara-wallet:contacts-device-seed:v3|" + wallet) },
                   ec?: { pub, key: CryptoKey (ECDH P-256, non-extractable) }   local devices (W7d)
                   lk: CryptoKey (AES-GCM, non-extractable),
                   legacy?: { kind, pub, privateKey (W7 ECDH, non-extractable) }   until the upgrade (§9)
                   previous?: { kind, alg, pub, secret }   the W7c key replaced at a rekey (§11), until
                                                          the vault no longer names it }
(W7 records were { kind, pub, privateKey, lk }: read as the legacy key only.)
cache[wallet]  = { iv, ct = AES-GCM(lk, { epoch, seq, dk, contacts }) }
```
A native key is stored only where the engine keeps it: once per page the app writes a throwaway
native MLKEM768-X25519 key to this database and reads it back (`nativeKemKeysPersist`,
`contacts-local.ts`). **Chromium 159 fails that check** (measured, `docs/compatibility.md` §3): it
implements the algorithm, but IndexedDB and `structuredClone` give an ML-KEM `CryptoKey` back as
`null` (private, public and even extractable keys; ECDH and AES keys come back fine). There new
device keys take the JS path (the seed sealed under LK) and only encapsulation, which needs no
stored key, runs natively. Without that check a native key would vanish at every reload.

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
- W7c: the JS X-Wing (`@noble/post-quantum` 0.7.1) has **no independent audit** and does not claim
  constant-time execution; on the JS path the X-Wing seed is in page memory while contacts are open
  (it is sealed at rest). W7d: on local devices that seed alone opens nothing (§11); on PRF devices
  it is re-derivable from the passkey anyway, which is the PRF design. An audit, or native ML-KEM in every engine, is open before mainnet.
  Chromium 159 has native ML-KEM but cannot store its keys (§3.7), so today every engine keeps the
  device key on the JS path; the native key is picked up automatically once an engine stores it.
- W7c: the bindings and the vault signature stay WebAuthn ES256 / P-256 (forgeable only once a
  quantum computer exists, not a harvest-now risk); see `docs/crypto-policy.md` §4.
- W7c: delete the read-only v1 code once no v1 vault is left in the store.
- W7d: devices still accepted a "Delete all" tombstone signed by the charges session key on read.
  Closed in W7e (§10): readers and the server refuse it. Run `scripts/contacts-tombstones.ts`
  against the production store to see how many such tombstones are left (none needs a manual fix).

## 9. Post-quantum upgrade (W7c)

A W7 vault (v1, P-256 wraps) is upgraded by the first device that **unlocks** (a user action: it
signs its v3 binding) while holding its W7 key: the key kept in IndexedDB, or, with PRF, derived
again from this unlock's PRF output (in memory only). In **one** write it opens the v1 vault, and
writes v2 with a **new random data key** at `epoch + 1`, wrapped with X-Wing only for the keys whose
v3 binding verifies; then it forgets the W7 key. Re-wrapping the old data key first and rotating
after would leave a moment with the old key under new wraps: doing both in one write never does.

- The server refuses a v2 vault that replaces a v1 vault (or a deletion) **without** a higher epoch,
  and prunes every W7b (P-256) enrollment on the next write.
- Afterwards nothing in the store opens with a v1 wrap: the v1 vault was overwritten, and its data
  key (all a v1 wrap could ever yield) does not open the v2 box. Copies of the old ciphertext in
  provider backups are outside this design (`docs/crypto-policy.md` §4).
- A device without its W7 key waits (`pending`) until a device that has one upgrades the vault;
  then it is granted automatically like any new device (§5).
- Two devices holding W7 keys can upgrade at the same time (W7d). The vault write is conditional on
  the version read (`prevSeq`), so one wins and the other gets 409 (`VaultConflict`); `sync` then
  starts again from what the server holds, up to 3 times: the loser opens the winner's v2 vault (it
  is wrapped for it when its v3 enrollment was already stored, else it waits and is granted), so it
  joins the winner's epoch and nothing is lost (each write carries the list just read). Every device
  forgets its W7 key at its first ready sync on a v2 vault, not only the one that upgraded.
- Checked in real browsers (Chromium, Firefox, WebKit) by `app/e2e/upgrade-w7.spec.ts`, with W7
  state made by the W7 app itself: one device, a device granted back, the concurrent upgrade, and a
  copy of the old W7 key opening its old wrap and box but nothing current.
- Measured in `app/test/contacts-pq.test.ts` ("upgrade: …"), what the server holds:
  - before: `{ v: 1, epoch: 2, seq: 5, wraps: 2 × { P-256 to (65 B), eph (65 B) }, box without alg }`
    and 2 W7b enrollments (P-256 public keys);
  - after: `{ v: 2, epoch: 3, seq: 6, wraps: [{ alg: "XWING768-HKDF256-A256GCM", to: 32-byte id,
    kem: 1120 B }], box: { alg: "A256GCM" } }` and 1 v3 enrollment (`MLKEM768-X25519`, 1216-byte key).

## 10. Export, delete all, restore (W7c)

- **Export contacts / Exportar contatos**: the list this device holds, as JSON
  (`app/src/lib/contacts-export.ts`: name, kind, payment key or address, favourite, last change,
  wallet, network, time), built in the page and saved through a download. Nothing goes to the
  network; the screen says that anyone with the file can read it.
- **Delete all contacts / Apagar todos os contatos** (after a confirmation): the owner signs
  `"niara-wallet:contacts-delete-all:v1" || str(chainTag) || wallet || u32 seq || u32 epoch || i64 at
  || nonce` with a WebAuthn assertion of **this device's passkey** (W7d: one prompt, the
  confirmation says so). The server refuses a tombstone signed by the 12-hour charges session key
  (`allowSession = false`, as for enrollments): that key sits in IndexedDB and signs without a
  prompt, so a script that took it (an XSS) could otherwise wipe every contact. W7c accepted the
  session key here. The server stores that **tombstone** in the vault's place at `seq + 1`
  (compare-and-set, never a lower epoch) and deletes every enrollment and any plaintext record. The
  tombstone holds no ciphertext and no key. Every device verifies it and clears its cached copy,
  even in a background sync. The next vault uses a new data key at a higher epoch; a replayed older
  vault is refused as a rollback.
- **Session-signed tombstones (W7e)**. W7c let the session key sign "Delete all"; W7d stopped the
  server from storing new ones but devices still obeyed old ones on read, so a server that colluded
  with a stolen session key could still have every device clear its contacts. Since W7e a deletion
  counts only when a device's passkey signed it, on every side:
  - **Readers** (`contacts-crypto.ts` `verifyTombstone`, `contacts-engine.ts` `stored`): a tombstone
    whose proof is not `passkey` is a **refused deletion**: it clears nothing. The device keeps its
    cached list and writes it back after the tombstone (seq `t.seq + 1`, a new data key at an epoch
    above both the tombstone's and its own), exactly like the restore below, so the next device reads
    the list again. A device with no cached list writes an empty vault after it. A tombstone older
    than the version this device last saw is a rollback, as before.
  - **Server**: writes were refused in W7d (`allowSession = false`). On read, `GET
    /api/charges/contacts-vault` no longer serves a session-signed tombstone as `deleted`: it sends
    `refusedDeletion: { seq, epoch }` (no proof, no nonce), the place the next vault goes after.
    Replacing it needs a higher epoch, as after any deletion.
  - **Transition**: a wallet whose stored record is a W7c session-signed tombstone is not stuck: its
    first device to sync writes a vault over it (above), which is also what an honest owner wants,
    since the W7c deletion was only ever signed by a key that signs without a prompt. A wallet whose
    contacts were deleted on purpose under W7c gets back the list a device still had cached; deleting
    again (passkey) removes it for good. `scripts/contacts-tombstones.ts` (read-only: SCAN and GET
    only; it prints the wallet address, seq, epoch, signing time and signer kind, never the signature,
    nonce, message or token) counts the session-signed tombstones left; the code needs none removed
    by hand. Run against production by the operator:
    `UPSTASH_REDIS_REST_URL=<url> UPSTASH_REDIS_REST_READONLY_TOKEN=<read-only token> node scripts/contacts-tombstones.ts`
    (exit code 2 while any is left).
- **Restore**: when the server returns no vault and no tombstone but this browser has a cached
  list, the device writes that list back under a new data key, after the version it last saw,
  instead of an empty vault (W7 would have overwritten the list with an empty one). The server
  accepts a first write at any `seq ≥ 1` when nothing is stored.

## 11. W7d: what a script can take away from a local device

The external review of W7c found that a local (non-PRF) device kept its X-Wing seed sealed under a
non-extractable AES key and decrypted it into JavaScript memory on every unlock: an XSS could copy
the seed and, with the vault ciphertext (the server serves it to any holder of the charges cookie,
and a copy can be kept), open **every later wrap for that device offline**, until the device was
removed. In W7b the device key was a non-extractable P-256 `CryptoKey`: usable only by the page
while it was open.

**The fix.** A local device key is now X-Wing **and** a non-extractable P-256 ECDH key, enrolled
together (binding v3 signs both public keys) and wrapped for with both (§3.3, id
`XWING768+ECDHP256-HKDF256-A256GCM`). PRF devices keep the X-Wing-only wrap (§2.2).

| What an XSS on a local device can do | W7c | W7d |
|---|---|---|
| Read the list and the current data key while it runs | yes | yes (unchanged: the page decrypts in JS) |
| Copy the X-Wing seed (JS path; every engine today, `docs/compatibility.md`) | yes | yes, but alone it opens nothing |
| Copy the P-256 private key | — (none) | **no**: non-extractable `CryptoKey`; `exportKey` and `structuredClone` out of the origin are refused |
| Open wraps written **after** it stopped running (new epochs, grants, rotations), offline | **yes**, with the seed, until the device is removed | **no**: each wrap needs an ECDH with the device's P-256 key, which only this browser's page can compute |
| Keep reading the box written under the data key it saw | until the next rotation | until the next rotation (unchanged) |
| Delete every contact with the session key it may take from IndexedDB | yes (W7c accepted the session key) | **no**: delete-all needs a passkey assertion (§10) |

Residual: an attacker who copied the seed **and** later breaks P-256 with a quantum computer could
open that device's wraps; post-quantum strength against a seed thief would need a non-extractable
ML-KEM key, which the app uses automatically wherever the engine can store one (none today:
Chromium 159 cannot, Firefox and WebKit have no native ML-KEM). Where it can, both halves are
non-extractable.

**Moving W7c local devices: a rekey with a data-key rotation.** At its next **unlock** (a user
action: the binding needs a passkey prompt; a background sync answers "locked" and writes nothing),
a local device still holding a W7c key generates a **new** X-Wing key pair and a P-256 key pair,
saves them (the old key kept as `previous`), enrolls them, opens the vault once more with the old
key and writes it under a **new data key at epoch + 1**, wrapped for the valid keys only, in one
write. Then it forgets the old key. Other devices refuse W7c local enrollments from W7d on, so the
next device that syncs rotates such a device out; when that device rekeys it is pending until a
device holding the key grants it (automatic, §5).

Why a rotation, and why a new X-Wing key too: the threat being closed is a seed (and the data key it
opens) that a script may already have copied. Re-wrapping the **same** data key for the new key
would leave every later box readable with the old data key, so the old seed would still open the
list until some unrelated rotation; and keeping the **same** X-Wing key under the new hybrid wrap
would leave a copied seed one P-256 break away from every new wrap. Rotating in the same write that
replaces the wrap (as the W7c upgrade did, §9) means nothing on the server opens with the old key
from then on. If the write fails, the new key is already saved and the old one is still kept, so
the next unlock finishes the move (unit-tested).

