#!/usr/bin/env bash
# The native desktop window checks: builds the desktop app with its bundled
# frontend, starts Xvfb (unless DISPLAY is set) and tauri-driver, and runs
# scripts/desktop_window.mjs, desktop_tags_search.mjs, desktop_daily_open.mjs,
# desktop_attachments.mjs, desktop_media.mjs, desktop_recording.mjs, desktop_embeds.mjs, desktop_canvas_live.mjs, desktop_sync.mjs, desktop_welcome.mjs,
# desktop_mesh.mjs, desktop_mesh_setup.mjs, desktop_mesh_two_apps.mjs,
# desktop_live_typing.mjs, and desktop_server_setup.mjs on synthetic vaults.
#
# Needs WebKitGTK 4.1 (libwebkit2gtk-4.1-dev), WebKitWebDriver
# (webkit2gtk-driver), Xvfb, Node 22, and tauri-driver (cargo install
# tauri-driver --locked); for the recording check also pulseaudio and
# GStreamer's base, good and PulseAudio plug-ins. CI runs it in the `desktop` job.
#
# CI splits the stages over parallel jobs with
# --ci-part=build|window|rest1|rest2|rest3 (rest is all three rest parts in
# sequence). Every stage still runs, exactly once; without --ci-part the whole
# script runs in sequence (the local gate and the default invocation stay
# unchanged). --ci-part=update is apart from them: it needs two AppImages, made
# by scripts/update_test_builds.sh, in the folder PKM_UPDATE_BUILDS.
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/probes.sh

part=all
args=()
for arg in "$@"; do
  case "$arg" in
    --ci-part=*) part="${arg#--ci-part=}" ;;
    *) args+=("$arg") ;;
  esac
