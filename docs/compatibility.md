# Browser compatibility

Status: W7 task E, updated in W7c (native ML-KEM, measured 2026-12-08), December 2026. TESTNET ONLY.

The goal is that the site runs on any device and browser. Where a browser lacks a feature, the
app keeps working with less: **payments never depend on contacts, sharing or PRF**. This page
lists each browser feature the app (`app/src`) relies on, what happens without it, and how it is
tested.

Inventory method: `grep` over `app/src` for browser APIs (`navigator.*`, `crypto.subtle`,
`indexedDB`, `BigInt`, `Intl.*`, canvas) and over the CSS (`globals.css`, Tailwind classes).

## 1. Matrix

"Floor" means the oldest engine where the feature works as the app uses it. Versions come from
the sources in §4; where the sources disagree, the row says so.

| Feature | Used for | Floor (as known) | Without it |
| --- | --- | --- | --- |
| **WebAuthn** (`navigator.credentials`, passkeys) | Creating and signing for the wallet (`passkey.ts`) | Chrome 67, Firefox 60, Safari 13; synced passkeys need recent OS (iOS 16+, macOS 13+, Android 9+) | The wallet cannot be created or used on that browser (`PasskeyError("unsupported-browser")`; Onboarding explains it for a wrong host). Charge pages (`/c/…`) still offer "connect another wallet" and a Solana Pay QR, so a payer is never stuck. Contacts show `contacts-disabled` with reason `webauthn`. |
| **WebAuthn PRF extension** | Root of the contacts device key (`docs/contacts-e2e-design.md` §2) | Varies by authenticator, not only by browser: Chrome with Google Password Manager passkeys and with security keys; Windows Hello only from the Feb 2026 Windows update (24H2/25H2); Safari 18+ with iCloud Keychain passkeys (reports differ for security keys and the cross-device QR flow); Firefox: reports differ | Feature-detected per prompt: no PRF output means a random key kept in IndexedDB (kind `local`): an X-Wing key and, since W7d, a **non-extractable** ECDH P-256 key; the wrap needs both. Contacts work the same; the difference is that a new browser on the same passkey cannot open the list by itself and waits for a grant (`contacts-pending`). `getClientCapabilities()` is read only as a hint. |
| **WebCrypto** (`crypto.subtle`: AES-GCM, ECDH P-256, HKDF, SHA-256) | Contacts encryption, the local cache, the charge session key (`charge-session-key.ts`), joining a device (`JoinScreen.tsx`) | All current engines; needs a **secure context** (HTTPS or localhost), like WebAuthn, so in practice a browser that can use passkeys has it | Contacts disabled with reason `webcrypto`. Transfers are signed by the passkey and encoded with `@noble` code, not `crypto.subtle`. |
| **Native ML-KEM** (`SubtleCrypto.supports()` and `MLKEM768-X25519` with `encapsulateBits` / `decapsulateBits`, WICG "Modern Algorithms in the Web Cryptography API", a Community Group draft, not a W3C standard) | The contacts device keys (X-Wing, W7c, `contacts-kem.ts`) as non-extractable `CryptoKey`s, **only where the engine can also store them in IndexedDB** | Chromium 159 implements it and matches the JS answers, **but cannot store its keys**: IndexedDB and `structuredClone` give an ML-KEM `CryptoKey` back as `null` (measured, §3), so Chromium uses it for encapsulation only. Firefox 159 and the WebKit build here: absent (no `supports()`) | The pure-JS X-Wing (`@noble/post-quantum` 0.7.1, the same bytes; not independently audited): the key is a 32-byte seed sealed with AES-256-GCM under a non-extractable key in IndexedDB. Contacts work the same, post-quantum on both paths. W7d: on a local (non-PRF) device the wrap also needs a non-extractable ECDH P-256 key, so the seed, which the JS path holds in page memory, opens nothing by itself. The native path is used only after a known-answer check against the JS one, and for a stored key only after a store-and-read-back check (`nativeKemKeysPersist`, `contacts-local.ts`). |
| **IndexedDB** with stored `CryptoKey` objects | Contacts device key and encrypted cache (`niara-wallet-contacts`), charge session key (`niara-wallet`) | All current engines. Storing a **non-extractable** ECDH key was historically refused by Firefox (DataCloneError, Mozilla bugs 1133698, 1434898); Firefox 159 and WebKit store it and give it back usable (measured, §3). Private modes: Firefox supports IndexedDB in private browsing (encrypted, gone at the end of the session); Safari private windows keep it for the session. | `indexedDB.open` fails: contacts disabled with reason `indexeddb`. Storing the key fails (`DataCloneError` or quota): the key lives in memory for this page only (`contacts-local.ts`); the page still works, a reload asks again. |
| **Web Share API with files** (`navigator.share`, `canShare({files})`) | Sharing the receipt PNG (`receipt-image.ts`) | Safari 15+ (iOS and macOS), Chrome on Android, Chrome/Edge on Windows and ChromeOS; not Firefox desktop, not Chrome on Linux | Download through `<a download>` on an object URL (`shareOrDownload` returns `"downloaded"`). The user closing the share sheet is `"cancelled"`, not an error. |
| **Canvas 2D + `toBlob`** | Drawing the receipt PNG; the QR scanner reads camera frames | All current engines | The receipt button shows the error text; the receipt page itself is HTML and readable. |
| **`getUserMedia`** (camera) | Scanning a QR in Pay (`qr.tsx`, jsQR, no `BarcodeDetector`) | All current engines on HTTPS; the user must allow the camera | `onError`: the address or payment key is typed or pasted instead. |
| **Clipboard** (`navigator.clipboard.writeText`) | Copy buttons (`ui.tsx`) | All current engines on HTTPS | The copy does nothing; the value is shown in full and can be selected by hand. |
| **BigInt** and `DataView.setBigInt64` / `getBigUint64` | Token amounts, transaction encoding | Chrome 67, Firefox 68, Safari 14 (DataView 64-bit: Safari 15) | None: required. Every engine that meets the CSS floor below has it. |
| **`Intl.Collator`** (`sensitivity: "base"`, `numeric`), **`Intl.DateTimeFormat`** | Contact order (accents and case ignored), dates in activity and receipts | All current engines | Not expected to be missing; a runtime without locale data still sorts and formats, in a default locale. |
| **Vercel BotID** (client script, loaded by a dynamic import in the background) | A higher per-IP ceiling for wallet creation, the faucet, short links and chain reads behind a shared carrier address (`docs/technical-reference.md`, "Rate limits") | Whatever engine runs its challenge script; not needed by anything | Nothing is lost: no pass means the standard per-IP limits, the same as before W7f. BotID protects only the background `POST /api/botid`; no payment, read or wallet creation waits for it (`e2e/botid.spec.ts`, all three engines). |
| **CSS: Tailwind v4.3** (cascade layers, `@property`, `color-mix()` for the `/60` opacity classes and `::selection`), `backdrop-blur`, `aspect-square`, CSS grid, keyframe animations | All styling | Tailwind v4 targets Safari 16.4+, Chrome 111+, Firefox 128+; since v4.1 older engines render a usable page with small visual differences (some colours and shadows) | Older engines: the page stays usable with flatter colours; nothing depends on CSS to work. `backdrop-blur` has a solid background behind it. The marquee/dropdown animations are decoration. |

