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

# Heavy artifacts live on the Data disk under iris-frostflake (user decision
# 2026-12-09): /var/home is small, the Data disk has the room. A symlink keeps
# every existing absolute path (check.sh's target/debug, smoke scripts) valid.
ff_root=${FROSTFLAKE_DATA_ROOT:-/var/mnt/4cacb96b-3b90-4cff-97de-2d5ce70dbafa/iris-frostflake}
if [ -d "$ff_root" ]; then
  mkdir -p "$ff_root/target" "$ff_root/gradle" "$ff_root/avd"
  export GRADLE_USER_HOME="${GRADLE_USER_HOME:-$ff_root/gradle}"
  export ANDROID_AVD_HOME="${ANDROID_AVD_HOME:-$ff_root/avd}"
  export FROSTFLAKE_DATA_ROOT="$ff_root"
  root=$(git rev-parse --show-toplevel 2>/dev/null || pwd)
  # Unique per checkout path: many checkouts share the name rust-pkm, and a
  # shared target can check a stale crate from another checkout.
  name="$(basename "$root")-$(printf '%s' "$root" | sha256sum | cut -c1-12)"
  if [ ! -e "$root/target" ] && [ ! -L "$root/target" ]; then
    mkdir -p "$ff_root/target/$name"
    ln -s "$ff_root/target/$name" "$root/target"
  fi
  if [ -L "$root/target" ]; then
    export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$root/target}"
  fi
fi

export CARGO_BUILD_JOBS=4 RUST_TEST_THREADS=4
export NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--max-old-space-size=4096"
exec systemd-run --user --scope --quiet \
  -p MemoryHigh=14G -p MemoryMax=18G -p MemorySwapMax=2G \
  -- "$@"
