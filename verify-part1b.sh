#!/usr/bin/env bash
# Second attempt: real npm dependencies and a smaller Cargo target profile.
cd /home/ondreu/frostflake-slash-menu || exit 1
LOG=/home/ondreu/frostflake-slash-menu/verify-part1b.log
: > "$LOG"
rm -f apps/web/node_modules apps/desktop/node_modules
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0 CARGO_INCREMENTAL=0
run() {
  local name="$1"; shift
  printf '=== %s commit=%s ===\n' "$name" "$(git rev-parse HEAD)" >> "$LOG"
  scripts/run_heavy.sh --wait -- "$@" >> "$LOG" 2>&1
  printf 'EXIT %s %s\n' "$name" "$?" >> "$LOG"
  df -h /home/ondreu | tail -1 >> "$LOG"
}
run npm-ci-web npm --prefix apps/web ci --no-audit --no-fund
run npm-ci-desktop npm --prefix apps/desktop ci --no-audit --no-fund
run tsc-web bash -c 'cd apps/web && ./node_modules/.bin/tsc --noEmit'
run tsc-desktop bash -c 'cd apps/desktop && ./node_modules/.bin/tsc --noEmit'
run check-sh scripts/check.sh
printf 'DONE part1b\n' >> "$LOG"
