#!/usr/bin/env bash
# Iris: object bindings gates, part 3 (smoke runs, typechecks, wasm size).
set -uo pipefail
cd "$(dirname "$0")"
export PATH=$HOME/.cargo/bin:$HOME/.local/bin:/home/linuxbrew/.linuxbrew/bin:/usr/local/bin:/usr/bin:/bin
export CARGO_TERM_COLOR=never
echo "=== start $(date -u) HEAD $(git rev-parse --short HEAD)"
echo "=== smoke-plain"
python3 scripts/smoke_mcp.py target/debug/pkm-mcp '{vault}' 2>&1 | tail -6
echo "EXIT=${PIPESTATUS[0]}"
echo "=== smoke-batch"
python3 scripts/smoke_mcp.py env 'PKM_BATCH_STATE={state}' target/debug/pkm-mcp '{vault}' 2>&1 | tail -6
echo "EXIT=${PIPESTATUS[0]}"
echo "=== smoke-recovery"
python3 scripts/smoke_mcp.py env 'PKM_TEST_RECOVERY_STATE={state}' target/debug/pkm-mcp '{vault}' 2>&1 | tail -6
echo "EXIT=${PIPESTATUS[0]}"
echo "=== web-build"
npm --prefix apps/web run build 2>&1 | tail -10
echo "EXIT=${PIPESTATUS[0]}"
echo "=== wasm-size"
node crates/pkm-syntax/harness/wasm-size.mjs
echo "EXIT=$?"
echo "=== desktop-build"
npm --prefix apps/desktop run build 2>&1 | tail -8
echo "EXIT=${PIPESTATUS[0]}"
echo "=== end $(date -u)"
echo "ALL_DONE"
