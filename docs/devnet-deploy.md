# Devnet deploy

**State: deployed to devnet.** Program ID `62hYjowYhyhzWNTxMeoNi4fzABn6LaS3qvGeCfitXYSA`
(an upgradeable program account, executable). The latest upgrade, on
2026-12-04 (on-chain charges, commit 1dc8485), is
[`5mBcpg4q…wukx`](https://explorer.solana.com/tx/5mBcpg4q1u7iXwiGSQAs3g8oJaJpAfHuCEBTe37BuJhzMbmYxDyaqCJUomvvAD8ecDK6PW6iLgaaB9JJeTdukwux?cluster=devnet);
see the last section. The one before it was `64KZoYnG…rxxD` (2026-11-28).

Nothing in this repo deploys automatically. The steps below are the manual
procedure: sections 0 to 4 are the first deploy (already done on devnet; use
them to deploy somewhere else), and the upgrade section is what to run for a
new binary. Keys stay outside the repo.

## Rule: the program is upgraded before the app that needs it is pushed

**A change that depends on the program is pushed to `main` only after the program upgrade.** `main`
deploys to production on its own; the program does not. W7j's app reached production before the program
upgrade, so every approval (`execute_proposal`) failed on-chain. The order is:

1. Build (`bash scripts/build.sh`) and upgrade the program (the upgrade section below).
2. Record the new binary for the app: `node scripts/record-program-binary.ts <id>` writes its sha256 and
   its instructions to `app/src/lib/program-binaries.json`; commit that file with the change.
3. Only then push the app change to `main`.

As a safety net, the app reads the deployed program once per server instance (`GET /api/program`, the
sha256 of ProgramData, trailing zeros trimmed, against `program-binaries.json`; a build it does not know
is read through the `Instruction: <Name>` strings in the binary). A flow that needs an instruction the
deployed program lacks says so in Portuguese and English and sends nothing (the app, the relayer and the
MCP `pay` tool). The safety net is not a license to push early: the feature still does not work until the
program is upgraded. After an upgrade the app notices it within a few minutes, without a restart.

## 0. Prerequisites

- `bash scripts/build.sh` succeeded (fresh `target/deploy/niara_wallet.so`).
- The program keypair `target/deploy/niara_wallet-keypair.json` matches
  `declare_id!` and `Anchor.toml`:

  ```bash
  solana-keygen pubkey target/deploy/niara_wallet-keypair.json
  # must print 62hYjowYhyhzWNTxMeoNi4fzABn6LaS3qvGeCfitXYSA
  ```

  Back this keypair up outside the repo (e.g. `~/.config/niara-wallet/devnet/`).
  Losing it does not lose the program (the upgrade authority controls it), but
  it is needed to redeploy at the same address after a close.

## 1. Deployer key and funds

```bash
mkdir -p ~/.config/niara-wallet/devnet
solana-keygen new -o ~/.config/niara-wallet/devnet/deployer.json   # or reuse an existing devnet key
solana airdrop 2 --url devnet -k ~/.config/niara-wallet/devnet/deployer.json   # repeat / use faucet.solana.com
solana balance --url devnet -k ~/.config/niara-wallet/devnet/deployer.json
```

### Cost (program binary 408,720 bytes, built 2026-11-27; devnet rent queried the same day)

| Item | SOL | Kept? |
|---|---|---|
| ProgramData account (45 + 408,720 bytes) rent | 2.07717644 | locked while the program exists |
| Program account (36 bytes) rent | 0.00083312 | locked |
| Write buffer (37 + 408,720 bytes) rent | 2.07713580 | temporary: refunded to the deployer when the deploy completes |
| ~404 write transactions at 5,000 lamports | ~0.0020 | spent |
| Config account (609 bytes) rent, at `init_config` | 0.00374396 | locked |
| IDL account, optional (`anchor idl init`, about 9 KB) | ~0.046 (estimate) | locked |

Have **about 4.2 SOL** on the deployer before starting (buffer and
ProgramData exist at the same time). The **net cost is about 2.08 SOL**
including the config (about 2.13 SOL with the IDL account). `--max-len` defaults to the binary
size; an upgrade to a bigger binary needs `solana program extend` first.
Recompute after a rebuild: `solana rent $((45 + $(stat -c %s target/deploy/niara_wallet.so)))`.

## 2. Deploy

```bash
solana program deploy target/deploy/niara_wallet.so \
  --program-id target/deploy/niara_wallet-keypair.json \
  --keypair ~/.config/niara-wallet/devnet/deployer.json \
  --upgrade-authority ~/.config/niara-wallet/devnet/deployer.json \
  --url devnet
solana program show 62hYjowYhyhzWNTxMeoNi4fzABn6LaS3qvGeCfitXYSA --url devnet
```

If the deploy is interrupted, the buffer keeps the SOL: resume with the same
command, or recover it with `solana program close --buffers --url devnet -k <deployer>`.

## 3. IDL (optional, for explorers and Anchor clients)

The `anchor` on PATH is 1.2.1; call the 1.2.2 binary explicitly:

```bash
~/.avm/bin/anchor-1.2.2 idl init 62hYjowYhyhzWNTxMeoNi4fzABn6LaS3qvGeCfitXYSA \
  --filepath target/idl/niara_wallet.json \
  --provider.cluster devnet \
  --provider.wallet ~/.config/niara-wallet/devnet/deployer.json
```

## 4. Config

`init_config` must be signed by the upgrade authority (the deployer). It sets
the chain tag `solana:devnet` (fixed afterwards; every owner signature commits
to it) and the two (rpId, origin) pairs:

| rpId | origin | use |
|---|---|---|
| `localhost` | `http://localhost:3000` | development |
| `niaraglobal.com` | `https://wallet.niaraglobal.com` | production web app |

An assertion is accepted only if its origin is one of these and its rpIdHash
is that same pair's. Check first, then send:

```bash
npm ci
node scripts/init-config.ts ~/.config/niara-wallet/devnet/deployer.json --dry-run
node scripts/init-config.ts ~/.config/niara-wallet/devnet/deployer.json
```

`--dry-run` prints the accounts and instruction data and sends nothing. The
real run refuses anything but devnet (genesis hash check), an existing config,
or a signer that is not the upgrade authority. Config rent is paid by the
deployer (609 bytes, 0.00374396 SOL of rent). The pairs can later be replaced
with `update_config` (admin only); the chain tag cannot.

## Upgrade: multi-device approval and daily allowances (binary of 2026-11-28)

The new binary is **438,448 bytes**; the deployed ProgramData holds **408,720**.
Extend it by **29,728 bytes** first, then upgrade in place (same program id,
same upgrade authority `J4MbfMByFjuKFShksbAAonro6s1cSZsJRYPtXY3HyD8K`).

| Item | SOL | Kept? |
|---|---|---|
| `program extend` 29,728 bytes (ProgramData rent 2.07717644 -> 2.22819468) | 0.15101824 | locked |
| Write buffer (37 + 438,448 bytes) rent | 2.22815404 | temporary: refunded when the upgrade completes |
| ~435 write transactions at 5,000 lamports | ~0.0022 | spent |

Have **about 2.39 SOL** on the deployer during the upgrade; the **net cost is
about 0.153 SOL**. (On 2026-11-28 the deployer held 6.716 SOL.) Recompute
after a rebuild:
`solana rent $(( $(stat -c %s target/deploy/niara_wallet.so) - 408720 ))` and
`solana rent $((37 + $(stat -c %s target/deploy/niara_wallet.so)))`.

```bash
D=~/.config/niara-wallet/devnet/deployer.json
P=62hYjowYhyhzWNTxMeoNi4fzABn6LaS3qvGeCfitXYSA
scripts/build.sh                                   # fresh .so and IDL
solana balance --url devnet -k $D
solana program extend $P 29728 --url devnet -k $D
solana program deploy target/deploy/niara_wallet.so \
  --program-id $P \
  --keypair $D \
  --upgrade-authority $D \
  --url devnet
solana program show $P --url devnet              # Data Length: 438448
# only if an IDL account was created with `anchor idl init`:
~/.avm/bin/anchor-1.2.2 idl upgrade $P --filepath target/idl/niara_wallet.json \
  --provider.cluster devnet --provider.wallet $D
```

(The CLI also extends automatically during `program deploy` unless
`--no-auto-extend` is passed; the explicit `extend` keeps the cost visible.)

Order: upgrade the program first, then promote the web app. The `execute`
instruction format changed (a list of clientDataJSON entries), so the old app
cannot talk to the new program and the new app cannot talk to the old one.

Existing wallets need no action. Each one is still 313 bytes and is read as
threshold 1 with no allowances. The first owner action grows it to 534
bytes, and the relayer pays the extra rent (about 0.00112 SOL per wallet).
The config account is unchanged.

## Upgrade: on-chain charges (binary of 2026-12-04, commit 1dc8485)

Done on 2026-12-04 from commit `1dc84855ae2cb64313d5897bf554c7c73655279e`
(`main`, equal to `origin/main`), built with Agave 4.1.2 (`scripts/build.sh`,
`SKIP_IDL=1`). The deployed app already used the on-chain charge instructions
(`create_charge`, `pay_charge`, `revoke_charge`); this upgrade put the program
in line with it.

| Item | Value |
|---|---|
| Binary | 549,992 bytes, sha256 `c3aba9afffe38a51488ed3c004efdbadb44308be82b269a297a150f183a912df` |
| ProgramData before / after | 438,448 / 549,992 bytes (extended by 111,544) |
| Extend transaction | `5DzLxDbX7CVPhmN92hZJEk9839yBaeNLCwngJbDGGdD7t1UZS5YEdsVEf4HV3xTR9szuyAS3BSEZKVKHwLD1XqiN` |
| Upgrade transaction | `5mBcpg4q1u7iXwiGSQAs3g8oJaJpAfHuCEBTe37BuJhzMbmYxDyaqCJUomvvAD8ecDK6PW6iLgaaB9JJeTdukwux` |
| Last deployed slot | 529363956 |
| Upgrade authority | `J4MbfMByFjuKFShksbAAonro6s1cSZsJRYPtXY3HyD8K` (unchanged) |

Verified: `solana program dump` gives 549,992 bytes and its sha256 equals the
local `.so` (the extension adds no padding here, since the binary fills the
account exactly; the check is still the first N bytes, N = local size).

Rent note: devnet rent per byte is now about half of what the older tables in
this file assume (45 + 549,992 bytes needs 1.41667 SOL). The extension needed
no top-up, because ProgramData already held 2.22819 SOL, and the upgrade
trimmed it to the new minimum and refunded the excess together with the
buffer. The deployer went from 6.51298 to 7.32176 SOL; no leftover buffers.

Smoke test, with the agent `J9fgexv4e3C1fZzydzHA2z5AK1jhej8VV5W62AvbPpRR` of
wallet `6h5vR4TLKRkeWGrMPGFvouGjq26jhCMDs9z4eeLJ3gzw`: one 1 USDT charge
(reference `FpU9BbB9eT5qx6mT2NcL8BryokFQ5Xp9bKY9LVuXTzeX`, charge account
`9w4Ece1uKPCeYiYe5VWm9EvNqYvE462e1QLneY55N9qb`, 219 bytes, 893,525 lamports of
rent, creator and rent payer the agent), then `revoke_charge` by the agent.
The account was closed afterwards and the agent paid only the two 5,000-lamport
fees (the rent came back).

- create: `4xQGktSXZmouiesw9Z5VcbUaJaVBdyEZoS6xMn82x9hhZfrzVvU2gEpwHJhh6e6uo4zNd7djhCC91i3hRkeCWbmi`
- revoke: `2v62kHqmmVQ979GXAPYgbLEtvJW9qqWDrHoMQ6VeYk3Qa7jhTDRpWwKRL8x3Suj5TsjkBx3SrP4x8o5KTfB3dytL`

## Upgrade: phase 2b (binary of 2026-12-04, commit 8e03794)

Done on 2026-12-04 from commit `8e037947837848df38916ac2c071174513c0b13d`
(`main`, not yet pushed), built with Agave 4.1.2 (`scripts/build.sh`,
`SKIP_IDL=1`). It adds scoped token delegation, the device history and the
on-chain alias rules with lookalike folding (A2); the production app already
used them, so device add/remove and delegation grants failed on devnet until
this upgrade. No account layout changed (the IDL is identical to the committed
`client/idl/niara_wallet.json`).

| Item | Value |
|---|---|
| Binary | 610,512 bytes, sha256 `843920a21d48fc92f315f5c5f66934e0aeb5ebc3d2f5248938d5ce3130024504` |
| ProgramData before / after | 549,992 / 610,512 bytes (extended by 60,520) |
| Extend cost | 155,839,000 lamports (ProgramData rent 1.416674875 -> 1.572513875 SOL, locked) |
| Write buffer | 1.572493275 SOL while it existed, refunded by the upgrade; no leftover buffers |
| Extend transaction | `26EzLKLHLBfxdhUkXx4ZyQ74CMbDf4fzDMGb7tGzjVniHSKHobR7wHVtYhAwTBsPhM7w4MLT5rEdk68sqESpLaow` (slot 529476047) |
| Upgrade transaction | `2YfzkcKKoT7GFtvpbtFLvb22S5fh8e419bQLzBC7Vshk8sSBJMkdDJUXPFB65ou7kqAEGEX5xzz88DwCwh8Rjd3R` |
| Last deployed slot | 529476129 |
| Upgrade authority | `J4MbfMByFjuKFShksbAAonro6s1cSZsJRYPtXY3HyD8K` (unchanged) |
| Deployer balance | 7.321758045 before, 7.162879045 after the upgrade, 7.159636645 after the smoke tests |

```bash
solana program extend $P 60520 --url devnet -k $D
solana program deploy target/deploy/niara_wallet.so --program-id $P \
  --keypair $D --upgrade-authority $D --url devnet
```

Verified: `solana program dump` gives 610,512 bytes and its sha256 equals the
local `.so`.

Smoke tests (each simulated first; throwaway P-256 keys kept outside the
repository under `~/.config/niara-wallet/devnet/smoke-2b/`; the deployer paid
fees and rent). Throwaway wallet `Dq2WYyrNojQz5JT7uswos1PBcSu1tRYDtgbiPW8MAEeA`:

- created: `24EtHhG69nDs75zqytHCTp5jmWCzdZVjXdaSYB1zHCuzbqo2pnHFrZGNd4uFpHvR8bxYyuRDPxZytjCVvJ1DvjQZ`
- charges still work: a 0.000001 USDT charge (`BYztuWdFyPwW4UGdwCar1Bj8sZ8nfW1LDAecf4mKX87i`)
  created `BBPZz7ZRioSq4zgBdagBCwKsHAyGKVqfZFVN12HiyFQFAk3APdVcmkj9pNnYZKuEScJT6gES68aKEs3qLtwL3Wv`,
  revoked `2wLsw5Ef8j77D9r8yiYJWF35e4DaUEYhrXfwPFt3YoHMndpRLgKYfwjo1YE38K9rt5XREEr8uDMUdkPZVLUoLKv7`, account closed.
- device added `3CwvSZT4bLTrxRGgiBwJEV9G3nDcKq9tPwESiJBmCxtcpcJc54qNbJKERLerp6KopcZTSGjAbCj1rB6iq5TQQRQr`,
  removed `38XkayzCDnZ5ndKZfYa2fZx3cFVvW2zvg7Nha5snFEMSNWMkAq6tXngr3MxwpuFJDW5G6E76mD8HaeS3WsUjRvs7`.
  Device history `AbLkVVCD8zCQCk62LeHDuvnV61uspGHCYwfUAmYqhHBq`: the first key with
  added_at 0 and removed_at 0 (on the wallet before the history existed, still on it); the
  second key with added_at 1796409490 (2026-12-04T18:38:10Z) and removed_at 1796409492
  (2026-12-04T18:38:12Z).
- delegation: token account `H9r6gfZdXNz5E4HWz65viK1FJvumkSkctPwtAWsjrzN6` created
  `67gvTpUV7kcncp3Pcs5RshNKYzzTZMVwahVHkseJ3vsEATQJQm4teoMkF9Cu7uStmMtu5jiRmTvyXBmt9ZcWhwa7`;
  1 base unit to `84kn8YgJXxTVSRkBuNXLtxmeHDUiBMSSVzfgqzGmuu8U` for 7 days granted
  `5VXVAsZ4mPrq6eJf7CXPnGAbcA8rhSkjJQpJivbo4aBp6xuHHkRxaie3kiR6kSPkQtyTNAadhdeXt9yQbEr4VS5i`
  (record `nGfEnzMHVfFBLZo3H7YqntLH9QhU9dSRzTBZ2me5xrM`, 194 bytes, 829,150 lamports; token
  account delegate set, delegated amount 1; expires 2026-12-11T18:37:15Z), revoked with one
  device `4FCM8eywbdgGwBjpjDfe7nq8T6KtTkt3iugztgdb8coya3FfmoJjT7BbnWES63TzGKknh3BWUV43C4gy6SbefjSv`
  (record closed, token account delegate cleared, 829,150 lamports back to the rent payer).
- alias `n1ara`, simulated only: refused with `ReservedHandle` (6074).
- wallets `6h5vR4TLKRkeWGrMPGFvouGjq26jhCMDs9z4eeLJ3gzw` and
  `Cto6dFekTgxT6ha5mZYJxnanX4LzJEbKp774Gjn8L73N` decode as before; their data hashes are
  identical before and after the upgrade (534 bytes each).

## W4 test mints (2026-12-05)

The charge currencies other than USDT (docs/program-v2-spec.md §15.7) need devnet tokens
to test with. These four are **test tokens with no value**: classic SPL Token
(`TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA`) mints with the real tokens' decimals
(read from the mainnet mint accounts the same day) and Metaplex metadata names that cannot
pass for the real tokens. No program change; the program accepts any mint.

Created by `scripts/create-test-mints.ts` after the devnet genesis hash
`EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG` was confirmed. Every transaction was
simulated first (a dry run of all four creations, then each send simulated again just
before it went out). Each mint's own keypair was generated in memory, signed its
creation, and was dropped: no new key exists anywhere, in the repository or outside it.

**Mint authority: the devnet deployer** `J4MbfMByFjuKFShksbAAonro6s1cSZsJRYPtXY3HyD8K`
(also the metadata update authority; no freeze authority). Why the deployer: it is an
existing key that never leaves this machine, and it already holds the program's upgrade
authority, so test tokens add no new key to guard. The faucet key was not used: it lives
in Vercel's environment, and a server-side key that can mint would let a compromise of
the app print unlimited test tokens. The faucet only ever holds a balance.

| Code | On-chain name / symbol | Decimals | Mint | Created |
| --- | --- | --- | --- | --- |
| USDC | Niara test USDC / NTUSDC | 6 | `5f6SexDbXjjU27W2ybYhzbp5gZe3tUSntvS8jhu9opmx` | `51RVjq7foNVj2CfkVpApC9GoFxMgudeJxvncRmuSzN22ZVRDhkSrQ9utdTGvfi1B856HxACHL3cBhUbWg5SDQVH8` |
| EURC | Niara test EURC / NTEURC | 6 | `8oqifgS9dT8iXEG595jHTUuszVSx5kWDyTQkqJVkim2i` | `3UwQbjvKNYPCR7jrxb9jf2Pskk7v3Yq5LRdZpVnQgVV8P2iDGrYdfa9SHtaDjxzj6ToJbfycWawE3YX9NxLzpccn` |
| EURCV | Niara test EURCV / NTEURCV | 2 | `EPAVUH15hz1Sk8pcFNiHuABZPPsQvSyMKGbwdKH8LCiT` | `3XjWT18DfNNre5UZieT3B9XfD7oJGgkTtabK38QbhdbmS7fdjZ88nBn4p4RAbnUMeBp5yPQCk5UcbBBRKjQBK7br` |
| BRS | Niara test BRS / NTBRS | 6 | `3H1zXgUGagnDW34hpyQhwZPrYmN1SKN13W5RDQ92T9xy` | `X9QDkz3bVrHCDSedMVCTzL4QLqmDSHNXNB73rZ9xCmxr5VY4dmZuBgGogLf6g8fsDwGT5YH2XDdZTEkFs6psLE7` |

**EURCV was removed from Niara on 2026-12-06**: its test mint stays on devnet but is in no
allowlist (`app/src/lib/currencies.ts`), so the app and the connector never offer, create or pay
an EURCV charge. An open EURCV charge shows as "unsupported currency" and can be revoked.

Supply: 1,000,000 of each was minted to the app's faucet
`Gm7SMw1rRJcozGB72T7842etA3JhjtUBnxre5BzgdwhN` (its token account created in the same
transaction):

| Code | Faucet token account | Supply transaction |
| --- | --- | --- |
| USDC | `ASCvL8T7uvTWTLhH2YtmJc5Agu71QaoBWnbJ3p6sotzp` | `2pyu5wj3dhB5MejZA82EqXSNBpKq4HEoT7pQrQR13QP8AtGXM8S4f1YbZMqqJKgQ4ctqGCLuVqJbQkpwFVaoaU3f` |
| EURC | `7n8NQ7kV1qfXGAihge8X6cn9jQzQpuUXxw26J2es7DKY` | `5sfPmzj5Cs1dqPPCzjgEHW9N6KWVWJjqi3DukGDDZqwo3KuWF7EW1917Kz66yth56ibxLVHyWgPqhiWdhZQHtgAo` |
| EURCV | `HLzmRt1dYEXe8NyLq56kaqVAa1Z5aubgQhpixjKcJD1P` | `AiF9bGo4CgTqJZavpBvJrxhntn1qYpyBn4mUETBjwpmybQFxsvh1Ut5c8GBwJoqwh7aCyU14TP7PJcMdT2VbimS` |
| BRS | `5T4kVPiLUXZjSTe4ySTXDbDHrDUWAXJdsFpzVckAvSrH` | `2rTKYAomayKHtNLK3heFkU4rVrtr1NuFjNhkqnPX7fC575b3KZu5b3QN5FCoBFTHEoFUUffbsyDdBPYisQeK8qYm` |

Read back afterwards: each mint is owned by SPL Token, has the decimals above, the
deployer as mint authority, no freeze authority, its metadata name, and the faucet's
account holds 1,000,000.

Deployer balance: 7,159,636,645 lamports before, 7,106,825,245 after (0.052811400 SOL:
four mint accounts, four metadata accounts, fees; the faucet's four token accounts were
paid by the deployer too).

```bash
D=~/.config/niara-wallet/devnet/deployer.json
F=Gm7SMw1rRJcozGB72T7842etA3JhjtUBnxre5BzgdwhN
node scripts/create-test-mints.ts $D --faucet $F          # simulation only
node scripts/create-test-mints.ts $D --faucet $F --send   # what ran
# later top-ups, any token (the deployer mints the four test tokens):
node app/scripts/fund-faucet.ts $D --faucet $F --token EURC --amount 100000 --mint
```

The faucet route (`POST /api/faucet { wallet, currency }`) hands out 100 of any of the
five test tokens, once per wallet per token per UTC day, under the same per-IP limit
(5 per hour, shared by all tokens). Each first claim of a token creates the wallet's
token account at the faucet's expense (about 0.00204 SOL of rent): the faucet held
0.19999 SOL after this step, so it needs SOL before many new wallets claim every token.
