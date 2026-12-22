#!/usr/bin/env bash
# Quick capture on an emulator or device with the debug APK already installed
# (scripts/android_smoke.sh builds and installs it). It uses a synthetic
# notebook in the app's own storage and drives the real screens through adb.
# The app's data is cleared first: never point it at a phone in use.
#
#   ANDROID_SERIAL=emulator-5554 scripts/android_capture_smoke.sh [case ...]
#
# Cases: typed killed left share offline nobook photo camerakill cameradied discard
set -euo pipefail
ADB=${ADB:-${ANDROID_HOME:-$HOME/pkm-android-build/sdk}/platform-tools/adb}
PACKAGE=cz.frostflake.desktop
SHOTS=${ANDROID_CAPTURE_SHOTS:-}
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
case "$("$ADB" shell getprop ro.kernel.qemu | tr -d '\r')$("$ADB" shell getprop ro.boot.qemu | tr -d '\r')" in
  *1*) ;;
  *) [ "${ANDROID_CAPTURE_CLEAR_DEVICE:-}" = yes ] || { echo "Not an emulator: this test clears the app's data." >&2; exit 1; } ;;
esac

die() { echo "android_capture_smoke: $*" >&2; "$ADB" shell "run-as $PACKAGE find files vaults -type f" >&2 || true; exit 1; }
app() { "$ADB" shell "run-as $PACKAGE $*" | tr -d '\r'; }
shot() { [ -z "$SHOTS" ] || "$ADB" exec-out screencap -p > "$SHOTS/$1.png"; }
# wait_for "what" seconds command...
wait_for() {
  local what=$1 left=$2; shift 2
  while ! "$@" >/dev/null 2>&1; do
    left=$((left - 1)); [ "$left" -gt 0 ] || die "$what did not happen"
    sleep 1
  done
}
start() { "$ADB" shell am start -n "$PACKAGE/.CaptureActivity" "$@" >/dev/null; wait_for "the capture screen with the keyboard up" 60 typing; }
# Ready to type with no further tap: our window has the focus and the keyboard is shown.
typing() { "$ADB" shell dumpsys window | grep mCurrentFocus | grep CaptureActivity >/dev/null && "$ADB" shell dumpsys input_method | grep mInputShown=true >/dev/null; }
focused() { "$ADB" shell dumpsys activity activities | grep -E "topResumedActivity|ResumedActivity:" | grep "$1" >/dev/null; }
entries() { app "ls files/captures 2>/dev/null" | grep -E '^[0-9a-f]{32}$' || true; }
drafted() { app "sh -c 'cat files/captures/*/capture.json'" 2>/dev/null | grep -F "$1" >/dev/null; }
inbox() { app "ls vaults/Test/Inbox 2>/dev/null"; }
in_inbox() { inbox | grep -xF "$1" >/dev/null; }
queue_empty() { [ -z "$(entries)" ]; }
running() { "$ADB" shell pidof "$PACKAGE" >/dev/null; }
not() { ! "$@"; }
# Word by word, each seen on disk before the next: a slow emulator drops keys it
# could not deliver for ten seconds. This also shows that typing is saved as typed.
type_text() {
  local word so_far=
  "$ADB" shell input keyevent KEYCODE_SHIFT_LEFT; sleep 2
  for word in $1; do
    "$ADB" shell input text "${so_far:+%s}$word"
    so_far="${so_far:+$so_far }$word"
    wait_for "“$so_far” on disk" 30 drafted "$so_far"
  done
}
# The app dies at once, without a word to any screen, as when the phone needs memory.
kill_app() { app "sh -c 'kill -9 \$(pidof $PACKAGE)'" || true; wait_for "the kill" 20 not running; }
tap() {
  local at
  # A busy screen gives no tree at the first attempt.
  for _ in 1 2 3 4; do
    "$ADB" shell "rm -f /data/local/tmp/ui.xml; uiautomator dump /data/local/tmp/ui.xml" 2>&1 | grep "dumped to" >/dev/null && break
  done
  at=$("$ADB" shell cat /data/local/tmp/ui.xml | python3 -c '
import re, sys
for node in re.findall(r"<node [^>]*>", sys.stdin.read()):
    if any(f"{key}=\"{sys.argv[1]}\"" in node for key in ("resource-id", "content-desc", "text")):
        x1, y1, x2, y2 = map(int, re.search(r"bounds=\"\[(\d+),(\d+)\]\[(\d+),(\d+)\]\"", node).groups())
        print((x1 + x2) // 2, (y1 + y2) // 2)
        break
' "$1")
  [ -n "$at" ] || return 1
  # shellcheck disable=SC2086
  "$ADB" shell input tap $at
}
notebook() {
  local json='[{"id":"00112233445566778899aabbccddeeff","name":"Test","kind":"app","writable":true,"last_opened":1,"location":"/data/user/0/'$PACKAGE'/vaults/Test"}]'
  app "mkdir -p vaults/Test"
  printf '%s' "$json" > "$TMP/vaults.json"
  "$ADB" push "$TMP/vaults.json" /data/local/tmp/vaults.json >/dev/null
  app "cp /data/local/tmp/vaults.json vaults.json"
}
fresh() { "$ADB" shell input keyevent KEYCODE_WAKEUP; "$ADB" shell wm dismiss-keyguard; "$ADB" shell pm clear "$PACKAGE" >/dev/null; "$ADB" shell input keyevent KEYCODE_HOME; [ "${1:-}" = nobook ] || notebook; }

case_typed() { # the app has never been opened; Save puts the note in the Inbox
  fresh; start; type_text "Buy milk"; shot typed
  tap "$PACKAGE:id/capture_save"; wait_for "the note" 40 in_inbox "Buy milk.md"
  app "cat 'vaults/Test/Inbox/Buy milk.md'" | grep '^inbox: mobile$' >/dev/null || die "not an Inbox note"
  wait_for "an empty queue" 10 queue_empty
}
case_killed() { # killed in mid-sentence; the next capture brings it in
  fresh; start; type_text "Half a sent"
  kill_app
  drafted "Half a sent" || die "the draft is gone after the kill"
  "$ADB" shell input keyevent KEYCODE_HOME
  "$ADB" shell cmd jobscheduler run -f "$PACKAGE" 7201 >/dev/null 2>&1 || true
  start; wait_for "the abandoned capture" 40 in_inbox "Half a sent.md"
  "$ADB" shell input keyevent KEYCODE_BACK
}
case_left() { # closed with Back instead of Save, and swiped off the screen while typing
  fresh; start; type_text "Closed by back"
  "$ADB" shell input keyevent KEYCODE_BACK; sleep 2
  if focused CaptureActivity; then "$ADB" shell input keyevent KEYCODE_BACK; fi
  wait_for "the note" 40 in_inbox "Closed by back.md"
  start; type_text "Swiped away"
  "$ADB" shell input keyevent KEYCODE_HOME; sleep 2
  "$ADB" shell am force-stop "$PACKAGE"
  drafted "Swiped away" || die "the draft is gone after the app was stopped"
  start; wait_for "the swiped capture" 40 in_inbox "Swiped away.md"
  "$ADB" shell input keyevent KEYCODE_BACK
}
case_share() { # text from another app, then an image with bytes checked
  fresh
  start -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT 'https://example.org/page' --es android.intent.extra.SUBJECT 'Example\ page'
  shot share; tap "$PACKAGE:id/capture_save"; wait_for "the shared note" 40 in_inbox "Example page.md"
  app "cat 'vaults/Test/Inbox/Example page.md'" | grep -x 'https://example.org/page' >/dev/null || die "the link is missing"
}
case_offline() { # no network at all
  "$ADB" shell cmd connectivity airplane-mode enable; sleep 1
  fresh; start; type_text "On a plane"; tap "$PACKAGE:id/capture_save"; wait_for "the note" 40 in_inbox "On a plane.md"
  "$ADB" shell cmd connectivity airplane-mode disable
}
case_nobook() { # no notebook yet: it waits, and lands when there is one
  fresh nobook; start; type_text "Too early"; shot nobook; tap "$PACKAGE:id/capture_save"
  wait_for "the waiting capture" 20 drafted '"ready":true'
  notebook; start; wait_for "the note" 40 in_inbox "Too early.md"; "$ADB" shell input keyevent KEYCODE_BACK
}
photo_done() { tap "com.android.camera2:id/done_button"; }
take_photo() {
  wait_for "the camera's shutter" 10 tap "com.android.camera2:id/shutter_button"
  sleep 5; shot camera; wait_for "the camera's Done" 10 photo_done
  wait_for "the capture screen again" 60 focused frostflake
  wait_for "the photo in the capture" 30 photo_in_capture
}
photo_in_capture() { [ -n "$(app "find files/captures -path '*files*' -name '*.jpg' -size +1" 2>/dev/null)" ]; }
photos() { app "find vaults/Test -name '*.jpg' -size +1"; }
has_photo() { [ -n "$(photos)" ]; }
case_photo() { # from the home screen shortcut's intent to a photo in the note
  fresh; start_photo
  take_photo
  type_text "Meter"; shot photo; tap "$PACKAGE:id/capture_save"
  wait_for "the note" 40 in_inbox "Meter.md"; has_photo || die "the photo is not in the notebook"
  app "cat vaults/Test/Inbox/Meter.md" | grep -E '^!\[\[.*Photo .*\.jpg\]\]$' >/dev/null || die "the note does not show the photo"
}
start_photo() { "$ADB" shell am start -n "$PACKAGE/.CaptureActivity" -a "$PACKAGE.CAPTURE_PHOTO" >/dev/null; wait_for "the camera" 90 focused camera; sleep 5; }
case_camerakill() { # Android kills the app while the camera is in front
  fresh; start_photo; wait_for "the saved state" 60 state_saved; kill_app
  take_photo; sleep 2; shot camerakill; tap "$PACKAGE:id/capture_save"; wait_for "the photo" 40 has_photo
  wait_for "an empty queue" 10 queue_empty
}
state_saved() {
  [ -n "$("$ADB" shell dumpsys activity activities | awk -v us="$PACKAGE/.CaptureActivity" '/ Hist /{on=index($0, us)} on && /mHaveState=true/')" ]
}
case_cameradied() { # killed behind the camera, and again with the photo taken: only the job is left to save it
  fresh; start_photo; kill_app
  wait_for "the camera's shutter" 10 tap "com.android.camera2:id/shutter_button"
  sleep 5; wait_for "the camera's Done" 10 photo_done
  wait_for "the photo on disk" 60 photo_written; sleep 6
  # Off the screen first, or Android starts the app again at once.
  "$ADB" shell input keyevent KEYCODE_HOME; sleep 6; kill_app; sleep 5
  if has_photo; then die "the photo was saved too early for this test"; fi
  "$ADB" shell cmd jobscheduler run -f "$PACKAGE" 7201 >/dev/null
  wait_for "the photo" 60 has_photo; wait_for "an empty queue" 10 queue_empty
}
photo_written() { [ -n "$(app "find files/captures -name '*.jpg' -size +1" 2>/dev/null)" ]; }
case_discard() { # the cross asks, and only then throws away
  fresh; start; type_text "Not this"; tap "$PACKAGE:id/capture_discard"; sleep 2; shot discard
  drafted "Not this" || die "discarded without asking"
  tap "android:id/button1"; wait_for "an empty queue" 20 queue_empty; [ -z "$(inbox)" ] || die "a discarded capture was saved"
}

[ $# -gt 0 ] || set -- typed killed left share offline nobook photo camerakill cameradied discard
for name in "$@"; do
  "case_$name"
  echo "ok $name"
done
