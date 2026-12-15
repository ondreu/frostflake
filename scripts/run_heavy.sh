#!/usr/bin/env bash
# Run one heavy job (a build, check, browser test, or Android build) on the
# shared build desktop within the limits in AGENTS.md:
#
# - one of two lock slots (/var/home/ondreu/.iris-heavy-{1,2}.lock by
#   default); a browser or Android job (--exclusive) needs both, so it runs
#   alone;
# - started only while the 1-minute load is below 16;
# - refused (exit 75, so --wait keeps retrying) while a disk-guard pause
#   marker exists, while /var/home has under 5 GB free, or while no disk can
#   hold the checkout target/: the Data disk (the filesystem holding
#   FROSTFLAKE_DATA_ROOT) needs its 30 GB floor plus one estimated job
#   (8 GB), else /var/home keeps its 5 GB floor plus the job estimate;
# - inside a systemd user scope capped at MemoryHigh=14G, MemoryMax=18G,
#   MemorySwapMax=2G, so a runaway process is killed in its scope instead of
#   taking the machine down;
# - CARGO_BUILD_JOBS=4, RUST_TEST_THREADS=4, and a 4 GB Node heap;
# - smaller build output: no incremental data and line-tables-only debug info
#   for dev and test builds (a full target was about 30 GB per checkout on
#   December 11, and six checkouts did not fit on the Data disk);
# - on the Bazzite desktop, NODE_PATH / PLAYWRIGHT_BROWSERS_PATH pointing at
#   the pinned user-level install in $FROSTFLAKE_DATA_ROOT/tools/node-playwright
#   (see scripts/node_playwright.sh), when that folder exists.
#
# Usage: scripts/run_heavy.sh [--exclusive] [--wait] -- COMMAND [ARGS...]
# Desktop window checks on Bazzite (host has no glib-2.0.pc): wrap the rig
# container so the slot, load check, disk floors and memory scope apply to
# the podman process on the host:
#   scripts/run_heavy.sh --exclusive --wait -- scripts/desktop_rig.sh scripts/desktop_checks.sh
# Never run check.sh, web_checks.sh, desktop_checks.sh or any cargo/npm/
# Playwright build outside run_heavy.sh; if it refuses, wait with --wait.
#   --exclusive  hold both slots (Playwright, Android, emulator)
#   --wait       retry every 30 s until slots are free and the load is low,
#                instead of exiting with 75
#
# Exit status: the command's, or 75 when no slot is free or a disk floor /
# pause marker blocks the start (without --wait).
#
# Env overrides: PKM_HEAVY_PAUSE_MARKERS (colon-separated; empty disables),
# PKM_HEAVY_MIN_HOME_GB (default 5), PKM_HEAVY_MIN_DATA_GB (default 30),
# PKM_HEAVY_JOB_EST_GB (default 8; estimated target size a disk must hold on
# top of its floor), PKM_HEAVY_HOME_CACHE_ROOT (default
# /var/home/ondreu/.cache/iris-frostflake/target on Bazzite, else
# $HOME/.cache/iris-frostflake/target),
# PKM_HEAVY_NO_SCOPE=1 (tests only: skip systemd-run),
# PKM_NODE_PLAYWRIGHT_DIR (default $FROSTFLAKE_DATA_ROOT/tools/node-playwright;
# empty disables the Playwright env below).
set -euo pipefail

lock_dir=${HEAVY_LOCK_DIR:-/var/home/ondreu}
max_load=${HEAVY_MAX_LOAD:-16}
min_home_gb=${PKM_HEAVY_MIN_HOME_GB:-5}
min_data_gb=${PKM_HEAVY_MIN_DATA_GB:-30}
job_est_gb=${PKM_HEAVY_JOB_EST_GB:-8}
# Same pause markers the NAS disk guard writes (/opt/data/home/.frostflake-*.alert)
# and frostflake-heavy.sh honours; on the Bazzite desktop that directory does
# not exist, so the defaults never match there. Colon-separated, overridable.
pause_markers=${PKM_HEAVY_PAUSE_MARKERS:-/opt/data/home/.frostflake-disk-guard.alert:/opt/data/home/.frostflake-desktop-disk.alert:/opt/data/home/.frostflake-data-disk.alert}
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

# Free GB on a path's filesystem (floor to whole GB, like the guard probe).
free_gb() {
  df -P "$1" 2>/dev/null | awk 'NR==2{print int($4/1048576)}'
}

