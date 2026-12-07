#!/usr/bin/env bash
# The A2 syntax latency gates and the checkpoint regression guard. This is a
# milestone benchmark, not a CI check: run it at each A2/B milestone and record
# the table in docs/verification.md.
#
#   scripts/syntax_bench.sh                  native and Chromium WASM
#   scripts/syntax_bench.sh --native-only    native cases only
#
# Chromium needs `playwright` reachable through NODE_PATH (or installed next
# to this repository); the WASM probe is built for wasm32-unknown-unknown.
set -euo pipefail
cd "$(dirname "$0")/.."

native_only=0
chromium_arg=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --native-only) native_only=1; shift ;;
    --chromium) chromium_arg=(--chromium "${2:?--chromium needs a path}"); shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

step() { printf '\n== %s\n' "$*"; }

step "native release probe"
cargo build --locked --release -p pkm-syntax --example measure_syntax

if [[ "$native_only" -eq 0 ]]; then
  step "wasm release probe"
  cargo build --locked --release --target wasm32-unknown-unknown -p pkm-syntax --example measure_syntax
fi

step "cases"
commit=$(git rev-parse --short HEAD 2>/dev/null || echo "unknown")
args=(--commit "$commit")
[[ "$native_only" -eq 1 ]] && args+=(--native-only)
[[ ${#chromium_arg[@]} -gt 0 ]] && args+=("${chromium_arg[@]}")
python3 crates/pkm-syntax/harness/syntax_bench.py "${args[@]}"
