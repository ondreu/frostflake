#!/usr/bin/env bash
# Iris: object bindings gates on the local merge (objects-core + bindings).
set -uo pipefail
cd "$(dirname "$0")"
export PATH=$HOME/.cargo/bin:$HOME/.local/bin:$PATH
export CARGO_TERM_COLOR=never
echo "=== start $(date -u) HEAD $(git rev-parse --short HEAD)"
echo "=== metadata"
cargo metadata --format-version 1 > /tmp/objects-metadata.json 2>&1
echo "EXIT=$?"
echo "=== fmt"
cargo fmt --all
echo "EXIT=$?"
git diff --stat | tail -5
echo "=== fmt-check"
cargo fmt --all -- --check
echo "EXIT=$?"
echo "=== clippy"
cargo clippy --workspace --all-targets -- -D warnings
echo "EXIT=$?"
echo "=== test"
cargo test -p pkm-mcp -p pkm-vault-fs -p pkm-objects -p pkm-web
echo "EXIT=$?"
echo "=== end $(date -u)"
echo "ALL_DONE"
