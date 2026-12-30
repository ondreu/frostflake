#!/usr/bin/env bash
# End-to-end Android smoke test: build the debug APK, install it, launch it,
# create a vault through the shared welcome screen, edit a seeded BOM+CRLF
# note, and check the bytes through adb. Not part of scripts/check.sh; it
# needs an emulator with KVM (or a connected device).
#
#   scripts/android_smoke.sh
#
# Environment:
#   ANDROID_HOME   SDK path (default: $HOME/pkm-android-build/sdk)
#   ANDROID_AVD    AVD name (default: pkm_test)
#   ANDROID_SERIAL use a connected device/emulator instead of starting one
#   PKM_SMOKE_BUILD=0  skip the Gradle build and use the existing APK
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT=$(pwd)
ANDROID_HOME=${ANDROID_HOME:-$HOME/pkm-android-build/sdk}
ANDROID_SDK_ROOT=${ANDROID_SDK_ROOT:-$ANDROID_HOME}
export ANDROID_HOME ANDROID_SDK_ROOT
ADB=${ADB:-$ANDROID_HOME/platform-tools/adb}
EMULATOR=${EMULATOR:-$ANDROID_HOME/emulator/emulator}
AVD=${ANDROID_AVD:-pkm_test}
PACKAGE=dev.frostflake.Frostflake
ACTIVITY=$PACKAGE/.MainActivity
VAULT=${ANDROID_SMOKE_VAULT:-Smoke}
NOTE="vaults/$VAULT/Inbox/Smoke-note.md"
MARKER=MARKER
REPLACEMENT="Android smoke edit"
BUILD=${PKM_SMOKE_BUILD:-1}
TMP=$(mktemp -d)
EMU_PID=
PORT=9222
trap 'cleanup' EXIT

cleanup() {
  "$ADB" forward --remove "tcp:$PORT" >/dev/null 2>&1 || true
  if [ -n "$EMU_PID" ]; then
    kill "$EMU_PID" >/dev/null 2>&1 || true
    wait "$EMU_PID" 2>/dev/null || true
  fi
  rm -rf "$TMP"
}

say() { printf '\n== %s\n' "$*"; }
die() { printf 'android_smoke: %s\n' "$*" >&2; exit 1; }

[ -x "$ADB" ] || die "adb not found at $ADB (set ANDROID_HOME)"
command -v node >/dev/null || die "node is required for the WebView driver"
command -v python3 >/dev/null || die "python3 is required for the byte check"

if [ "$BUILD" = 1 ]; then
  say "build the debug APK"
  export CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-4}
  export RUST_TEST_THREADS=${RUST_TEST_THREADS:-4}
  npm --prefix apps/desktop ci --no-audit --no-fund
  npm --prefix apps/desktop run build
  (
    cd apps/desktop
    npx tauri android init --ci || npx tauri android init
  )
  # The launcher icons (legacy, round, and adaptive with a padded foreground)
  # come from the brand kit; see assets/brand/README.md.
  cp -R apps/desktop/src-tauri/icons/android/. apps/desktop/src-tauri/gen/android/app/src/main/res/
  scripts/android_capture.sh
  scripts/android_open_intent.sh
  scripts/android_secret_store.sh
  scripts/android_updates.sh
  (
    cd apps/desktop
    npx tauri android build --debug --target x86_64
  )
fi

APK=$(find apps/desktop/src-tauri/gen/android/app/build/outputs/apk -name '*-debug.apk' -type f | sort | tail -1)
[ -n "$APK" ] && [ -f "$APK" ] || die "no debug APK under apps/desktop/src-tauri/gen/android"