## 2. What a user sees, by situation

- **Modern Chrome, Edge, Safari or Firefox with a passkey**: everything works. Contacts use PRF
  when the passkey gives it, otherwise the local key; the user does not choose.
- **New browser, same passkey, PRF available**: the list opens after the unlock prompt.
- **New browser without PRF (or a joined device with a new passkey)**: "waiting for another of
  your devices" until a device that holds the key opens contacts and grants it
  (`docs/contacts-e2e-design.md` §5). Payments work meanwhile.
- **Private window**: works for the session; the key and cache go away when the window closes,
  so the next private window is a new device (pending without PRF).
- **No WebCrypto / IndexedDB / WebAuthn**: contacts show one sentence saying why
  (`contacts.disabled(reason)`, PT and EN); payments, balances, activity (short addresses
  instead of names) and receipts work.
- **No Web Share with files**: "Share receipt" downloads the PNG.
- **Consoles, TVs, Tor Browser**: charge pages put the QR first (`e2e/platforms.ts`), so the
  payer finishes on a phone.
- **Shared carrier address (CGNAT), any browser**: the per-IP limits of wallet creation, the
  faucet, short links and chain reads apply as before; a browser where Vercel BotID passes gets a
  higher ceiling for 30 minutes, one where it does not run (consoles, Tor in a strict mode, content
  blockers, older engines) keeps the standard limit and loses nothing.

