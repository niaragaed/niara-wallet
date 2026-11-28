#!/usr/bin/env bash
# Runs the MCP integration test against a local solana-test-validator that loads the real niara_wallet
# binary, the deployed devnet config and a copy of the mock USDT mint (see app/e2e/local-validator.sh).
# Usage: mcp/test/integration/run-local.sh [work-dir]    (default: ~/niara-logs/e2e-local)
# Needs the `solana` CLI and target/deploy/niara_wallet.so. The first run copies two accounts from
# devnet into <work-dir>; later runs work offline.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
WORK="${1:-$HOME/niara-logs/e2e-local}"
mkdir -p "$WORK"

if curl -s -m 2 -X POST -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' http://127.0.0.1:8899 >/dev/null 2>&1; then
  echo "something already listens on 127.0.0.1:8899; stop it first (the test needs a fresh validator)" >&2
  exit 1
fi

bash "$ROOT/app/e2e/local-validator.sh" "$WORK" >"$WORK/validator.log" 2>&1 &
VALIDATOR=$!
cleanup() { kill "$VALIDATOR" 2>/dev/null || true; wait "$VALIDATOR" 2>/dev/null || true; }
trap cleanup EXIT

for _ in $(seq 1 120); do
  if curl -s -m 2 -X POST -H 'content-type: application/json' \
    -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' http://127.0.0.1:8899 | grep -q '"ok"'; then
    READY=1
    break
  fi
  kill -0 "$VALIDATOR" 2>/dev/null || { echo "validator exited; see $WORK/validator.log" >&2; exit 1; }
  sleep 1
done
[ "${READY:-}" = 1 ] || { echo "validator not ready after 120 s; see $WORK/validator.log" >&2; exit 1; }

cd "$ROOT/mcp"
NIARA_TEST_RPC=http://127.0.0.1:8899 NIARA_TEST_MINT_AUTHORITY="$WORK/local-mint-authority.json" \
  node --test --test-timeout=120000 test/integration/*.test.ts
