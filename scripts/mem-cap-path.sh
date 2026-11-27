# Sourced by the other scripts: locates the machine's memory-cap wrapper.
# Override with NIARA_MEM_CAP_SCRIPT=/path/to/mem-cap.sh.
MEM_CAP="${NIARA_MEM_CAP_SCRIPT:-$HOME/niara-exchange-solana/scripts/mem-cap.sh}"
if [[ ! -f "$MEM_CAP" ]]; then
  echo "mem-cap wrapper not found at $MEM_CAP (set NIARA_MEM_CAP_SCRIPT)" >&2
  exit 1
fi
