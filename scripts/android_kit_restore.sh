#!/usr/bin/env bash
# Android recovery-kit restore check in an emulator on Bazzite.
#
#   scripts/run_heavy.sh --exclusive --wait -- bash scripts/android_kit_restore.sh APK
#
# Device A (the APK under test) creates a vault, claims a synthetic
# loopback pkm-sync-server with a passphrase-protected recovery kit and
# syncs a synthetic note. A fresh install (pm clear) then restores from
# the kit against the same server: a wrong passphrase must be refused in
# words and write nothing (vault tree hash compared), the right one must
# restore and the note must arrive byte for byte. Kit words, setup codes
# and passphrases never reach this script's output, files or argv: the
# CDP driver holds them in memory and prints booleans only; this script
# scans its own artifacts for the synthetic passphrase before finishing
# and reports only whether anything was found.
#
# Environment:
#   ANDROID_HOME  SDK path (default: $HOME/pkm-android-build/sdk)
#   ANDROID_AVD   AVD name (default: pkm_test, the shared test AVD; the
#                 app is uninstalled and the emulator stopped afterwards)
#   KIT_WORK      run directory (default: $FROSTFLAKE_DATA_ROOT/android-kit-restore-run
#                 or $HOME/iris-android-kit-restore/run)
#   PKM_SKIP_SERVER_BUILD=1  reuse an existing target/debug/pkm-sync-server
set -uo pipefail

cd "$(dirname "$0")/.." || exit 1
ROOT=$(pwd)
APK=${1:?usage: android_kit_restore.sh APK}
[ -f "$APK" ] || { echo "kit-restore: no such APK: $APK" >&2; exit 1; }

ANDROID_HOME=${ANDROID_HOME:-$HOME/pkm-android-build/sdk}
export ANDROID_HOME ANDROID_SDK_ROOT=$ANDROID_HOME
# run_heavy.sh points ANDROID_AVD_HOME at the Data-disk scratch AVD home,
# which has no pkm_test; the shared test AVD lives in ~/.android/avd.
# Unsetting it restores the emulator's default search path.
if [ ! -e "${ANDROID_AVD_HOME:-$HOME/.android/avd}/${ANDROID_AVD:-pkm_test}.ini" ] \
  && [ -e "$HOME/.android/avd/${ANDROID_AVD:-pkm_test}.ini" ]; then
  unset ANDROID_AVD_HOME
fi
ADB=${ADB:-$ANDROID_HOME/platform-tools/adb}
EMULATOR=${EMULATOR:-$ANDROID_HOME/emulator/emulator}
AVD=${ANDROID_AVD:-pkm_test}
PACKAGE=dev.frostflake.Frostflake
DATA=/data/data/$PACKAGE
DEVPORT=9222
WORK=${KIT_WORK:-${FROSTFLAKE_DATA_ROOT:-$HOME/iris-android-kit-restore}/android-kit-restore-run}
SERVER_STATE=$WORK/server-state
RESULTS=$WORK/results.jsonl
NOTE_REL=Inbox/KitNote.md

mkdir -p "$WORK" "$SERVER_STATE"
chmod 700 "$SERVER_STATE" || true
: > "$RESULTS"

EMU_PID=
SERVER_PID=
DRIVER_PID=
TAIL_PID=
SERVER_PORT=
cleanup() {
  code=$?
  # Keep the sanitized verdict lines (booleans only) outside the run dir;
  # everything else in $WORK — server state included — is deleted.
  if [ -f "$RESULTS" ]; then
    keep_dir=$(dirname "$WORK")
    mkdir -p "$keep_dir" 2>/dev/null || true
    cp "$RESULTS" "$keep_dir/last-results.jsonl" 2>/dev/null || true
  fi
  if [ -n "${TAIL_PID:-}" ]; then kill "$TAIL_PID" >/dev/null 2>&1 || true; fi
  if [ -n "${DRIVER_PID:-}" ]; then kill "$DRIVER_PID" >/dev/null 2>&1 || true; fi
  if [ -n "${SERVER_PID:-}" ]; then kill "$SERVER_PID" >/dev/null 2>&1 || true; fi
  "$ADB" forward --remove "tcp:$DEVPORT" >/dev/null 2>&1 || true
  "$ADB" reverse --remove-all >/dev/null 2>&1 || true
  "$ADB" shell am force-stop "$PACKAGE" >/dev/null 2>&1 || true
  "$ADB" uninstall "$PACKAGE" >/dev/null 2>&1 || true
  "$ADB" emu kill >/dev/null 2>&1 || true
  if [ -n "${EMU_PID:-}" ]; then
    for _ in $(seq 1 30); do kill -0 "$EMU_PID" 2>/dev/null || break; sleep 1; done
    kill "$EMU_PID" >/dev/null 2>&1 || true
    wait "$EMU_PID" 2>/dev/null || true
  fi
  # The adb server started by this job inherits both heavy-job flock slots;
  # leaving it alive blocks the next exclusive run. Stop it with a bound.
  timeout 20 "$ADB" kill-server >/dev/null 2>&1 || true
  rm -rf "$WORK"
  exit "$code"
}
trap cleanup EXIT

