#!/usr/bin/env bash
# Run one heavy job (a build, check, browser test, or Android build) on the
# shared build desktop within the limits in AGENTS.md:
#
# - one of two lock slots (/var/home/ondreu/.iris-heavy-{1,2}.lock by
#   default); a browser or Android job (--exclusive) needs both, so it runs
#   alone;
# - started only while the 1-minute load is below 16;
# - inside a systemd user scope capped at MemoryHigh=14G, MemoryMax=18G,
#   MemorySwapMax=2G, so a runaway process is killed in its scope instead of
#   taking the machine down;
# - CARGO_BUILD_JOBS=4, RUST_TEST_THREADS=4, and a 4 GB Node heap.
#
# Usage: scripts/run_heavy.sh [--exclusive] [--wait] -- COMMAND [ARGS...]
#   --exclusive  hold both slots (Playwright, Android, emulator)
#   --wait       retry every 30 s until slots are free and the load is low,
#                instead of exiting with 75
#
# Exit status: the command's, or 75 when no slot is free (without --wait).
set -euo pipefail

lock_dir=${HEAVY_LOCK_DIR:-/var/home/ondreu}
max_load=${HEAVY_MAX_LOAD:-16}
exclusive=0
wait=0
while [[ $# -gt 0 ]]; do
  case $1 in
    --exclusive) exclusive=1 ;;
    --wait) wait=1 ;;
    --) shift; break ;;
    *) echo "run_heavy: unknown option $1" >&2; exit 2 ;;
  esac
  shift
done
[[ $# -gt 0 ]] || { echo "run_heavy: no command given" >&2; exit 2; }

load_ok() {
  local load
  read -r load _ < /proc/loadavg
  awk -v l="$load" -v m="$max_load" 'BEGIN { exit !(l < m) }'
}

# Take the slots on file descriptors 8 and 9; they are released when this
# script exits, whatever the command does.
acquire() {
  exec 8>"$lock_dir/.iris-heavy-1.lock" 9>"$lock_dir/.iris-heavy-2.lock"
  if [[ $exclusive == 1 ]]; then
    flock -n 8 || return 1
    flock -n 9 || { flock -u 8; return 1; }
  else
    flock -n 8 || flock -n 9 || return 1
  fi
}

until load_ok && acquire; do
  if [[ $wait == 0 ]]; then
    echo "run_heavy: no free slot or load too high; try again later" >&2
    exit 75
  fi
  sleep 30
done

export CARGO_BUILD_JOBS=4 RUST_TEST_THREADS=4
export NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--max-old-space-size=4096"
exec systemd-run --user --scope --quiet \
  -p MemoryHigh=14G -p MemoryMax=18G -p MemorySwapMax=2G \
  -- "$@"
