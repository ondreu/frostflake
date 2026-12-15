#!/usr/bin/env bash
# Iris: object bindings gates, part 2 (tests, smoke, wasm size, typechecks).
set -uo pipefail
cd "$(dirname "$0")"
export PATH=$HOME/.cargo/bin:$HOME/.local/bin:$PATH
export CARGO_TERM_COLOR=never
echo "=== start $(date -u) HEAD $(git rev-parse --short HEAD)"
echo "=== test"
cargo test -p pkm-mcp -p pkm-vault-fs -p pkm-objects -p pkm-web 2>&1 | grep -E "test result|FAILED|panicked|^error" | head -20
echo "EXIT=${PIPESTATUS[0]}"
echo "=== build-mcp"
cargo build -p pkm-mcp
echo "EXIT=$?"
echo "=== smoke-plain"
python3 scripts/smoke_mcp.py target/debug/pkm-mcp '{vault}' 2>&1 | tail -3
echo "EXIT=${PIPESTATUS[0]}"
echo "=== smoke-batch"
python3 scripts/smoke_mcp.py env 'PKM_BATCH_STATE={state}' target/debug/pkm-mcp '{vault}' 2>&1 | tail -4
echo "EXIT=${PIPESTATUS[0]}"
echo "=== smoke-recovery"
python3 scripts/smoke_mcp.py env 'PKM_TEST_RECOVERY_STATE={state}' target/debug/pkm-mcp '{vault}' 2>&1 | tail -4
echo "EXIT=${PIPESTATUS[0]}"
echo "=== web-build"
npm --prefix apps/web run build 2>&1 | tail -8
echo "EXIT=${PIPESTATUS[0]}"
echo "=== wasm-size"
node crates/pkm-syntax/harness/wasm-size.mjs
echo "EXIT=$?"
echo "=== desktop-build"
npm --prefix apps/desktop run build 2>&1 | tail -6
echo "EXIT=${PIPESTATUS[0]}"
echo "=== end $(date -u)"
echo "ALL_DONE"
