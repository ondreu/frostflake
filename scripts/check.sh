#!/usr/bin/env bash
# Every check that needs no root, no network beyond package registries, and
# no display: formatting, Clippy, tests, the WASM and Windows builds, the
# frontend type checks, and every rootless harness on synthetic vaults.
# CI runs this on each push; run it before pushing.
#
#   scripts/check.sh            all checks
#   scripts/check.sh --quick    Rust checks and tests only
#   scripts/check.sh --ci-part=lint|tests|wasm|smoke   one CI slice
#
# Each harness prints its own "passed" line; the script stops at the first
# failure. Checks that need root, a display, or other machines (power-cut
# runs with dm-flakey, the full-disk harness, desktop window tests, browser
# tests, NAS runs) are listed in docs/verification.md. The frontend step
# needs wasm-bindgen, the version in Cargo.lock.
#
# CI splits the slices over parallel jobs with --ci-part. Every check still
# runs exactly once; without --ci-part the whole script runs in sequence
# (the local gate and the default invocation stay unchanged).
set -euo pipefail
cd "$(dirname "$0")/.."

part=all
args=()
for arg in "$@"; do
  case "$arg" in
    --ci-part=*) part="${arg#--ci-part=}" ;;
    --quick)     part=quick ;;
    *)           args+=("$arg") ;;
  esac