# Set block_reason and return 1 when a marker or floor blocks the start;
# return 0 when clear. Placement is decided here and stored in
# target_disk ("data" or "home") for the symlink step below: the Data disk
# (the filesystem holding FROSTFLAKE_DATA_ROOT, defaulting to the Bazzite
# Data-disk iris-frostflake root; the checkout's own filesystem elsewhere)
# keeps the target while it holds floor + one estimated job; when it does
# not, /var/home takes the target while it keeps its floor + the estimate;
# when neither fits the job is refused. The bare /var/home floor is always
# enforced too, and a pause marker always blocks.
block_reason=
target_disk=
disk_blocked() {
  local marker data_root data_path data_free home_free
  block_reason=
  target_disk=
  if [ -n "$pause_markers" ]; then
    local IFS=:
    for marker in $pause_markers; do
      if [ -e "$marker" ]; then
        block_reason="disk guard pause marker $marker exists"
        return 1
      fi
    done
  fi
  home_free=$(free_gb "${HOME:-/}")
  if [ -n "$home_free" ] && [ "$home_free" -lt "$min_home_gb" ]; then
    block_reason="/var/home has ${home_free} GB free (floor ${min_home_gb} GB)"
    return 1
  fi
  data_root=${FROSTFLAKE_DATA_ROOT:-/var/mnt/4cacb96b-3b90-4cff-97de-2d5ce70dbafa/iris-frostflake}
  data_path=$data_root
  [ -d "$data_path" ] || data_path=$(dirname "$data_path")
  data_free=$(free_gb "$data_path")
  if [ -z "$data_free" ] || [ "$data_free" -ge $(( min_data_gb + job_est_gb )) ]; then
    target_disk=data
    return 0
  fi
  if [ -n "$home_free" ] && [ "$home_free" -ge $(( min_home_gb + job_est_gb )) ]; then
    target_disk=home
    return 0
  fi
  block_reason="no disk can hold the target: Data disk has ${data_free} GB free (needs floor ${min_data_gb} GB + ${job_est_gb} GB job), /var/home has ${home_free:-unknown} GB free (needs floor ${min_home_gb} GB + ${job_est_gb} GB job)"
  return 1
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

until disk_blocked && load_ok && acquire; do
  if [ -n "$block_reason" ]; then
    echo "run_heavy: refused: $block_reason" >&2
  fi
  if [[ $wait == 0 ]]; then
    [ -n "$block_reason" ] || echo "run_heavy: no free slot or load too high; try again later" >&2
    exit 75
  fi
  sleep 30
done

# Re-check right before starting (after any --wait queueing and slot wait):
# disk space may have dropped below a floor while waiting. On a hit, release
# the slot and loop back into the wait (or exit 75 without --wait).
while ! disk_blocked; do
  flock -u 8 2>/dev/null || true
  flock -u 9 2>/dev/null || true
  echo "run_heavy: refused: $block_reason" >&2
  if [[ $wait == 0 ]]; then
    exit 75
  fi
  until disk_blocked && load_ok && acquire; do
    sleep 30
  done
done

# Heavy artifacts live on the Data disk under iris-frostflake (user decision
# 2026-12-09): /var/home is small, the Data disk has the room. When the Data
# disk cannot hold floor + one estimated job, the checkout target instead
# goes under /var/home's iris-frostflake cache (user approved December 12):
# /var/home/.cache/iris-frostflake/target/<checkout> — Gradle/AVD stay on
# the Data disk. A symlink keeps every existing absolute path (check.sh's
# target/debug, smoke scripts) valid either way.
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
  case "$target_disk" in
    home)
      home_cache_root=${PKM_HEAVY_HOME_CACHE_ROOT:-${HOME:-/var/home/ondreu}/.cache/iris-frostflake/target}
      mkdir -p "$home_cache_root"
      target_home=$home_cache_root/$name
      ;;
    *)
      target_home=$ff_root/target/$name
      ;;
  esac
  if [ ! -e "$root/target" ] && [ ! -L "$root/target" ]; then
    mkdir -p "$target_home"
    ln -s "$target_home" "$root/target"
  fi
  if [ -L "$root/target" ]; then
    export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$root/target}"
  fi
fi

export CARGO_BUILD_JOBS=4 RUST_TEST_THREADS=4
export CARGO_INCREMENTAL="${CARGO_INCREMENTAL:-0}"
export CARGO_PROFILE_DEV_DEBUG="${CARGO_PROFILE_DEV_DEBUG:-line-tables-only}"
export CARGO_PROFILE_TEST_DEBUG="${CARGO_PROFILE_TEST_DEBUG:-line-tables-only}"
export NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--max-old-space-size=4096"
# Pinned user-level Playwright on the Bazzite desktop (install it once with
# scripts/node_playwright.sh). Only when the folder exists, so CI (which
# installs playwright@1 globally) and other hosts are unaffected. Callers
# win: NODE_PATH is prepended to, PLAYWRIGHT_BROWSERS_PATH only filled.
pw_dir=${PKM_NODE_PLAYWRIGHT_DIR:-${FROSTFLAKE_DATA_ROOT:-/var/mnt/4cacb96b-3b90-4cff-97de-2d5ce70dbafa/iris-frostflake}/tools/node-playwright}
if [ -n "$pw_dir" ] && [ -d "$pw_dir/node_modules/playwright" ]; then
  export NODE_PATH="$pw_dir/node_modules${NODE_PATH:+:$NODE_PATH}"
  export PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$pw_dir/browsers}"
fi
if [[ ${PKM_HEAVY_NO_SCOPE:-0} == 1 ]]; then
  exec "$@"
fi
exec systemd-run --user --scope --quiet \
  -p MemoryHigh=14G -p MemoryMax=18G -p MemorySwapMax=2G \
  -- "$@"
