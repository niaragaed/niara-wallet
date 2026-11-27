#!/usr/bin/env bash
# Runs ONE integration test binary at a time under the memory cap.
# Usage: scripts/test.sh <test-name> [filter]   e.g. scripts/test.sh test_owner
#        scripts/test.sh all                     (each binary in turn)
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/mem-cap-path.sh
mkdir -p "$HOME/niara-logs"

run_one() {
  local name="$1"; shift
  echo "== $name"
  bash "$MEM_CAP" cargo test -p niara_wallet --test "$name" -- --test-threads=1 "$@" \
    2>&1 | tee "$HOME/niara-logs/niara-wallet-$name.log"
  return "${PIPESTATUS[0]}"
}

if [[ "${1:-}" == all ]]; then
  for f in programs/niara_wallet/tests/test_*.rs; do
    run_one "$(basename "$f" .rs)"
  done
else
  [[ $# -ge 1 ]] || { echo "usage: $0 <test-name>|all [filter]" >&2; exit 2; }
  run_one "$@"
fi
