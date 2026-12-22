#!/usr/bin/env bash
# Move the symbols out of a release binary into a file of their own, so the
# package stays small and a crash report can still be read (docs/nightly.md).
#
#   scripts/split_symbols.sh BINARY SYMBOLS_DIR          split BINARY in place
#   scripts/split_symbols.sh --keep BINARY SYMBOLS_DIR   copy only; the packager strips
#
# Build with CARGO_PROFILE_RELEASE_STRIP=none and
# CARGO_PROFILE_RELEASE_DEBUG=line-tables-only first: neither changes the
# compiled code. OBJCOPY and STRIP pick the tools (the NDK's llvm-* for
# Android). Fails when BINARY holds no line tables: the symbols file would be
# useless and nobody would notice before a crash.
set -euo pipefail

keep=0
if [ "${1:-}" = --keep ]; then keep=1; shift; fi
binary=$(realpath "${1:?BINARY}")
out=${2:?SYMBOLS_DIR}
objcopy=${OBJCOPY:-objcopy}
strip=${STRIP:-strip}
symbols="$out/$(basename "$binary").debug"

mkdir -p "$out"
"$objcopy" --only-keep-debug "$binary" "$symbols"
if ! readelf -SW "$symbols" | grep -q '\.debug_line'; then
  echo "split_symbols: $binary has no line tables" >&2
  exit 1
fi
if [ "$keep" = 0 ]; then
  "$strip" --strip-all "$binary"
  (cd "$out" && "$objcopy" --add-gnu-debuglink="$(basename "$symbols")" "$binary")
fi
ls -l "$binary" "$symbols"
readelf -nW "$symbols" | grep -i 'build id' || { echo "split_symbols: $binary has no build ID to match a crash to" >&2; exit 1; }