if [ -z "${ANDROID_SERIAL:-}" ]; then
  "$ADB" get-state >/dev/null 2>&1 || {
    [ -x "$EMULATOR" ] || die "no device and no emulator at $EMULATOR (install the emulator package)"
    if [ ! -e /dev/kvm ]; then
      die "no /dev/kvm: start an emulator only after KVM is enabled (see docs/verification.md)"
    fi
    say "start the $AVD emulator"
    "$EMULATOR" -avd "$AVD" -no-window -no-audio -no-boot-anim \
      -gpu off -no-snapshot -accel on -memory 1536 -cores 2 >"$TMP/emulator.log" 2>&1 &
    EMU_PID=$!
  }
  # Never wait on adb without a bound: a dead emulator would hold both
  # heavy slots forever with no output.
  timeout 60 "$ADB" wait-for-device || { tail -30 "$TMP/emulator.log" 2>/dev/null; die "the emulator did not connect to adb"; }
  for _ in $(seq 1 180); do
    [ "$(timeout 10 "$ADB" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] && break
    sleep 2
  done
  [ "$(timeout 10 "$ADB" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] \
    || { tail -30 "$TMP/emulator.log" 2>/dev/null; die "the emulator did not finish booting"; }
fi

say "install and launch"
if ! "$ADB" install -r "$APK" >/dev/null 2>&1; then
  "$ADB" uninstall "$PACKAGE" >/dev/null 2>&1 || true
  "$ADB" install "$APK" >/dev/null
fi
"$ADB" shell pm clear "$PACKAGE" >/dev/null
"$ADB" shell am start -W -n "$ACTIVITY" >/dev/null

say "wait for the WebView devtools socket"
wait_devtools() {
  PID=
  # `pidof` truncates the process comm to 15 characters on Android, so find
  # the app process by a substring of its package name in `ps -A`.
  for _ in $(seq 1 120); do
    PID=$(timeout 10 "$ADB" shell ps -A 2>/dev/null | grep "$PACKAGE" | awk 'NR == 1 {print $2}' | tr -d '\r')
    [ -n "$PID" ] && timeout 10 "$ADB" shell cat /proc/net/unix 2>/dev/null | grep -q "webview_devtools_remote_$PID" && break
    sleep 1
  done
  [ -n "$PID" ] || die "the app process did not start"
  "$ADB" forward --remove "tcp:$PORT" >/dev/null 2>&1 || true
  "$ADB" forward "tcp:$PORT" "localabstract:webview_devtools_remote_$PID" >/dev/null
}
wait_devtools

restart_app() {
  "$ADB" shell am force-stop "$PACKAGE" >/dev/null
  "$ADB" shell am start -W -n "$ACTIVITY" >/dev/null
  wait_devtools
}
write_note() {
  "$ADB" push "$1" /data/local/tmp/pkm-smoke-external.md >/dev/null
  "$ADB" shell "run-as $PACKAGE cp /data/local/tmp/pkm-smoke-external.md '$NOTE'"
  "$ADB" shell rm /data/local/tmp/pkm-smoke-external.md >/dev/null
}

say "create a vault through the welcome screen"
node scripts/android_smoke_cdp.mjs "$PORT" create-vault "$VAULT"

say "seed a BOM and CRLF note into the new vault"
printf '\xEF\xBB\xBF# Smoke\r\n\r\n%s\r\n\r\nSecond line\r\n' "$MARKER" > "$TMP/before.md"
"$ADB" push "$TMP/before.md" /data/local/tmp/pkm-smoke-before.md >/dev/null
"$ADB" shell chmod 644 /data/local/tmp/pkm-smoke-before.md
"$ADB" shell "run-as $PACKAGE mkdir -p 'vaults/$VAULT/Inbox'"
"$ADB" shell "run-as $PACKAGE cp /data/local/tmp/pkm-smoke-before.md '$NOTE'"
"$ADB" shell rm /data/local/tmp/pkm-smoke-before.md

say "open the note, select the marker, and save a replacement"
node scripts/android_smoke_cdp.mjs "$PORT" edit-note "$MARKER" "$REPLACEMENT"

say "check the bytes through adb"
"$ADB" exec-out run-as "$PACKAGE" cat "$NOTE" > "$TMP/after.md"
python3 - "$TMP/before.md" "$TMP/after.md" "$MARKER" "$REPLACEMENT" <<'PY'
import hashlib
import sys

before_path, after_path, marker, replacement = sys.argv[1:]
with open(before_path, "rb") as handle:
    before = handle.read()
with open(after_path, "rb") as handle:
    after = handle.read()
expected = before.replace(marker.encode(), replacement.encode(), 1)
assert after == expected, (
    f"bytes differ from the expected edit:\nbefore={before!r}\nafter={after!r}\nexpected={expected!r}"
)
assert after.startswith(b"\xef\xbb\xbf"), "the BOM was not preserved"
assert b"\n" not in after.replace(b"\r\n", b""), "a bare LF appeared"
assert marker.encode() not in after, "the marker is still in the note"
assert replacement.encode() in after, "the replacement is missing"
print(f"byte check passed: {len(after)} bytes, sha256 {hashlib.sha256(after).hexdigest()}")
PY

say "conflict: an edit over text changed elsewhere is held, not saved"
# The Source field saves shortly after typing stops, so the external change
# lands first and the stale edit then overlaps it (user decision, Dec 20, 2026).
printf '\xEF\xBB\xBF# Smoke\r\n\r\nExternal change\r\n\r\nSecond line\r\n' > "$TMP/external.md"
write_note "$TMP/external.md"
node scripts/android_smoke_cdp.mjs "$PORT" prepare-edit "Android smoke edit" "Conflict draft"
node scripts/android_smoke_cdp.mjs "$PORT" save-change conflict
"$ADB" exec-out run-as "$PACKAGE" cat "$NOTE" > "$TMP/conflict.md"
cmp "$TMP/external.md" "$TMP/conflict.md" || die "a conflicted save changed the external bytes"
printf 'conflict passed: external bytes kept, draft refused\n'

say "keep theirs: the note shows the external change"
node scripts/android_smoke_cdp.mjs "$PORT" reload-note "External change"
"$ADB" exec-out run-as "$PACKAGE" cat "$NOTE" > "$TMP/reloaded.md"
cmp "$TMP/external.md" "$TMP/reloaded.md" || die "reload changed the external bytes"
printf 'reload passed: external bytes still match\n'

say "restart: typed text survives an app restart"
node scripts/android_smoke_cdp.mjs "$PORT" prepare-edit "External change" "Restart draft"
restart_app
node scripts/android_smoke_cdp.mjs "$PORT" check-draft "External change" "Restart draft"
printf 'restart passed: the typed text survived the restart\n'

say "smoke passed"
