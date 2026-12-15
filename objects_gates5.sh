#!/usr/bin/env bash
# Iris: object bindings gates, part 5 (desktop Tauri crate clippy in the rig image).
set -uo pipefail
cd "$(dirname "$0")"
REPO=$(pwd)
echo "=== start $(date -u)"
podman run --rm --security-opt label=disable \
  -v "$REPO":/repo -v "$HOME/.cargo":/root/.cargo -v "$HOME/.rustup":/root/.rustup \
  -e PATH=/root/.cargo/bin:/usr/local/bin:/usr/bin:/bin \
  -e CARGO_HOME=/root/.cargo -e RUSTUP_HOME=/root/.rustup \
  -e CARGO_BUILD_JOBS=4 -e CARGO_TERM_COLOR=never \
  localhost/pkm-a2-rig:1 bash -c 'cd /repo && cargo clippy --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings' 2>&1 | tail -25
echo "EXIT=${PIPESTATUS[0]}"
echo "=== end $(date -u)"
echo "ALL_DONE"
