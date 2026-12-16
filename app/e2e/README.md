# End-to-end tests

Chrome (Playwright) with a virtual WebAuthn authenticator, driving the app on
`http://localhost:3000`, the only local origin the program's config accepts.
`wallet.spec.ts` covers:

- onboarding two wallets with passkeys, including a payment key each;
- the faucet, and its once-a-day refusal;
- an on-chain charge → Pay by pasted link until the charge shows Paid, and Pay refusing it a second time;
- a charge revoked with the session key (no passkey prompt), then refused by `/c`, `/api/pay` and Pay;
- `GET /api/pay` (label and a reachable PNG icon);
- (local validator only) a charge paid from an ordinary keypair through `/api/pay` (`charge-pay.ts`), then a second payment refused by `/api/pay` and by the program (a hand-built `pay_charge` fails with `ChargeNotOpen`), and a charge created, revoked and refused the same two ways;
- paying by payment key;
- an agent added, updated, paying within its limits and refused above them;
- an approval link for the over-limit payment, approved with the passkey;
- a tampered approval link, which is refused;
- revoking the agent;
- activity parsed from the program's events;
- finding the wallet again on a new device from the passkey alone;
- the Portuguese UI.

`nia-orb.spec.ts` (W6c; Chromium, Firefox and WebKit, passkeys from `context.credentials`) checks the
Nia-Orb: no lucide robot icon on any page, the orb beside Agents/Agentes in the nav (desktop and phone), the
large orb in the Agents empty state, the small one on the agent card, the orb on an agent's transfer in the Statement and on the receipt (the "Agent added" event is in Agent history, w6f.spec.ts). `E2E_SHOTS=<dir>` saves
`w6c-<engine>-<light|dark>-<desktop|mobile>-<what>.png`. `receipt-png.spec.ts` also draws the PNG receipt of a
real devnet agent transfer (`test/fixtures/devnet-agent-transfer.json`) and checks the orb's pixels.

`w6d.spec.ts` (W6d; Chromium, Firefox and WebKit, passkeys from `context.credentials`) runs with the browser locale pt-BR and the app in English, then in Portuguese, at phone (390) and desktop (1280) width: Activity holds only value movements and agent acts (no sparkle anywhere, no account event), Settings > Account history holds the account events newest first with their icons, the paying wallet's row and receipt say "Paid by your agent", the receiving wallet's say "@alias's agent" / "Agente da @alias" with the orb (receipt screen and PNG), the agent is renewed (same limits, later expiry) and shown as such, every date is in the app language and whole, and the agent's key is whole and monospace, exactly 2 lines at 320 px, 1 line at 1280. Screenshots go to `E2E_SHOTS` (default `~/niara-logs/e2e-local`) as `w6d-<engine>-<lang>-<size>-<what>.png`.

