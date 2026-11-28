#!/usr/bin/env bash
# Starts a local solana-test-validator for the end-to-end tests:
#   - the real niara_wallet binary at its devnet address;
#   - a copy of the deployed devnet config (chain tag, relying-party pairs);
#   - a copy of the mock USDT mint whose mint authority is replaced by a
#     throwaway local key (so the local faucet can be filled).
# Usage: app/e2e/local-validator.sh <work-dir>
# Leaves <work-dir>/local-mint-authority.json for setup-local.ts.
set -euo pipefail
WORK="${1:?usage: local-validator.sh <work-dir>}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PROGRAM_ID=62hYjowYhyhzWNTxMeoNi4fzABn6LaS3qvGeCfitXYSA
CONFIG=ASijCij4LL39FnWPjYSUorwuikBgrkSwYJPHGVGmvasA
MINT=8iWQ7VxYrkUv471vEoZ664eLwDzWinPiCJpRvcTUA24y
mkdir -p "$WORK"

[ -f "$WORK/config.json" ] || solana account "$CONFIG" --url devnet --output json-compact -o "$WORK/config.json" >/dev/null
[ -f "$WORK/mint-devnet.json" ] || solana account "$MINT" --url devnet --output json-compact -o "$WORK/mint-devnet.json" >/dev/null
[ -f "$WORK/local-mint-authority.json" ] || solana-keygen new --no-bip39-passphrase --silent -o "$WORK/local-mint-authority.json" >/dev/null
AUTH="$(solana-keygen pubkey "$WORK/local-mint-authority.json")"

python3 -I - "$WORK" "$AUTH" <<'EOF'
import base64, json, sys
work, auth = sys.argv[1], sys.argv[2]
A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
n = 0
for c in auth:
    n = n * 58 + A.index(c)
j = json.load(open(f"{work}/mint-devnet.json"))
b = bytearray(base64.b64decode(j["account"]["data"][0]))
b[0:4] = bytes([1, 0, 0, 0])          # COption::Some
b[4:36] = n.to_bytes(32, "big")       # mint authority
j["account"]["data"][0] = base64.b64encode(bytes(b)).decode()
json.dump(j, open(f"{work}/mint.json", "w"))
EOF

exec solana-test-validator --reset --quiet --ledger "$WORK/ledger" \
  --upgradeable-program "$PROGRAM_ID" "$ROOT/target/deploy/niara_wallet.so" "$AUTH" \
  --account "$CONFIG" "$WORK/config.json" \
  --account "$MINT" "$WORK/mint.json"
