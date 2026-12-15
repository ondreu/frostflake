#!/usr/bin/env bash
# Gated verification of the slash-menu checkout on the Bazzite desktop.
cd /home/ondreu/frostflake-slash-menu || exit 1
LOG=/home/ondreu/frostflake-slash-menu/verify-part1.log
: > "$LOG"
run() {
  local name="$1"; shift
  printf '=== %s commit=%s ===\n' "$name" "$(git rev-parse HEAD)" >> "$LOG"
  scripts/run_heavy.sh --wait -- "$@" >> "$LOG" 2>&1
  printf 'EXIT %s %s\n' "$name" "$?" >> "$LOG"
}
run ui-tests node --experimental-strip-types --test packages/ui/tests/edit-map.test.ts packages/ui/tests/slash-menu.test.ts
run tsc-web bash -c 'cd apps/web && ./node_modules/.bin/tsc --noEmit'
run tsc-desktop bash -c 'cd apps/desktop && ./node_modules/.bin/tsc --noEmit'
run check-sh scripts/check.sh
printf 'DONE part1\n' >> "$LOG"