done
if ((${#args[@]} > 0)); then set -- "${args[@]}"; else set --; fi

step() { printf '\n== %s\n' "$*"; }
cleanup() {
  [[ -n "${driver:-}" ]] && kill "$driver" 2>/dev/null || true
  [[ -n "${xvfb:-}" ]] && kill "$xvfb" 2>/dev/null || true
}
trap cleanup EXIT

desktop_path() { printf '%s\n' "${CARGO_TARGET_DIR:-apps/desktop/src-tauri/target}/debug/pkm-desktop"; }

start_display() {
  if [[ -z "${DISPLAY:-}" ]]; then
    Xvfb :97 -screen 0 1280x900x24 >/dev/null 2>&1 &
    xvfb=$!
    export DISPLAY=:97
    sleep 1
  fi
  tauri-driver >/dev/null 2>&1 &
  driver=$!
  sleep 2
}

build() {
  step "build"
  [[ -d apps/desktop/node_modules ]] || npm --prefix apps/desktop ci --no-audit --no-fund
  npm --prefix apps/desktop run build
  cargo build --locked --features custom-protocol --manifest-path apps/desktop/src-tauri/Cargo.toml
  # The desktop crate is its own workspace, so the root checks never ran its
  # unit tests (December 12: the closed-stderr regression test lives there).
  # With the features of the build above, so the app is not built again beside its
  # tests: two compilers at once share Tauri's folder of packed page files, and one
  # took a file the other was still writing. The app then stayed at its start screen.
  cargo test --locked --features custom-protocol --manifest-path apps/desktop/src-tauri/Cargo.toml
  cargo build --locked -p pkm-mcp -p pkm-sync-server -p pkm-sync-native -p pkm-mesh-native
  cargo build --locked -p pkm-relay --example local_relay
}

window_scripts() {
  local desktop=$1
  # The app serves a vault to an AI client by itself, without a window.
  step "MCP server inside the app"
  probe python3 scripts/smoke_mcp.py env 'PKM_BATCH_STATE={state}' "$desktop" mcp '{vault}'
  step "desktop window"
  strict node scripts/desktop_window.mjs "$desktop" target/debug/pkm-mcp
  probe node scripts/desktop_tags_search.mjs "$desktop"
  step "desktop daily quick access"
  probe node scripts/desktop_daily_open.mjs "$desktop"
  strict node scripts/desktop_folder_operations.mjs "$desktop"
  # V9R-08: WM refuses borderless mode; the window still starts with native
  # chrome and a note can be created and saved (test-only debug switch).
  probe node scripts/desktop_native_chrome.mjs "$desktop"
  step "desktop settings about"
  probe node scripts/desktop_settings_about.mjs "$desktop"
}

rest1_scripts() {
  local desktop=$1
  step "desktop safety backup"
  strict node scripts/desktop_safety_backup.mjs "$desktop"
  step "desktop reminders"
  probe node scripts/desktop_reminders.mjs "$desktop"
  step "desktop attachments"
  probe node scripts/desktop_attachments.mjs "$desktop"
  step "desktop sound and video over 2 GB"
  probe node scripts/desktop_media.mjs "$desktop"
  step "desktop sound recording"
  # Its microphone is a sound server of its own; a computer without that program leaves this one to CI.
  if [[ -n "${CI:-}" ]] || command -v pulseaudio >/dev/null; then strict node scripts/desktop_recording.mjs "$desktop"
  else echo "skipped: no pulseaudio here"; fi
  step "desktop embeds"
  probe node scripts/desktop_embeds.mjs "$desktop"
  step "desktop canvas with web pages and videos: sharp, in place, no lag"
  probe node scripts/desktop_canvas_live.mjs "$desktop"
  step "desktop csv conversion"
  probe node scripts/desktop_csv_convert.mjs "$desktop"
  step "desktop PDF and vault export"
  strict node scripts/desktop_export.mjs "$desktop"
  step "desktop full-grid parity"
  probe node scripts/desktop_grid_parity.mjs "$desktop"
  step "desktop object notebook preview, apply and Undo"
  strict node apps/desktop/src-tauri/tests/object-notebook.mjs "$desktop"
  # Moved here from rest2: rest2 (sync + welcome) was the long pole on the
  # desktop critical path while rest1 had the shortest harness list.
  step "desktop create vault"
  probe node scripts/desktop_create_vault.mjs "$desktop" EXTRA=1
}

rest2_scripts() {
  local desktop=$1
  step "desktop sync"
  strict node scripts/desktop_sync.mjs "$desktop" target/debug
  step "desktop welcome"
  probe node scripts/desktop_welcome.mjs "$desktop"
  step "desktop menus and start"
  probe node scripts/desktop_menus.mjs "$desktop"
  step "desktop panic log"
  probe node scripts/desktop_panic_log.mjs "$desktop"
}

rest3_scripts() {
  local desktop=$1
  step "desktop mesh"
  strict node scripts/desktop_mesh.mjs "$desktop" target/debug
  step "desktop mesh setup"
  probe node scripts/desktop_mesh_setup.mjs "$desktop" target/debug
  step "desktop mesh, two app instances"
  probe node scripts/desktop_mesh_two_apps.mjs "$desktop" target/debug/examples/local_relay target/debug/pkm-sync-server
  step "desktop live typing, two app instances"
  strict node scripts/desktop_live_typing.mjs "$desktop" target/debug
  step "desktop server setup"
  probe node scripts/desktop_server_setup.mjs "$desktop" target/debug
}

# The desktop app and the web app as two devices of one user. Needs a built
# apps/web/dist, which the desktop build does not make.
devices_scripts() {
  local desktop=$1
  step "own devices, desktop and web"
  probe node scripts/own_devices.mjs "$desktop" target/debug/examples/local_relay
}

# Each entry point starts one display/driver, then runs its scripts in order.
# `rest` keeps the original sequence for the local gate and default invocation.
window() {
  local desktop
  desktop="$(desktop_path)"
  start_display
  window_scripts "$desktop"
}

rest() {
  local desktop
  desktop="$(desktop_path)"
  start_display
  rest1_scripts "$desktop"
  rest2_scripts "$desktop"
  rest3_scripts "$desktop"
  if [[ -f apps/web/dist/index.html ]]; then devices_scripts "$desktop"
  else printf 'NOT RUN: own_devices.mjs needs apps/web/dist (npm --prefix apps/web run build)\n'; fi
}

rest1() {
  local desktop
  desktop="$(desktop_path)"
  start_display
  rest1_scripts "$desktop"
}

rest2() {
  local desktop
  desktop="$(desktop_path)"
  start_display
  rest2_scripts "$desktop"
}

rest3() {
  local desktop
  desktop="$(desktop_path)"
  start_display
  rest3_scripts "$desktop"
}

devices() {
  local desktop
  desktop="$(desktop_path)"
  start_display
  devices_scripts "$desktop"
}

update() {
  step "desktop update, one AppImage to the next"
  [[ -f "${PKM_UPDATE_BUILDS:-}/Frostflake-902.AppImage" ]] || scripts/update_test_builds.sh "${PKM_UPDATE_BUILDS:?}" appimage
  start_display
  node scripts/desktop_update.mjs "$PKM_UPDATE_BUILDS" ${PKM_UPDATE_SHOTS:+"$PKM_UPDATE_SHOTS"}
}

case "$part" in
  all)    build; window "$@"; rest "$@" ;;
  build)  build ;;
  window) window "$@" ;;
  rest)   rest "$@" ;;
  rest1)  rest1 "$@" ;;
  rest2)  rest2 "$@" ;;
  rest3)  rest3 "$@" ;;
  devices) devices ;;
  update) update ;;
  *) printf 'unknown --ci-part: %s\n' "$part" >&2; exit 2 ;;
esac

probes_done
if [[ "$part" == all || "$part" == rest || "$part" == rest1 || "$part" == rest2 || "$part" == rest3 || "$part" == devices ]]; then
  printf '\nDesktop checks passed.\n'
fi