`w6f.spec.ts` (W6f; Chromium, Firefox and WebKit, passkeys from `context.credentials`) runs in English, then Portuguese: the Statement ("Statement" / "Extrato") holds only money rows (the faucet, an agent's payment with the orb and "Paid by your agent", a charge paid by a plain wallet as money in) and no agent-configuration or charge rows, and the payee's row is titled "@alias's agent" with the orb; Charges shows each charge as Open, Paid or Cancelled with its steps (created, paid, cancelled), the Nia-Orb on what the agent created or cancelled and none on a payment by a plain wallet; Agents > Agent history lists created, renewed, limits changed and revoked, newest first, with the orb and whole dates in the app language. A second test checks the program-version guard: `GET /api/program` reads the deployed program, and with an older program's answer (the route mocked) the approval page says so in both languages, with the approve button disabled, and with the real answer the same link is ready to approve. Helper: `agent-charge.ts` (an agent creates or cancels an on-chain charge). Screenshots: `w6f-<engine>-<lang>-<what>.png`.

`loans.spec.ts` (Niara Loans task B; Chromium, Firefox and WebKit) checks the honest `/loans` page and its
header tab (`docs/lending-design.md`). Without a wallet: the page in English by default and in Portuguese with
the `niara_lang` cookie (also in the server's HTML), "Under construction" / "Em construção", what the product
will do, **no digit, % or currency sign**, and nothing in `<main>` that is a control, takes focus or shows a
pointer. With a wallet (passkey from `context.credentials`): "Loans" / "Empréstimos" right after Cards, opening
`/loans` as the current page, and the header fitting 320, 360, 375 and 390 px phones and the desktop in both
languages (no sideways scroll, every tab whole and on screen, no overlaps, none hidden in a scroller).
`E2E_SHOTS=<dir>` saves `loans-<engine>-<lang>-<width>.png`. The page test needs only the app; the tab test also
the local validator and the fake store.

`client-error.spec.ts` (W7g; Chromium, Firefox and WebKit, no wallet) checks client error reports: on the
test page `/e2e/client-error` (a 404 unless the app runs with `NIARA_E2E_PAGES=1`) an error thrown during
render shows the error page, and an unhandled rejection is caught by the window listener; each gives
**exactly one** `[client-error]` line in the server's log, with the route pattern and the engine, and
without the contact name, wallet address, signature, email, amount, long number or URL query the
error carried. Start the app with `NIARA_E2E_PAGES=1` and its output in a file, then run
`E2E_SERVER_LOG=<that file> npx playwright test client-error.spec.ts --project=<engine>`.

`multi-device.spec.ts` uses separate virtual authenticators (separate
devices): a wallet created with the default 1 device; a wallet created for 2
devices, where the second device joins through `/join` and `/cosign` and the
user types the daily allowance; payments with one device until the
allowance, then one that needs both; an agent added by both devices and
revoked by one; and a device removed while its charge stays payable and its
charges session key stops working on-chain.

`charge-link.spec.ts` (local validator only) opens a charge's link `/c/<reference>` in a browser
with no Niara wallet: the amount and recipient read on-chain, the "pay with another wallet" link
equal to its QR and to the owner's request and decoding to `/api/pay` with the on-chain recipient,
amount, mint and reference; an ordinary keypair pays through `/api/pay`, the page flips to Paid and
a reload answers 410; a revoked charge answers 410 and an unknown one 404 (in Portuguese for a
Portuguese browser). With `E2E_STORE_URL`, it also tampers with a charge's label in the store and
checks that the page hides it. For that, start `node fake-upstash.ts 8079` (an in-memory stand-in
for the Upstash REST API) and the app with `UPSTASH_REDIS_REST_URL=http://127.0.0.1:8079
UPSTASH_REDIS_REST_TOKEN=e2e`, then run `E2E_STORE_URL=http://127.0.0.1:8079 npx playwright test
charge-link.spec.ts`. `E2E_SHOTS=<dir>` saves its screenshots.

Its second test (W3b) injects a Wallet Standard test wallet backed by a local keypair (it registers
like a browser extension; Node signs and sends): connect, the chain-read amount and recipient next to
the account, a declined signature (clear message, charge still open), the payment (/api/pay's exact
transaction), Paid, 410 on reload, a second browser refused (it flips to Paid; /api/pay answers 409),
the no-JavaScript render (server QR and "Check payment"), and, with `E2E_SHOTS`, screenshots of /c/
with JavaScript on and off for the platforms in `platforms.ts` (Chromium with each platform's user
agent and viewport). WalletConnect, MWA, Trezor and Ledger are unit-tested with mocks
(`test/wallet-pay.test.ts`); only a real device proves them.

`currencies.spec.ts` (local validator only; W4) uses one owner wallet: Home lists a balance per
charge currency, USDT and USDC first, and the faucet gives the picked test token once per token per
day (EURCV, removed, has no row and no faucet entry); a **classic SPL Token USDC** charge paid by an injected Wallet
Standard wallet (`signAndSendTransaction`); a **classic SPL Token EURC** charge paid through the
**sign-only** path (the wallet has only `signTransaction`; the page sends the signed bytes through
`/api/rpc`, as Trezor and Ledger do; the test checks the forwarded transaction is the wallet's and
landed); a **Token-2022 USDT** charge, still paid (sign-only too); and a plain transfer of exactly a
charge's amount, in its currency and carrying its reference, which is a deposit: the charge stays
open on-chain, on `/c/` (checked in Portuguese) and in the owner's list, and is then paid through
`/api/pay`. The injected wallets are in `test-wallet.ts`.

`sign.spec.ts` (E4b task A) plays the Niara Exchange site: Playwright serves a page at
`https://niaraglobal.com` (`route.fulfill`) that opens `/sign` as a popup and talks to it by
`postMessage`; the popup gets its own virtual authenticator holding a copy of the wallet's credential.
It checks `/sign`'s headers (COOP `unsafe-none`, `X-Frame-Options: DENY`, `frame-ancestors 'none'`);
an order intent shown (side, price per lot, total, the exact text, the missing-allowance warning) and
signed, the result received by the site with exactly the five wire members, and the signature
verified in Node over the spec's challenge with the `localhost` rpId and UV; a cancellation rejected
(`cancelled`); a text for another program refused without a prompt (`invalid_text`); a page on an
origin off the allowlist ignored; the redirect form answered in the return URL's fragment; and a
return URL off the allowlist given nothing. W5 (protocol version 2, every request names its
`wallet`): a request whose wallet is not the text's (`invalid_request`) and one for another wallet
than this browser's (`wrong_wallet`), both refused without a prompt; a redirect without a wallet
answered `invalid_request`; a second browser with no wallet that signs through "Use a passkey on
another device" (allowCredentials empty; its popup's authenticator holds the wallet's discoverable
credential, standing in for the phone the cross-device prompt reaches), with the wallet's on-chain
key in the result and the signature verified in Node; and a discoverable passkey that is no device
of the wallet, refused with `unknown_device`.

`language.spec.ts` (W6; needs only the app) checks the ecosystem language rule in a Portuguese browser: the first server response is English, the switch writes `niara_lang` (one year, Lax, Secure), the next server render is already Portuguese, and the 404 page, `/a/<id>`, `/sign` and `/approve` follow the cookie. `receipt-png.spec.ts` (W6; needs no app and no chain) draws the receipt in a real canvas and checks the PNG signature, size and the TESTNET banners. A Portuguese browser alone gets English: specs that want Portuguese add the cookie (`addCookies` with `secure: true` on http://localhost, which Chromium and Firefox keep; WebKit drops `Secure` cookies on http://localhost, so these specs run in Chromium). `wallet.spec.ts` also covers the W6/W6b flows (Add to contacts saved to the synced store, the one-time sync of W6 device-local contacts, contact search by keyboard and mouse, a real click on Find while the suggestions are open, Escape closing the list, the activity row and the Nia-Orb, the receipt and its PNG download) and, since W6e, the W6d split: no account events in Activity, the agent's created, limits and revoked acts each with the Nia-Orb, and wallet created and payment key registered in Settings > Account history, newest first; `E2E_SHOTS=<dir>` saves screenshots of the activity card and the receipt.

W7 (encrypted contacts, contacts inside Pay, balances after a transaction): `wallet.spec.ts` has the
payee on Home before the payer sends and checks Home's balance changes with no reload, and the
payer's balance in Pay; the contacts key in IndexedDB is non-extractable; the server's vault holds
no contact name and the plaintext list is empty after migration; `/contacts` redirects to
`/pay?tab=contacts` and the header has no Contacts tab; Pay's list refuses a document-like name, sorts
favourites first then by name ignoring accents, keeps a star after a reload, pre-fills a payment and
removes a contact after confirmation. `multi-device.spec.ts` gives device A a passkey with PRF (the
virtual authenticator's `hasPrf`): A's key is of kind `prf`; device B (no PRF) waits until A grants
it, then reads the list; after A removes B, the contacts are re-keyed (`rotated`) and A still reads
them.

W7c (post-quantum contacts): the IndexedDB key checks read the v3 record (`kind:native:false` where
the engine can store a native `MLKEM768-X25519` key, `kind:js:sealed` on the JS path; Chromium 159
has the algorithm but cannot store its keys, so it shows `js:sealed`); `wallet.spec.ts`
checks the vault is v2 with X-Wing wraps and v3 enrollments, then exports the contacts (the
downloaded JSON holds the names and no request carries them) and deletes them all (the confirmation,
the server left with a tombstone and no enrollment, the list empty and locked after a reload; W7d:
the confirmation names the passkey and the tombstone is signed by it, not by the session key).
W7d: a local (non-PRF) key record also holds a P-256 ECDH key whose private key is
non-extractable (`local:js:sealed:ec:false`), and the vault and enrollment carry
`XWING768+ECDHP256-HKDF256-A256GCM` / `MLKEM768-X25519+ECDH-P256`.
`multi-device.spec.ts` starts device B without `SubtleCrypto.supports` so its key takes the JS path
while A encapsulates natively: they share the contacts, and the rotation covers both. `browser-compat.spec.ts`
loads the app's pinned `@noble/post-quantum` in the page (an import map over route-served files),
checks the official X-Wing vectors of draft-connolly-cfrg-xwing-kem-11 (Appendix C,
`test/fixtures/xwing-draft-11-vectors.json`; native keygen-from-seed and decapsulation too where the
engine offers `MLKEM768-X25519`; W7d), and checks X-Wing against known answers computed in Node, in
every engine; where the engine offers
native `MLKEM768-X25519` it also checks the same answers and non-extractable keys, and records
whether a native key survives IndexedDB (`nativeIdbPersist`; when it does, it must still be
non-extractable and usable).

Wallet creation is rate-limited per IP in the app's memory: running every spec against one
`next start` can hit "Too many requests". Restart `next start` between long runs.

The local validator's clock can fall behind the wall clock on a loaded machine (about 12 minutes
after a long build here); creating a charges session then fails with "Session expiry must be in the
future and at most 12 hours away". Restart the validator (and `setup-local.ts`) right before a run.

It can run against devnet or a local validator.

## Browsers (W7)

`playwright.config.ts` has three projects. `chromium` runs every spec. Most specs create a passkey
through Chromium's CDP virtual authenticator, which Firefox and WebKit do not have in Playwright, so
`firefox` and `webkit` run only the specs that need no passkey: `browser-compat.spec.ts` (WebCrypto
ECDH/HKDF/AES-GCM, a non-extractable key stored in IndexedDB and used again after reading it back,
BigInt with 64-bit DataView, accent-insensitive `Intl.Collator`; PRF and Web Share with files are
recorded, not required), `language.spec.ts`, `receipt-png.spec.ts`, `botid.spec.ts` and `upgrade-w7.spec.ts` (every
other spec, the charge link included, first creates a wallet with a passkey through CDP;
`upgrade-w7.spec.ts` uses Playwright's cross-browser authenticator, `context.credentials`, instead). `npx playwright test --project=firefox`
runs one engine; `npx playwright install firefox webkit` downloads them. Firefox ships its own
NSS: start it without the `LD_LIBRARY_PATH` Chromium needs here. WebKit needs about 220 system
packages (`npx playwright install-deps webkit --dry-run` lists them); without sudo, unpack them
(`apt-get download` + `dpkg-deb -x`) and point `E2E_WEBKIT_EXE` at a launcher that adds them to
`LD_LIBRARY_PATH`, with `PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1`. WebKit keeps no `Secure`
cookie on http://localhost, so the cookie read-back test of `language.spec.ts` is skipped there.
See `docs/compatibility.md`.

## The W7 contacts upgrade in three engines (W7d)

`upgrade-w7.spec.ts` runs the real upgrade of W7 encrypted contacts (vault v1, P-256 device keys) in
Chromium, Firefox and WebKit. Nothing in it is hand-built: the W7 app itself (commit `6f16a2b`,
extracted with `git archive` into its own tree, with this checkout's `node_modules` hard-linked, and
built there) creates three wallets through its UI: one device with three contacts (one starred) and
two wallets of two devices, each second device joined from Settings and granted by W7. The spec then
stops it, starts this app on the same fake store and chain, and the same browser contexts (same
IndexedDB, same passkeys) open their contacts:

1. one device unlocks and upgrades (v2 vault at `epoch + 1`, wrapped for its new key only); its list
   is identical: ids, names and favourites on screen, and the export file;
2. two devices: the first upgrades; the second, with no v3 key yet, unlocks, waits (`pending`) and is
   granted automatically;
3. both devices upgrade at once: the first device's upgrade write is held (a route) until the second
   has upgraded, then released: the server answers 409, the engine starts the sync again, opens the
   winner's vault (same epoch, no second write) and drops its W7 key; both lists are intact;
4. a copy of the first device's W7 key handle, taken before the upgrade, still opens the old v1 wrap
   and box (the control) and nothing current: no v1 vault and no P-256 enrollment is left, the old
   data key fails on the v2 box, and the old key fails on the current wrap.

Passkeys come from `context.credentials`, which answers `navigator.credentials` in every engine and
has no PRF: every device has a local key, the case that changed the most. Each device context sends
its own `x-real-ip` (198.51.100.x): the app's per-IP limits (the 240 chain reads a minute of
`/api/rpc`, and the per-IP ceilings) would otherwise be shared by five devices on one local address.
Only a server off Vercel reads `x-real-ip`; on Vercel the app reads `x-forwarded-for`, which Vercel
overwrites, so a client cannot choose its address this way in production (`env.ts` `clientIp`). WebKit drops `Secure`
cookies on http://localhost and the charges session cookie is `Secure` there, so for WebKit only the
spec moves that cookie into the jar without the flag (production is HTTPS).

    git archive 6f16a2b app client package.json package-lock.json tsconfig.json | tar -x -C <w7-tree>
    cp -al node_modules <w7-tree>/node_modules && cp -al app/node_modules <w7-tree>/app/node_modules
    (cd <w7-tree>/app && npx next build)
    E2E_HELPERS=<dir with app-up.sh, app-down.sh> E2E_W7_APP=<w7-tree>/app E2E_APP=$PWD/.. \
      E2E_STORE_URL=http://127.0.0.1:8079 npx playwright test upgrade-w7.spec.ts --project=firefox

`app-up.sh <app dir> <log> [store]` (`<log>`: a name, or an absolute path ending in `.log`) starts `next start` on :3000 for that app against the local
validator and `fake-upstash.ts` on :8079 (`store`: a fresh store), with the relayer and faucet keys;
`app-down.sh` stops it by PID. Each engine needs a fresh store (wallet creation is limited per IP).
Both local servers keep an idle connection for 10 minutes (`next start --keepAliveTimeout 600000`,
and `fake-upstash.ts`): with Node's default of 5 s, a client on a loaded machine sometimes sent a
request on a connection the server had just closed (W7f: WebKit "Connection terminated
unexpectedly" from `next start`; the app's `fetch failed: other side closed` from the store, a 503).
While the W7 app builds the starting state, `cosignLink` takes the link the app settled on, short or
full: the W7 app gives up on the short link after 4 s, which a starved page can pass before the
request leaves (the current app waits up to 30 s, `SHORT_LINK_BROWSER_TIMEOUT_MS`).

## The BotID pass in three engines (W7f)

`botid.spec.ts` runs in Chromium, Firefox and WebKit (no passkey). The page asks for a BotID Basic
pass in the background (`POST /api/botid`, about 3 s after load, `lib/botid-client.ts`); the spec
checks that the app works and reads the chain meanwhile, that no other request carries BotID's
headers, and prints what `/api/botid` answered and whether the `niara_bp` pass cookie was set.

Locally (`next start`, off Vercel) BotID's challenge script is not served (a 404 the browser logs)
and `checkBotId()` has no OIDC token, so nobody passes and the spec asserts that no pass cookie is
set: the standard per-IP limits apply, as they do for any engine where BotID cannot run. Whether a
real browser passes can only be measured on a Vercel deployment:

    E2E_BASE_URL=https://<deployment> E2E_EXPECT_BOTID_PASS=1 npx playwright test botid.spec.ts \
      --project=chromium --project=firefox --project=webkit

`E2E_BASE_URL` points the whole config at that deployment (default http://localhost:3000); with
`E2E_EXPECT_BOTID_PASS=1` a missing pass fails the spec. Record the printed lines in
`docs/technical-reference.md` ("Rate limits", "Measured").

## Evidence of a failed attempt (W7f)

Every failed attempt keeps its evidence in its own folder under the output directory: Playwright's
trace (`trace.zip`), screenshots, `error-context.md` and video (config: `trace` and `video`
`retain-on-failure`). `E2E_OUTPUT_DIR` moves the output directory out of the checkout, so give each
run its own (Playwright empties it when a run starts, which is how the W7e Chromium trace was lost):

    E2E_OUTPUT_DIR=$HOME/niara-logs/e2e-local/w7f-<tag>-<engine>-NN/results npx playwright test ...

`upgrade-w7.spec.ts` opens its five devices with `browser.newContext`, which the config's `video`
option does not cover, so each device records its own video; `afterEach` closes every device (a
video is written when its context closes), keeps `video-device-N.webm` next to the trace when the
attempt failed and deletes them when it passed. The spec passes `app-up.sh` an absolute log path in
the attempt's folder, so the W7 app's and this app's server logs (`w7-app.log`, `app.log`, and
`*-store.log` for the fake store) sit next to the trace and are never overwritten by a later run.
Uncaught page errors are printed with the device they came from (message only).

## Against a local validator (no devnet SOL needed)

Use the Agave 4.x `solana-test-validator` (the program is an SBPF v3 binary; 3.0.x reports "Program is not deployed"). The validator loads the real program binary (`target/deploy/niara_wallet.so`)
at its devnet address, plus copies of devnet accounts:

- the deployed config (chain tag `solana:devnet`, both relying-party pairs);
- every devnet charge-currency mint of `src/lib/currencies.ts` (the Token-2022 mock USDT and the SPL
  Token "Niara test" USDC, EURC and BRS), each with its mint authority replaced by one
  throwaway local key.

`local-validator.sh <work-dir>` does all of it (the mint list comes from `devnet-mints.ts`, which
reads the allowlist). By hand: copy each account with `solana account <address> --url devnet
--output json-compact -o <file>`; for a mint, patch bytes 0..36 (`COption<Pubkey>` mint authority)
to the local key.

```bash
bash local-validator.sh ~/niara-logs/e2e-local   # or solana-test-validator with --account for each copy

npm ci && npx playwright install chromium
node setup-local.ts <relayer.json> <faucet.json> <local-mint-authority.json>

# in app/: build, then start on port 3000 (the browser reads through /api/rpc, which forwards to SOLANA_RPC_URL)
npx next build
RELAYER_SECRET_KEY="$(cat <relayer.json>)" FAUCET_SECRET_KEY="$(cat <faucet.json>)" \
  SOLANA_RPC_URL=http://127.0.0.1:8899 NIARA_ALLOW_LOCAL_VALIDATOR=1 npx next start --port 3000

# in app/e2e/
npx playwright test
```

## Against devnet

You need:

- a relayer key with about 0.1 devnet SOL;
- a faucet funded with `app/scripts/fund-faucet.ts`.

Start the app with `RELAYER_SECRET_KEY`, `FAUCET_SECRET_KEY` and the Upstash variables (a production build refuses to serve its rate-limited routes without them), and no RPC overrides. Then run:

```bash
E2E_RPC_URL=https://api.devnet.solana.com npx playwright test
```

The test airdrops SOL to a wallet and to the agent, so the public devnet
faucet must not be rate-limited for your IP.

## Smoke test after an RPC provider switch

The full steps of the Helius switch are in [docs/crypto-policy.md §3.5.2](../../docs/crypto-policy.md);
this is the check after each redeploy, against the deployed app (no local setup):

```bash
curl -s -X POST https://<deployment>/api/rpc -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"getBlockHeight"}' -w '\nHTTP %{http_code}\n'
```

It must answer `HTTP 200` with a `result`. Then load a wallet (balance and activity) and land one
relayed action or a faucet claim. The order when it fails:

1. **401 with the header** (`SOLANA_RPC_API_KEY` set, no `SOLANA_RPC_KEY_MODE`): set
   `SOLANA_RPC_KEY_MODE=query` (Production and Preview) and redeploy, before considering a rollback;
   the build log then reads `[rpc-config] ok host=devnet.helius-rpc.com api-key query parameter
   (added by the server)`. Run the smoke test again.
2. **Still failing: rollback.** Set `SOLANA_RPC_URL` back to the Alchemy URL **and** delete
   `SOLANA_RPC_API_KEY` **and** `SOLANA_RPC_KEY_MODE`, then redeploy. All three: a Helius key next to
   any other URL fails the build (the key goes only to `devnet.helius-rpc.com` or
   `mainnet.helius-rpc.com`), so a rollback that keeps it leaves the failing deployment live.

Never paste the key or a URL with `?api-key=` into a command, a log or an issue: the app adds the
query parameter itself in query mode.
