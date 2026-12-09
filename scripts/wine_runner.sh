#!/usr/bin/env bash
# Cargo runner for Windows test binaries under Wine (see docs/windows.md):
#
#   CARGO_TARGET_X86_64_PC_WINDOWS_GNU_RUNNER=scripts/wine_runner.sh \
#     cargo test --target x86_64-pc-windows-gnu -p pkm-core -p pkm-vault-fs
#
# Wine 9 (Ubuntu 24.04) aborted at start ("free(): invalid pointer") with the
# session container's full environment and ran with a small one, so the test
# binary gets a clean environment: only the Wine settings and the variables
# the tests read (PKM_*, RUST_*, CARGO_*) pass through. Wine is not Windows:
# results that depend on NTFS (streams, sharing modes, write-through) need a
# real Windows run.
set -euo pipefail
keep=()
while IFS= read -r -d '' entry; do
  case "$entry" in
    PKM_*=* | RUST_*=* | CARGO_*=*) keep+=("$entry") ;;
  esac
done < <(env -0)
exec env -i HOME="$HOME" PATH=/usr/bin:/bin LANG=C.UTF-8 \
  WINEPREFIX="${WINEPREFIX:-$HOME/.wine-frostflake}" WINEDEBUG="${WINEDEBUG:--all}" \
  ${keep[@]+"${keep[@]}"} wine "$@"
