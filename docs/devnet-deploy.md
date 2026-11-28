# Devnet deploy (not done yet)

Nothing in this repo deploys automatically. These are the steps for a manual
devnet deploy. Keys stay outside the repo.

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

## Upgrade: multi-device approval (binary of 2026-11-28)

The new binary is **435,272 bytes**; the deployed ProgramData holds **408,720**.
Extend it by **26,552 bytes** first, then upgrade in place (same program id,
same upgrade authority `J4MbfMByFjuKFShksbAAonro6s1cSZsJRYPtXY3HyD8K`).

| Item | SOL | Kept? |
|---|---|---|
| `program extend` 26,552 bytes (ProgramData rent 2.07717644 -> 2.2120606) | 0.13488416 | locked |
| Write buffer (37 + 435,272 bytes) rent | 2.21201996 | temporary: refunded when the upgrade completes |
| ~430 write transactions at 5,000 lamports | ~0.0022 | spent |

Have **about 2.36 SOL** on the deployer during the upgrade; the **net cost is
about 0.137 SOL**. (On 2026-11-28 the deployer held 1.716 SOL: add at least
0.65 SOL first.) Recompute after a rebuild:
`solana rent $(( $(stat -c %s target/deploy/niara_wallet.so) - 408720 ))` and
`solana rent $((37 + $(stat -c %s target/deploy/niara_wallet.so)))`.

```bash
D=~/.config/niara-wallet/devnet/deployer.json
P=62hYjowYhyhzWNTxMeoNi4fzABn6LaS3qvGeCfitXYSA
scripts/build.sh                                   # fresh .so and IDL
solana balance --url devnet -k $D
solana program extend $P 26552 --url devnet -k $D
solana program deploy target/deploy/niara_wallet.so \
  --program-id $P \
  --keypair $D \
  --upgrade-authority $D \
  --url devnet
solana program show $P --url devnet              # Data Length: 435272
# only if an IDL account was created with `anchor idl init`:
~/.avm/bin/anchor-1.2.2 idl upgrade $P --filepath target/idl/niara_wallet.json \
  --provider.cluster devnet --provider.wallet $D
```

(The CLI also extends automatically during `program deploy` unless
`--no-auto-extend` is passed; the explicit `extend` keeps the cost visible.)

Order: upgrade the program first, then deploy the web app. The `execute`
instruction format changed (a list of clientDataJSON entries), so the old app
cannot talk to the new program and the new app cannot talk to the old one.

Existing wallets need no action. Each one is still 313 bytes and is read as
threshold 1 with no high-value amounts. The first owner action grows it to
487 bytes, and the relayer pays the extra rent (about 0.00088 SOL per
wallet). The config account is unchanged.
