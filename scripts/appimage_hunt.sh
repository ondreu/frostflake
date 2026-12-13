#!/usr/bin/env bash
# Drives the released AppImage payload through tauri-driver on an Xvfb
# display. All vaults and app data are synthetic; nothing touches the user's
# desktop session. Run on Bazzite as:
#   scripts/run_heavy.sh --exclusive --wait -- \
#     scripts/desktop_rig.sh scripts/appimage_hunt.sh /repo/appimage/squashfs-root/AppRun
set -uo pipefail
cd "$(dirname "$0")/.."

app=${1:-/repo/appimage/squashfs-root/AppRun}
out=${PKM_HUNT_OUT:-/repo/appimage-hunt-out}
mkdir -p "$out/logs"
: > "$out/results.txt"

xvfb=
driver=
cleanup() {
  [[ -n "${driver:-}" ]] && kill "$driver" 2>/dev/null || true
  [[ -n "${xvfb:-}" ]] && kill "$xvfb" 2>/dev/null || true
  wait 2>/dev/null || true
}
trap cleanup EXIT

export DISPLAY=:97
rm -f /tmp/.X97-lock /tmp/.X11-unix/X97
Xvfb :97 -screen 0 1280x900x24 >"$out/logs/xvfb.log" 2>&1 &
xvfb=$!
sleep 2
tauri-driver >"$out/logs/tauri-driver.log" 2>&1 &
driver=$!
sleep 3

result=0
run() {
  local name=$1
  shift
  printf '\n== %s\n' "$name"
  "$@" >"$out/logs/$name.log" 2>&1
  local rc=$?
  printf '%s %s\n' "$rc" "$name" >> "$out/results.txt"
  printf '%s rc=%s\n' "$name" "$rc"
  if [[ $rc -ne 0 ]]; then
    result=1
    tail -n 25 "$out/logs/$name.log"
  fi
}

if [[ ${PKM_HUNT_ONLY:-0} != 1 ]]; then
  run welcome node scripts/desktop_welcome.mjs "$app"
  run create_vault node scripts/desktop_create_vault.mjs "$app" EXTRA=1
  run tags_similar node scripts/desktop_tags_search.mjs "$app"
fi
# desktop_panic_log.mjs is intentionally a debug-build harness: its synthetic
# panic is behind cfg!(debug_assertions), so a release AppImage answers with
# the generic worker_failed and never writes create_seed to panic.log. The
# AppImage panic check lives in desktop_appimage_hunt.mjs instead.
run hunt node scripts/desktop_appimage_hunt.mjs "$app" "$out/hunt"

printf '\nResults:\n'
cat "$out/results.txt"
exit "$result"
