#!/usr/bin/env bash
# Iris: object bindings gates, part 4 (frontend deps and typechecks).
set -uo pipefail
cd "$(dirname "$0")"
export PATH=/home/linuxbrew/.linuxbrew/bin:$HOME/.cargo/bin:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin
export CARGO_TERM_COLOR=never
echo "=== start $(date -u)"
echo "=== npm-ci-web"
(cd apps/web && npm ci 2>&1 | tail -4)
echo "EXIT=$?"
echo "=== npm-ci-desktop"
(cd apps/desktop && npm ci 2>&1 | tail -4)
echo "EXIT=$?"
echo "=== web-build"
npm --prefix apps/web run build 2>&1 | tail -10
echo "EXIT=${PIPESTATUS[0]}"
echo "=== wasm-size"
node crates/pkm-syntax/harness/wasm-size.mjs
echo "EXIT=$?"
echo "=== desktop-build"
npm --prefix apps/desktop run build 2>&1 | tail -10
echo "EXIT=${PIPESTATUS[0]}"
echo "=== end $(date -u)"
echo "ALL_DONE"