say() { printf '== %s\n' "$*"; }
die() { printf 'kit-restore: %s\n' "$*" >&2; exit 1; }
verdict() { printf '{"step":"%s","ok":%s}\n' "$1" "$2" >> "$RESULTS"; printf '%s %s\n' "$1" "$2"; }
has_step() { grep -q "\"step\":\"$1\"" "$RESULTS" 2>/dev/null; }
step_ok() { grep -q "\"step\":\"$1\",\"ok\":true" "$RESULTS" 2>/dev/null; }

[ -x "$ADB" ] || die "adb not found at $ADB"
[ -x "$EMULATOR" ] || die "no emulator at $EMULATOR"
command -v node >/dev/null || die "node is required"
command -v python3 >/dev/null || die "python3 is required"
[ -e /dev/kvm ] || die "no /dev/kvm"

# --- synthetic sync server (built here, on this checkout's target) ---
SERVER_BIN=$ROOT/target/debug/pkm-sync-server
if [ "${PKM_SKIP_SERVER_BUILD:-0}" != 1 ] || [ ! -x "$SERVER_BIN" ]; then
  say "build pkm-sync-server (debug)"
  cargo build -p pkm-sync-server >/dev/null 2>"$WORK/server-build.log" \
    || { tail -20 "$WORK/server-build.log"; die "server build failed"; }
fi
[ -x "$SERVER_BIN" ] || die "no server binary at $SERVER_BIN"

say "start synthetic server on loopback"
"$SERVER_BIN" "$SERVER_STATE" serve 127.0.0.1:0 --allowed-host 127.0.0.1 \
  >"$WORK/server.log" 2>&1 &
SERVER_PID=$!
for _ in $(seq 1 60); do
  SERVER_PORT=$(sed -n 's/.*listening on 127\.0\.0\.1:\([0-9]*\).*/\1/p' "$WORK/server.log" | head -1)
  [ -n "$SERVER_PORT" ] && break
  sleep 1
done
[ -n "$SERVER_PORT" ] || { cat "$WORK/server.log"; die "server did not start"; }
kill -0 "$SERVER_PID" 2>/dev/null || die "server exited at start"
for _ in $(seq 1 60); do [ -f "$SERVER_STATE/setup-code" ] && break; sleep 1; done
[ -f "$SERVER_STATE/setup-code" ] || die "server wrote no setup code"
say "server port $SERVER_PORT"

# --- emulator ---
say "boot emulator $AVD"
"$EMULATOR" -avd "$AVD" -no-window -no-audio -no-boot-anim -gpu off \
  -no-snapshot -accel on -memory 2048 -cores 2 >"$WORK/emulator.log" 2>&1 &