done
if ((${#args[@]} > 0)); then set -- "${args[@]}"; else set --; fi

step() { printf '\n== %s\n' "$*"; }

prep() {
  step "lock files"
  # Every tracked Cargo.lock must match its manifests: a crate's new dependency
  # also has to land in the separate desktop and syntax-harness workspaces.
  for manifest in apps/desktop/src-tauri/Cargo.toml crates/pkm-syntax/harness/Cargo.toml \
    crates/pkm-syntax/harness/fuzz/Cargo.toml crates/pkm-syntax/spike/Cargo.toml; do
    cargo metadata --locked --format-version 1 --manifest-path "$manifest" >/dev/null
  done

  step "syntax fixture catalogs"
  # CI runs the whole syntax harness with fetched specs; the catalog check needs
  # no specs and catches a duplicate fixture id before the push (December 9).
  cargo test --locked -q --manifest-path crates/pkm-syntax/harness/Cargo.toml \
    --test harness fixture_and_agreement_catalogs_are_usable
  # The sync server image builds from the files .dockerignore lets through
  # (lines starting with "!"); the workspace must resolve from those alone, so a
  # path dependency outside them (such as third_party/comrak) fails here too.
  docker_context=$(mktemp -d)
  while IFS= read -r line; do
    case "$line" in
      '!'*'/**') ;;
      '!'*) entry=${line#!}; entry=${entry%/}
        mkdir -p "$docker_context/$(dirname "$entry")"
        if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
          git ls-files -z -- "$entry" | while IFS= read -r -d '' file; do
            mkdir -p "$docker_context/$(dirname "$file")"; cp "$file" "$docker_context/$file"
          done
        else
          # A tarball checkout has no index; copy the whitelisted paths as they are.
          find "$entry" -type f -print0 | while IFS= read -r -d '' file; do
            mkdir -p "$docker_context/$(dirname "$file")"; cp "$file" "$docker_context/$file"
          done
        fi ;;
    esac
  done < .dockerignore
  cargo metadata --locked --format-version 1 --manifest-path "$docker_context/Cargo.toml" >/dev/null
  rm -rf "$docker_context"

  step "check-script asserts"
  node scripts/assert_lint.mjs
  node --test scripts/tests/draft_restart_wait.test.mjs
  node --test scripts/tests/sw_manifest_headers.test.mjs
  scripts/android_open_intent_test.sh
  scripts/android_capture_test.sh
  scripts/android_kotlin_test.sh
  scripts/android_secret_store_test.sh
  scripts/android_updates_test.sh
  node --test scripts/tests/updates.test.mjs
  scripts/tests/run_heavy_floor.sh
  scripts/tests/run_heavy_placement.sh
}

lint() {
  step "format"
  cargo fmt --all -- --check
  # The desktop crate is its own workspace, so the root check misses it.
  cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml -- --check

  step "clippy"
  cargo clippy --locked --workspace --all-targets -- -D warnings

  if rustup target list --installed 2>/dev/null | grep -q x86_64-pc-windows-gnu \
      && command -v x86_64-w64-mingw32-gcc >/dev/null; then
    step "windows (clippy)"
    cargo clippy --locked --target x86_64-pc-windows-gnu --all-targets \
      -p pkm-core -p pkm-vault-fs -p pkm-mcp -p pkm-sync -p pkm-sync-server -p pkm-sync-native -p pkm-mesh-native -p pkm-mesh-iroh -p pkm-relay \
      -- -D warnings
  fi

  if rustup target list --installed 2>/dev/null | grep -q aarch64-linux-android; then
    # Crates with C code (ring, aws-lc) need the Android NDK; these do not.
    step "android (type-check, no NDK)"
    cargo check --locked --target aarch64-linux-android \
      -p pkm-core -p pkm-vault-fs -p pkm-image -p pkm-mesh -p pkm-mesh-native -p pkm-profile -p pkm-sync
  fi
}

tests() {
  step "tests"
  cargo test --locked --workspace --no-run
  # One test works for minutes on one core (an hour of typing, with no clock in
  # it): beside the others, which leave it out.
  local hour hour_log status=0
  hour_log="$(mktemp)"
  cargo test --locked --workspace --test live_hour >"$hour_log" 2>&1 &
  hour=$!
  cargo test --locked --workspace -- --skip an_hour_of_typing_together_stays_small || status=$?
  wait "$hour" || status=$?
  cat "$hour_log"
  # A test that was renamed must not be left out by both.
  grep -q '^test an_hour_of_typing_together_stays_small \.\.\. ok$' "$hour_log" || status=1
  rm -f "$hour_log"
  ((status == 0)) || return "$status"
}

wasm() {
  step "wasm (pkm-sync, pkm-web, pkm-hearth-web, pkm-sync-web, pkm-profile, pkm-mesh, pkm-mesh-web, pkm-attachments-web, pkm-import-web, pkm-workflows-web, pkm-template-web, pkm-tasks-web)"
  cargo check --locked --target wasm32-unknown-unknown -p pkm-sync -p pkm-web -p pkm-hearth-web -p pkm-sync-web -p pkm-profile -p pkm-mesh -p pkm-mesh-web -p pkm-attachments-web -p pkm-import-web -p pkm-workflows-web -p pkm-template-web -p pkm-spell-web
}

smoke() {
  step "build"
  cargo build --locked -p pkm-mcp -p pkm-sync-server -p pkm-sync-native -p pkm-mesh-native
  bin=target/debug

  step "MCP smoke (plain, batch state, recovery state)"
  python3 scripts/smoke_mcp.py "$bin/pkm-mcp" '{vault}'
  python3 scripts/smoke_mcp.py env 'PKM_BATCH_STATE={state}' "$bin/pkm-mcp" '{vault}'
  python3 scripts/smoke_mcp.py env 'PKM_TEST_RECOVERY_STATE={state}' "$bin/pkm-mcp" '{vault}'
  step "MCP over HTTP"
  python3 scripts/smoke_mcp_http.py "$bin/pkm-mcp"
  step "crash points"
  python3 scripts/crash_mcp.py "$bin/pkm-mcp"
  step "sync failures"
  python3 scripts/sync_fault_mcp.py "$bin/pkm-mcp"
  step "sync server"
  python3 scripts/smoke_sync_server.py "$bin/pkm-sync-server"
  step "two vaults"
  python3 scripts/sync_two_vaults.py "$bin"
  step "MCP with sync"
  python3 scripts/sync_mcp.py "$bin"
  step "MCP with serverless sync"
  python3 scripts/mesh_mcp.py "$bin"
  step "power cut (process kills only)"
  python3 scripts/power_cut.py "$bin" --cut kill --rounds 2

  if command -v npm >/dev/null; then
    step "frontend type checks"
    # The web app imports the sync modules' generated bindings.
    npm --prefix apps/web run sync-wasm
    npm --prefix apps/web run mesh-wasm
    for app in apps/desktop apps/web; do
      [[ -d "$app/node_modules" ]] || npm --prefix "$app" ci --no-audit --no-fund
      (cd "$app" && npx tsc --noEmit)
    done
    step "shared UI tests"
    node --experimental-strip-types --test packages/ui/tests/*.test.ts apps/web/tests/*.test.ts
  fi

  printf '\nAll checks passed.\n'
}

case "$part" in
  all)    prep; lint; tests; wasm; smoke ;;
  quick)  prep; lint; tests; wasm ;;
  lint)   lint ;;
  tests)  prep; tests ;;
  wasm)   wasm ;;
  smoke)  smoke ;;
  *) printf 'unknown --ci-part: %s\n' "$part" >&2; exit 2 ;;
esac
