#!/usr/bin/env bash
# Exclusive browser gates for the slash-menu checkout on the Bazzite desktop.
cd /home/ondreu/frostflake-slash-menu || exit 1
LOG=/home/ondreu/frostflake-slash-menu/verify-part2.log
: > "$LOG"
export NODE_PATH=/home/ondreu/pkm-a2-tools/node_modules
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0 CARGO_INCREMENTAL=0
run() {
  local name="$1"; shift
  printf '=== %s commit=%s ===\n' "$name" "$(git rev-parse HEAD)" >> "$LOG"
  scripts/run_heavy.sh --exclusive --wait -- "$@" >> "$LOG" 2>&1
  printf 'EXIT %s %s\n' "$name" "$?" >> "$LOG"
}
run tsc-web bash -c 'cd apps/web && ./node_modules/.bin/tsc --noEmit'
run web-checks scripts/web_checks.sh
run web-mobile node scripts/web_mobile.mjs
run desktop-checks bash /home/ondreu/frostflake-slash-menu/desktop-checks-rig.sh
printf 'DONE part2\n' >> "$LOG"
