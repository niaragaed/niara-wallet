#!/usr/bin/env bash
# Starts a local solana-test-validator for the end-to-end tests:
#   - the real niara_wallet binary at its devnet address;
#   - a copy of the deployed devnet config (chain tag, relying-party pairs);
#   - a copy of every devnet charge-currency mint (app/src/lib/currencies.ts:
#     the mock USDT, Token-2022, and the "Niara test" USDC, EURC, EURCV and
#     BRS, SPL Token), each with its mint authority replaced by one throwaway
#     local key (so the local faucet can be filled).
# Usage: app/e2e/local-validator.sh <work-dir>
# Leaves <work-dir>/local-mint-authority.json for setup-local.ts.
set -euo pipefail
WORK="${1:?usage: local-validator.sh <work-dir>}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PROGRAM_ID=62hYjowYhyhzWNTxMeoNi4fzABn6LaS3qvGeCfitXYSA
CONFIG=ASijCij4LL39FnWPjYSUorwuikBgrkSwYJPHGVGmvasA
# The devnet allowlist, from the one module that holds it.
MINTS="$(node --no-warnings "$ROOT/app/e2e/devnet-mints.ts")"
[ -n "$MINTS" ] || { echo "no devnet charge mints" >&2; exit 1; }
mkdir -p "$WORK"

[ -f "$WORK/config.json" ] || solana account "$CONFIG" --url devnet --output json-compact -o "$WORK/config.json" >/dev/null
[ -f "$WORK/local-mint-authority.json" ] || solana-keygen new --no-bip39-passphrase --silent -o "$WORK/local-mint-authority.json" >/dev/null
AUTH="$(solana-keygen pubkey "$WORK/local-mint-authority.json")"

ACCOUNTS=()
for MINT in $MINTS; do
  [ -f "$WORK/mint-devnet-$MINT.json" ] || solana account "$MINT" --url devnet --output json-compact -o "$WORK/mint-devnet-$MINT.json" >/dev/null
  python3 -I - "$WORK/mint-devnet-$MINT.json" "$WORK/mint-$MINT.json" "$AUTH" <<'EOF'
import base64, json, sys
src, dst, auth = sys.argv[1], sys.argv[2], sys.argv[3]
A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
n = 0
for c in auth:
    n = n * 58 + A.index(c)
j = json.load(open(src))
b = bytearray(base64.b64decode(j["account"]["data"][0]))
b[0:4] = bytes([1, 0, 0, 0])          # COption::Some
b[4:36] = n.to_bytes(32, "big")       # mint authority
j["account"]["data"][0] = base64.b64encode(bytes(b)).decode()
json.dump(j, open(dst, "w"))
EOF
  ACCOUNTS+=(--account "$MINT" "$WORK/mint-$MINT.json")
done

exec solana-test-validator --reset --quiet --ledger "$WORK/ledger" \
  --upgradeable-program "$PROGRAM_ID" "$ROOT/target/deploy/niara_wallet.so" "$AUTH" \
  --account "$CONFIG" "$WORK/config.json" \
  "${ACCOUNTS[@]}"