## 3. Cross-browser end-to-end tests

The e2e suite (`app/e2e`) drives the real app against a local validator. Most specs create and
use a passkey through a **CDP virtual authenticator** (`WebAuthn.addVirtualAuthenticator`), which
exists only in Chromium; Firefox and WebKit have no Playwright equivalent, so those specs cannot
run there.

`app/e2e/playwright.config.ts` therefore has three projects:

- `chromium`: every spec (passkeys, PRF through the virtual authenticator's `hasPrf`, contacts
  grant and rotation, balances without reload, payments, charges, signing).
- `firefox` and `webkit`: the specs that need no passkey: `browser-compat.spec.ts`,
  `language.spec.ts` and `receipt-png.spec.ts`. Every other spec first creates a wallet with a
  passkey (the charge link too: its owner is a Niara wallet), so it cannot run there.

`browser-compat.spec.ts` checks, in each engine, exactly what contacts need: ECDH P-256, HKDF and
AES-GCM; a **non-extractable** ECDH key and AES key stored in IndexedDB, read back after the
database is closed and reopened, still non-extractable and still usable; BigInt with 64-bit
`DataView`; `Intl.Collator` ignoring accents and case. It records WebAuthn, PRF (as
`getClientCapabilities` reports it) and Web Share with files. Since W7c it also runs the app's
pinned pure-JS X-Wing (`@noble/post-quantum` 0.7.1) against known answers computed in Node
(required), and records native `MLKEM768-X25519` (`SubtleCrypto.supports`): where offered, the
native key must give the same answers and be non-extractable; whether it survives IndexedDB is
recorded (`nativeIdbPersist`).

Results on this machine (Ubuntu 26.04, WSL2, Playwright 1.65.1, December 2026):

| Engine | Specs | Required checks | Recorded |
| --- | --- | --- | --- |
| Chromium (Playwright build) | all, passed | all pass | WebAuthn yes; PRF reported `true`; Web Share with files no (Linux) |
| Chromium 159.0.8154.6, W7c re-run | compat 2/2, wallet 1/1 (4.0 min, with export and delete-all), multi-device 2/2, language + receipt PNG 4/4 | all pass, JS X-Wing known answers included | native `MLKEM768-X25519`: **yes**, same public key and shared secret as the JS path, private keys non-extractable; **`nativeIdbPersist: false`**: the key written to IndexedDB reads back as `null` (also through `structuredClone`, for private, public and extractable ML-KEM keys alike; ECDH keys read back fine). The app therefore keeps Chromium device keys on the JS path (`js:sealed`) and uses the native code for encapsulation only |
| Firefox 159 | 5 of 5 passed (compat, language ×3, receipt PNG); W7c re-run: 6 of 6 (the X-Wing test added), JS X-Wing known answers pass, no native ML-KEM (`supports()` absent) | all pass, **including the non-extractable ECDH key in IndexedDB** (the old Firefox refusal no longer applies) | WebAuthn yes; PRF reported `true`; Web Share with files no |
| WebKit (Safari 27.2 engine, Linux WPE build) | 4 passed, 1 skipped (see below); W7c re-run: 5 passed, 1 skipped, JS X-Wing known answers pass, no native ML-KEM | all pass | WebAuthn **no** in this build (the app would show contacts disabled with reason `webauthn`; real Safari has WebAuthn); PRF absent; Web Share with files no |