EMU_PID=$!
timeout 180 "$ADB" wait-for-device || die "adb never saw the emulator"
for _ in $(seq 1 180); do
  [ "$("$ADB" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] && break
  sleep 2
done
[ "$("$ADB" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] \
  || { tail -20 "$WORK/emulator.log"; die "emulator did not boot"; }
"$ADB" root >/dev/null 2>&1 || true
# adb root restarts the daemon; the device can report offline for a few
# seconds. Wait for a usable connection before setting up the loopback.
state=
for _ in $(seq 1 60); do
  state=$("$ADB" get-state 2>/dev/null | tr -d '\r')
  [ "$state" = device ] && break
  sleep 2
done
[ "$state" = device ] || die "adb device offline after root"
reversed=0
for _ in $(seq 1 10); do
  if "$ADB" reverse "tcp:$SERVER_PORT" "tcp:$SERVER_PORT" >/dev/null 2>&1; then
    reversed=1; break
  fi
  sleep 2
done
[ $reversed -eq 1 ] || die "adb reverse failed"
say "install APK"
"$ADB" uninstall "$PACKAGE" >/dev/null 2>&1 || true
"$ADB" install "$APK" >/dev/null || die "APK install failed"
sha256sum "$APK" | awk '{print "apk sha256 " $1}'

start_app() {
  "$ADB" shell am start -W -n "$PACKAGE/.MainActivity" >/dev/null || die "app start failed"
  local pid=""
  for _ in $(seq 1 120); do
    pid=$("$ADB" shell pidof "$PACKAGE" 2>/dev/null | tr -d '\r')
    if [ -n "$pid" ] && "$ADB" shell cat /proc/net/unix 2>/dev/null | grep -q "webview_devtools_remote_$pid"; then
      break
    fi
    pid=""
    sleep 1
  done
  [ -n "$pid" ] || die "app process or devtools socket did not appear"
  "$ADB" forward --remove "tcp:$DEVPORT" >/dev/null 2>&1 || true
  "$ADB" forward "tcp:$DEVPORT" "localabstract:webview_devtools_remote_$pid" >/dev/null \
    || die "devtools forward failed"
}

tree_hash() {
  # Names + sha256 of every file under a vault dir on the device.
  "$ADB" shell "cd '$DATA/vaults/$1' 2>/dev/null && find . -type f -exec sha256sum {} + | sort -k 2" 2>/dev/null \
    | tr -d '\r' | sha256sum | awk '{print $1}'
}

say "launch app and start the CDP driver"
"$ADB" shell pm clear "$PACKAGE" >/dev/null 2>&1 || true
start_app
node scripts/android_kit_restore_cdp.mjs --port "$DEVPORT" \
  --server "http://127.0.0.1:$SERVER_PORT" \
  --setup-code-file "$SERVER_STATE/setup-code" \
  --workdir "$WORK" >"$RESULTS.driver" 2>"$WORK/driver.err" &
DRIVER_PID=$!
# Driver stdout must land in RESULTS for the marker loop below.
tail -f "$RESULTS.driver" >> "$RESULTS" 2>/dev/null &
TAIL_PID=$!

wait_step() { # step timeout_seconds
  local end=$((SECONDS + $2))
  while [ $SECONDS -lt $end ]; do
    has_step "$1" && return 0
    kill -0 "$DRIVER_PID" 2>/dev/null || { sleep 1; has_step "$1" && return 0; return 1; }
    sleep 2
  done
  has_step "$1"
}

overall=0
note_bytes() { "$ADB" exec-out cat "$DATA/vaults/$1/$NOTE_REL" 2>/dev/null; }

if wait_step a_claimed 900 && step_ok a_vault && step_ok a_kit_shown && step_ok a_claimed; then
  verdict a_setup 1
else
  verdict a_setup 0; overall=1
fi

if [ $overall -eq 0 ]; then
  # Synthetic note into A's vault (BOM + CRLF), then wait for the server
  # to hold a head for it.
  # Starter content already creates heads, so compare against a baseline
  # taken immediately before the synthetic note is written.
  BASE_HEADS=$(python3 - "$SERVER_STATE/sync.sqlite3" <<'PY'
import sqlite3, sys
try:
    db = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
    print(db.execute("select count(*) from heads").fetchone()[0])
except Exception:
    print(0)
PY
)
  printf '\xEF\xBB\xBF# Kit restore note\r\n\r\nSynthetic bytes for the restore check.\r\nSecond line stays.\r\n' > "$WORK/note.md"
  EXPECTED_SHA=$(sha256sum "$WORK/note.md" | awk '{print $1}')
  "$ADB" shell mkdir -p "$DATA/vaults/KitA/Inbox" >/dev/null
  "$ADB" push "$WORK/note.md" "/data/local/tmp/kit-note.md" >/dev/null
  "$ADB" shell "cp /data/local/tmp/kit-note.md '$DATA/vaults/KitA/$NOTE_REL'; rm /data/local/tmp/kit-note.md" >/dev/null
  say "wait for the note head on the server"
  synced=0
  for _ in $(seq 1 90); do
    note_heads=$(python3 - "$SERVER_STATE/sync.sqlite3" <<'PY'
import sqlite3, sys
try:
    db = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
    print(db.execute("select count(*) from heads").fetchone()[0])
except Exception:
    print(0)
PY
)
    [ "${note_heads:-0}" -gt "${BASE_HEADS:-0}" ] && { synced=1; break; }
    sleep 2
  done
  if [ $synced -ne 1 ]; then
    # Counts only; no vault content or credentials.
    python3 - "$SERVER_STATE/sync.sqlite3" "$BASE_HEADS" <<'PY'
import sqlite3, sys
try:
    db = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
    print("server heads baseline/current:", sys.argv[2], db.execute("select count(*) from heads").fetchone()[0])
except Exception as error:
    print("server head query failed:", type(error).__name__)
PY
    verdict a_note_pushed 0; overall=1
  else
    verdict a_note_pushed 1
  fi
  : > "$WORK/note-on-server"
fi

if [ $overall -eq 0 ]; then
  # Fresh install: clear app data (the driver's in-memory kit survives),
  # relaunch, re-forward devtools. adb reverse survives pm clear.
  say "fresh install for device B"
  "$ADB" shell am force-stop "$PACKAGE" >/dev/null
  sleep 2
  "$ADB" shell pm clear "$PACKAGE" >/dev/null
  start_app
  : > "$WORK/b-fresh"
fi

if [ $overall -eq 0 ]; then
  if wait_step b_created 300 && step_ok b_vault; then verdict b_setup 1; else verdict b_setup 0; overall=1; fi
fi

if [ $overall -eq 0 ]; then
  # Snapshot B's vault tree, then release the driver (b-before flag) to
  # make the wrong-passphrase attempt.
  BEFORE=$(tree_hash KitB)
  say "B vault tree before wrong attempt: ${BEFORE:0:12}"
  : > "$WORK/b-before"
fi

if [ $overall -eq 0 ] && wait_step b_wrong_refused 600; then
  if step_ok b_wrong_refused; then verdict wrong_passphrase_refused 1; else verdict wrong_passphrase_refused 0; overall=1; fi
  # Snapshot the vault tree after the refusal (driver waits on the flag).
  AFTER=$(tree_hash KitB)
  if [ -n "${BEFORE:-}" ] && [ "$BEFORE" = "$AFTER" ]; then
    verdict wrong_passphrase_writes_nothing 1
  else
    verdict wrong_passphrase_writes_nothing 0; overall=1
  fi
  : > "$WORK/b-snapshot"
else
  [ $overall -eq 0 ] && { verdict wrong_passphrase_refused 0; overall=1; }
  : > "$WORK/b-snapshot"
fi

# The driver waits for shell flag files that only exist on the happy path;
# do not wait for b_done after an earlier failure (bounded failure runs).
if [ $overall -eq 0 ]; then
  if wait_step b_done 900; then
    step_ok b_right_restored && verdict right_passphrase_restores 1 || { verdict right_passphrase_restores 0; overall=1; }
    step_ok b_secrets_absent_ui && verdict secrets_absent_ui 1 || { verdict secrets_absent_ui 0; overall=1; }
  else
    verdict right_passphrase_restores 0; overall=1
  fi
fi

# Driver should exit by itself; give it a moment, then stop it.
sleep 2
kill "$DRIVER_PID" >/dev/null 2>&1 || true
kill "$TAIL_PID" >/dev/null 2>&1 || true
wait "$DRIVER_PID" 2>/dev/null || true

# Secret-store step failures are logged by the app to stderr (step names
# only, never values); surface them for diagnosis.
timeout 20 "$ADB" logcat -d 2>/dev/null | grep 'secret store:' | tail -5 || true

# After a successful restore the note still has to sync down; wait for it
# to appear under KitB before the byte check (bounded, synthetic data).
if [ $overall -eq 0 ]; then
  for _ in $(seq 1 150); do
    [ -n "$(note_bytes KitB 2>/dev/null)" ] && break
    sleep 2
  done
fi

if [ $overall -eq 0 ]; then
  ACTUAL_SHA=$(note_bytes KitB | sha256sum | awk '{print $1}')
  if [ "$ACTUAL_SHA" = "$EXPECTED_SHA" ]; then
    verdict note_byte_for_byte 1
  else
    verdict note_byte_for_byte 0; overall=1
    # Failure diagnostics: paths and hashes only (synthetic data).
    "$ADB" shell "ls -la '$DATA/vaults/KitB/Inbox' 2>/dev/null; find '$DATA/vaults' -name 'KitNote.md' -exec ls -l {} + -exec sha256sum {} + 2>/dev/null" 2>/dev/null | tr -d '\r' | head -20 || true
    python3 - "$SERVER_STATE/sync.sqlite3" "$BASE_HEADS" <<'PY'
import sqlite3, sys
try:
    db = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
    print("server heads baseline/current:", sys.argv[2], db.execute("select count(*) from heads").fetchone()[0])
except Exception as error:
    print("server head query failed:", type(error).__name__)
PY
    printf 'expected sha256 %s local note sha256 %s\n' "$EXPECTED_SHA" "$(sha256sum < "$WORK/note.md" | awk '{print $1}')"
  fi
fi

# Secret scan over driver stderr + results the shell touched: report a
# boolean only. (The driver holds the words; if they ever reached stderr
# this catches it without printing them.)
passphrase="a synthetic android kit passphrase for the restore check"
wrong="a synthetic wrong passphrase for the restore check"
found=0
for f in "$WORK/driver.err" "$RESULTS"; do
  [ -f "$f" ] || continue
  if python3 - "$f" "$passphrase" "$wrong" <<'PY'
import sys
data = open(sys.argv[1], "rb").read()
sys.exit(0 if (sys.argv[2].encode() in data or sys.argv[3].encode() in data) else 1)
PY
  then found=1; fi
done
if [ $found -eq 0 ]; then verdict secrets_absent_logs 1; else verdict secrets_absent_logs 0; overall=1; fi

say "results:"
cat "$RESULTS"
exit $overall
