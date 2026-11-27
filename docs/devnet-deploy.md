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

### Cost (program binary 406,784 bytes, built 2026-11-27)

| Item | SOL | Kept? |
|---|---|---|
| ProgramData account (45 + 406,784 bytes) rent | 2.06734156 | locked while the program exists |
| Program account (36 bytes) rent | 0.00083312 | locked |
| Write buffer (37 + 406,784 bytes) rent | 2.06730092 | temporary: refunded to the deployer when the deploy completes |
| ~410 write transactions at 5,000 lamports | ~0.0021 | spent |
| IDL account, optional (`anchor idl init`, about 9 KB) | ~0.046 (estimate) | locked |

Have **about 4.2 SOL** on the deployer before starting (buffer and
ProgramData exist at the same time). The **net cost is about 2.07 SOL**
(about 2.12 SOL with the IDL account). `--max-len` defaults to the binary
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

`init_config` must be signed by the upgrade authority (the deployer). Use the
client helper `initConfigIx({ admin, rpIdHash: sha256(rpId), origins })` with
the web app's rpId (e.g. `wallet.niara.app`) and exact origins
(e.g. `https://wallet.niara.app`, `http://localhost:5173` for development).
