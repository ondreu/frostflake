#!/usr/bin/env bash
# Final gates on the exact pushed slash-menu commit, Bazzite desktop.
cd /home/ondreu/frostflake-slash-menu || exit 1
LOG=/home/ondreu/frostflake-slash-menu/verify-final.log
: > "$LOG"
export NODE_PATH=/home/ondreu/pkm-a2-tools/node_modules
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0 CARGO_INCREMENTAL=0
run() {
  local name="$1"; local exclusive="$2"; shift 2
  printf '=== %s commit=%s ===\n' "$name" "$(git rev-parse HEAD)" >> "$LOG"
  if [[ "$exclusive" == "yes" ]]; then
    scripts/run_heavy.sh --exclusive --wait -- "$@" >> "$LOG" 2>&1
  else
    scripts/run_heavy.sh --wait -- "$@" >> "$LOG" 2>&1
  fi
  printf 'EXIT %s %s\n' "$name" "$?" >> "$LOG"
  df -h /home/ondreu | tail -1 >> "$LOG"
}
run npm-ci-web no npm --prefix apps/web ci --no-audit --no-fund
run npm-ci-desktop no npm --prefix apps/desktop ci --no-audit --no-fund
run ui-tests no node --experimental-strip-types --test packages/ui/tests/*.test.ts
run tsc-web no bash -c 'cd apps/web && ./node_modules/.bin/tsc --noEmit'
run tsc-desktop no bash -c 'cd apps/desktop && ./node_modules/.bin/tsc --noEmit'
run check-sh no scripts/check.sh
run web-checks yes scripts/web_checks.sh
run web-mobile yes node scripts/web_mobile.mjs
run desktop-checks yes bash /home/ondreu/frostflake-slash-menu/desktop-checks-rig2.sh
printf 'DONE final\n' >> "$LOG"