W7d, `upgrade-w7.spec.ts` (the W7 contacts upgrade, W7 state made by the W7 app itself, passkeys from
Playwright's cross-browser `context.credentials`, which has no PRF): **passed in all three engines**:
Chromium 1/1 (2.1 min), Firefox 1/1 (7.7 min), WebKit 1/1 (17.9 min). In each: one device upgraded
(epoch 1 → 2, three contacts identical by id, name and favourite, and in the export); a second device
with no v3 key unlocked, waited and was granted; a concurrent upgrade where the held write got 409 and
the device opened the winner's epoch with both lists intact; and a copy of the old W7 key opening its
old wrap and box but neither the current box nor the current wrap. WebKit here does have WebAuthn
through `context.credentials` (it replaces `navigator.credentials` in the page); for WebKit only the
spec keeps the `Secure` charges cookie that WebKit drops on http://localhost (e2e/README.md).

Niara Loans task B (2026-12-13), `loans.spec.ts`: the `/loans` page without a wallet (English by default,
Portuguese by the cookie, no digit or currency sign, nothing in `<main>` that is a control, takes focus or
shows a pointer) and the Loans tab with a wallet from `context.credentials` (after Cards, the current page on
`/loans`, the header fitting 320, 360, 375 and 390 px phones and the desktop in both languages): **passed in
all three engines**: Chromium 2/2 (34 s), Firefox 2/2 (1.0 min), WebKit 2/2 (54 s). Before the change, the
same spec against the app without it (built in its own tree) failed in Chromium 0/2: `/loans` answered 404 and
the header had no Loans tab. The header's tabs now wrap onto more rows on small phones instead of scrolling
sideways (Portuguese at 320 px: three rows); after that change `language.spec.ts` passed in Chromium 3/3,
Firefox 3/3 and WebKit 2/2 + 1 skipped (the skip above), and `nia-orb.spec.ts` 1/1 in each engine.

The charge-link spec was also tried in Firefox and WebKit: it stops at its first step, creating the
owner's wallet, with "CDP session is only available in Chromium", as expected.

Notes on the setup:

- Firefox ships its own NSS: it must start without the `LD_LIBRARY_PATH` this machine uses for
  Chromium's libraries.
- WebKit needs about 220 system packages (`npx playwright install-deps webkit --dry-run`). With no
  sudo, they were unpacked from their `.deb` files into a private folder and WebKit was started
  through a small launcher (`E2E_WEBKIT_EXE`, with `PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1`);
  on a machine with the packages installed neither is needed.
- Skipped in WebKit: the language test that reads back the `niara_lang` cookie. WebKit keeps no
  `Secure` cookie written by script on `http://localhost`, although the page is a secure context
  (checked directly: a plain cookie is kept, the `Secure` one is not). Production is HTTPS, where
  the cookie is kept; the two other language tests, which set the cookie from Playwright, pass.
- Not covered by any automated run: real PRF on real authenticators (iCloud Keychain, Google
  Password Manager, Windows Hello, security keys), Web Share on phones, the camera, and in-app
  browsers. These need a device check before mainnet.

## 4. Sources

- W3C, Web Authentication Level 3, PRF extension: https://www.w3.org/TR/webauthn-3/#prf-extension
  and `getClientCapabilities`: https://www.w3.org/TR/webauthn-3/#dom-publickeycredential-getclientcapabilities
- Chromium Intent to Ship, WebAuthn PRF: https://groups.google.com/a/chromium.org/g/blink-dev/c/iTNOgLwD2bI
- Corbado, PRF support by platform (vendor tests): https://www.corbado.com/blog/passkeys-prf-webauthn
- Yubico, deriving keys with PRF: https://developers.yubico.com/WebAuthn/Concepts/PRF_Extension/Developers_Guide_to_PRF.html
- WebKit bug 259934 (PRF): https://bugs.webkit.org/show_bug.cgi?id=259934 and WebKit bug 311099:
  https://bugs.webkit.org/show_bug.cgi?id=311099
- Apple forum, PRF in Safari's cross-device flow: https://developer.apple.com/forums/thread/774112
- Mozilla bug 1863819 (PRF): https://bugzilla.mozilla.org/show_bug.cgi?id=1863819 and
  1985777: https://bugzilla.mozilla.org/show_bug.cgi?id=1985777
- Mozilla bugs on storing CryptoKeys in IndexedDB: https://bugzilla.mozilla.org/show_bug.cgi?id=1133698,
  https://bugzilla.mozilla.org/show_bug.cgi?id=1434898; IndexedDB in private browsing:
  https://bugzilla.mozilla.org/show_bug.cgi?id=1639542
- MDN, Web Crypto `SubtleCrypto`: https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto
- MDN, `Navigator.canShare`: https://developer.mozilla.org/en-US/docs/Web/API/Navigator/canShare
- MDN, `BigInt`: https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/BigInt
- Tailwind CSS compatibility: https://tailwindcss.com/docs/compatibility and the v4.1 notes:
  https://tailwindcss.com/blog/tailwindcss-v4-1

Browser versions move; re-check the PRF rows before mainnet (`docs/pre-mainnet-checklist.md`).
