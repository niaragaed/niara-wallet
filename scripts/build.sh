#!/usr/bin/env bash
# Builds the program binary, then the IDL and TypeScript types, each under the
# memory cap, and fails unless fresh artifacts exist afterwards (a failed build
# must not leave a stale .so for the tests to load).
#
# Never run a plain `anchor build` on this machine: its IDL step compiles every
# integration test. `--no-idl` + `anchor idl build -- --lib` gives the same IDL.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/mem-cap-path.sh

PROGRAM=niara_wallet
SO="target/deploy/${PROGRAM}.so"
IDL="target/idl/${PROGRAM}.json"
TYPES="target/types/${PROGRAM}.ts"
LOG="$(mktemp)"
MARKER="$(mktemp)"
trap 'rm -f "$LOG" "$MARKER"' EXIT

fail() { rm -f "$IDL" "$TYPES"; echo "build check FAILED: $*" >&2; exit 1; }

rm -f "$SO" "$IDL" "$TYPES"
mkdir -p target/idl target/types
touch "$MARKER"

echo "[1/2] program binary (anchor build --no-idl)"
status=0
NO_DNA=1 bash "$MEM_CAP" anchor build --no-idl "$@" 2>&1 | tee "$LOG" || status=$?
[[ $status -eq 0 ]] || fail "anchor build exited with status $status"

if [[ "${SKIP_IDL:-0}" != 1 ]]; then
  echo "[2/2] IDL and TypeScript types (anchor idl build -- --lib)"
  status=0
  NO_DNA=1 CARGO_BUILD_JOBS=1 bash "$MEM_CAP" \
    anchor idl build --out "$IDL" --out-ts "$TYPES" -- --lib 2>&1 | tee -a "$LOG" || status=$?
  [[ $status -eq 0 ]] || fail "anchor idl build exited with status $status"
fi

grep -qE '^error(\[E[0-9]+\])?:' "$LOG" && fail "compiler errors in build output"
[[ -s "$SO" && "$SO" -nt "$MARKER" ]] || fail "$SO is missing or stale"
if [[ "${SKIP_IDL:-0}" != 1 ]]; then
  for a in "$IDL" "$TYPES"; do
    [[ -s "$a" && ! "$a" -ot "$SO" ]] || fail "$a is missing or stale"
  done
fi
echo "build check OK: $SO ($(stat -c %s "$SO") bytes)"
