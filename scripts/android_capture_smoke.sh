#!/usr/bin/env bash
# Quick capture on an emulator or device with the debug APK already installed
# (scripts/android_smoke.sh builds and installs it). It uses a synthetic
# notebook in the app's own storage and drives the real screens through adb.
# The app's data is cleared first: never point it at a phone in use.
#
#   ANDROID_SERIAL=emulator-5554 scripts/android_capture_smoke.sh [case ...]
#
# Cases: typed killed left share offline nobook photo camerakill cameradied discard
#        full fullkeep recreated refused away files cutshort fulldisk twoshares
set -euo pipefail
ADB=${ADB:-${ANDROID_HOME:-$HOME/pkm-android-build/sdk}/platform-tools/adb}
PACKAGE=dev.frostflake.Frostflake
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
# A capture's file is named by its time: the note is found by its title.
note_of() { app "sh -c 'grep -lx \"title: $1\" vaults/Test/Inbox/*.md'" 2>/dev/null; }
in_inbox() { note_of "$1" | grep -E '/[0-9]{12}( [0-9]+)?\.md$' >/dev/null; }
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
# What is on screen, as XML; not through a file, because one test fills the disk.
screen_tree() {
  local tree
  # A busy screen gives no tree at the first attempt.
  for _ in 1 2 3 4; do
    tree=$("$ADB" exec-out uiautomator dump /dev/tty 2>/dev/null || true)
    case "$tree" in *"</hierarchy>"*) printf '%s' "$tree"; return ;; esac
  done
}
tap() {
  local at
  at=$(screen_tree | python3 -c '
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
  tap "$PACKAGE:id/capture_save"; wait_for "the note" 40 in_inbox "Buy milk"
  app "cat '$(note_of "Buy milk")'" | grep '^inbox: mobile$' >/dev/null || die "not an Inbox note"
  wait_for "an empty queue" 10 queue_empty
}
case_killed() { # killed in mid-sentence; the next capture brings it in
  fresh; start; type_text "Half a sent"
  kill_app
  drafted "Half a sent" || die "the draft is gone after the kill"
  "$ADB" shell input keyevent KEYCODE_HOME
  "$ADB" shell cmd jobscheduler run -f "$PACKAGE" 7201 >/dev/null 2>&1 || true
  start; wait_for "the abandoned capture" 40 in_inbox "Half a sent"
  "$ADB" shell input keyevent KEYCODE_BACK
}
case_left() { # closed with Back instead of Save, and swiped off the screen while typing
  fresh; start; type_text "Closed by back"
  "$ADB" shell input keyevent KEYCODE_BACK; sleep 2
  if focused CaptureActivity; then "$ADB" shell input keyevent KEYCODE_BACK; fi
  wait_for "the note" 40 in_inbox "Closed by back"
  start; type_text "Swiped away"
  "$ADB" shell input keyevent KEYCODE_HOME; sleep 2
  "$ADB" shell am force-stop "$PACKAGE"
  drafted "Swiped away" || die "the draft is gone after the app was stopped"
  start; wait_for "the swiped capture" 40 in_inbox "Swiped away"
  "$ADB" shell input keyevent KEYCODE_BACK
}
case_share() { # text from another app, then an image with bytes checked
  fresh
  start -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT 'https://example.org/page' --es android.intent.extra.SUBJECT 'Example\ page'
  shot share; tap "$PACKAGE:id/capture_save"; wait_for "the shared note" 40 in_inbox "Example page"
  app "cat '$(note_of "Example page")'" | grep -x 'https://example.org/page' >/dev/null || die "the link is missing"
}
case_offline() { # no network at all
  "$ADB" shell cmd connectivity airplane-mode enable; sleep 1
  fresh; start; type_text "On a plane"; tap "$PACKAGE:id/capture_save"; wait_for "the note" 40 in_inbox "On a plane"
  "$ADB" shell cmd connectivity airplane-mode disable
}
case_nobook() { # no notebook yet: it waits, and lands when there is one
  fresh nobook; start; type_text "Too early"; shot nobook; tap "$PACKAGE:id/capture_save"
  wait_for "the waiting capture" 20 drafted '"ready":true'
  notebook; start; wait_for "the note" 40 in_inbox "Too early"; "$ADB" shell input keyevent KEYCODE_BACK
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
  wait_for "the note" 40 in_inbox "Meter"; has_photo || die "the photo is not in the notebook"
  app "cat '$(note_of "Meter")'" | grep -E '^!\[\[.*Photo .*\.jpg\]\]$' >/dev/null || die "the note does not show the photo"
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

# The entry's folder refuses every write, as a phone without room does.
locked() { app "sh -c 'chmod $1 files/captures/*'"; }
on_screen() { screen_tree | grep -F "$1" >/dev/null; }
case_full() { # the last write fails: the words stay on screen, nothing says saved, and they can still be saved
  fresh; start; type_text "Keep me"
  locked 500; "$ADB" shell input text "%stoo"; sleep 3
  "$ADB" logcat -c; tap "$PACKAGE:id/capture_save"; sleep 8; shot full
  wait_for "the words on screen after a failed save" 5 on_screen "Keep me too"
  wait_for "“Not saved”" 5 on_screen "Not saved"
  [ -z "$(inbox)" ] || die "half of the capture was saved: $(inbox)"
  locked 700; wait_for "the Save button" 10 tap "$PACKAGE:id/capture_save"
  wait_for "the whole note" 40 in_inbox "Keep me too"
  [ "$(inbox | grep -c .)" = 1 ] || die "more than one note: $(inbox)"
}
case_fullkeep() { # a failed write while typing shows at once, and again after a look at another app
  fresh; start; type_text "First"
  locked 500; "$ADB" shell input text "%sthen"
  wait_for "“Not saved”" 10 on_screen "Not saved"
  "$ADB" shell input keyevent KEYCODE_HOME; sleep 5
  "$ADB" shell am start -n "$PACKAGE/.CaptureActivity" >/dev/null
  wait_for "the words again" 20 on_screen "First then"; on_screen "Not saved" || die "the screen no longer says so"
  locked 700; tap "$PACKAGE:id/capture_save"; wait_for "the whole note" 40 in_inbox "First then"
}
case_recreated() { # shared, left, killed and saved by the job; then Android brings the screen back
  fresh; start -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT "Only\ once"
  wait_for "the shared words" 30 drafted "Only once"
  "$ADB" shell input keyevent KEYCODE_HOME; sleep 6
  wait_for "the saved state" 30 state_saved; kill_app
  "$ADB" shell cmd jobscheduler run -f "$PACKAGE" 7201 >/dev/null
  wait_for "the note" 60 in_inbox "Only once"; wait_for "an empty queue" 10 queue_empty
  kill_app
  # The same screen, with its saved state and its first intent, for a new capture.
  start; if on_screen "Only once"; then die "the saved capture is back on screen"; fi
  type_text "Another"; tap "$PACKAGE:id/capture_save"; wait_for "the new note" 40 in_inbox "Another"
  [ "$(inbox | grep -c .)" = 2 ] || die "the share was saved twice: $(inbox)"
}
# One finished capture with a text, a good file and one over the 2 GiB cap.
waiting_entry() {
  local id=00000000000000000000000000000001
  app "mkdir -p files/captures/$id/files"
  printf '{"text":"%s","created":"2026-12-22T14:05:01+01:00","ready":true,"vault":"%s"}' "$1" "${2:-}" > "$TMP/capture.json"
  "$ADB" push "$TMP/capture.json" /data/local/tmp/capture.json >/dev/null
  app "cp /data/local/tmp/capture.json files/captures/$id/capture.json"
  [ -z "${3:-}" ] || app "sh -c 'echo small > files/captures/$id/files/01\ small.txt; truncate -s 2147483649 files/captures/$id/files/02\ film.mp4'"
}
case_refused() { # one file too large: the rest is saved, and the file waits for the user
  fresh; waiting_entry "Holiday" "" yes; start
  wait_for "the note" 60 in_inbox "Holiday"
  app "cat '$(note_of "Holiday")'" | grep "film.mp4 is not in this notebook: it is over 2 GB" >/dev/null || die "the note does not name the file"
  wait_for "the row about the file" 20 on_screen "film.mp4 is only on this phone"; shot refused
  tap "$PACKAGE:id/capture_refused"; sleep 3; shot refused_dialog; tap "android:id/button1"; sleep 5
  [ -n "$(entries)" ] || die "a file still refused is gone"
  [ "$(inbox | grep -c .)" = 1 ] || die "trying again wrote another note"
  wait_for "the row again" 20 tap "$PACKAGE:id/capture_refused"; sleep 3; tap "android:id/button2"; sleep 3; shot refused_discard
  [ -n "$(entries)" ] || die "discarded without asking"
  tap "android:id/button1"; wait_for "an empty queue" 20 queue_empty
  "$ADB" shell input keyevent KEYCODE_BACK
}
case_away() { # its own notebook is away: it waits, although another could take it
  fresh; app "mkdir -p vaults/Other"
  sed 's|]$|,{"id":"ffeeddccbbaa99887766554433221100","name":"Other","kind":"app","writable":true,"last_opened":9,"location":"/data/user/0/'"$PACKAGE"'/vaults/Other"}]|' "$TMP/vaults.json" > "$TMP/two.json"
  "$ADB" push "$TMP/two.json" /data/local/tmp/vaults.json >/dev/null; app "cp /data/local/tmp/vaults.json vaults.json"
  app "mv vaults/Test vaults/Away"; waiting_entry "Mine" 00112233445566778899aabbccddeeff; start; sleep 5
  [ -n "$(entries)" ] || die "the capture went to another notebook: $(app "find vaults/Other -name '*.md'")"
  "$ADB" shell input keyevent KEYCODE_BACK; sleep 2; start # the keyboard is back at once
  "$ADB" shell input keyevent KEYCODE_BACK; "$ADB" shell input keyevent KEYCODE_BACK; sleep 2
  app "mv vaults/Away vaults/Test"; start; wait_for "the note" 40 in_inbox "Mine"; "$ADB" shell input keyevent KEYCODE_BACK
}

# share_file NAME BYTES: another app hands over a file from the phone's media store.
share_file() {
  local id
  "$ADB" shell "head -c $2 /dev/zero > '/sdcard/Download/$1'"
  "$ADB" shell content call --method scan_volume --uri content://media --arg external_primary >/dev/null; sleep 3
  id=$("$ADB" shell content query --uri content://media/external/file --projection _id:_display_name | tr -d '\r' | sed -n "s/.*_id=\([0-9]*\), _display_name=$1\$/\1/p" | tail -1)
  [ -n "$id" ] || die "the media store does not know $1"
  "$ADB" shell am start -n "$PACKAGE/.CaptureActivity" -a android.intent.action.SEND -t application/octet-stream \
    --eu android.intent.extra.STREAM "content://media/external/file/$id" -d "content://media/external/file/$id" --grant-read-uri-permission >/dev/null
}
received() { [ -n "$(app "find files/captures -path '*/files/*' -name '*$1'" 2>/dev/null)" ]; }
case_files() { # a reserved name and a file that really is empty
  fresh; share_file CON.txt 5; wait_for "the file" 60 received CON.txt; shot files
  share_file nothing.txt 0; wait_for "the first note" 60 in_inbox "CON"
  wait_for "the empty file" 60 received nothing.txt
  wait_for "the Save button" 10 tap "$PACKAGE:id/capture_save"; wait_for "the second note" 60 in_inbox "nothing"
  [ "$(app "find vaults/Test -name '_CON.txt' -size 5c -o -name 'nothing.txt' -size 0" | grep -c .)" = 2 ] || die "a file is missing"
  wait_for "an empty queue" 10 queue_empty
}
receiving_now() { [ -n "$(app "find files/captures -path '*/incoming/*' -type f" 2>/dev/null)" ]; }
case_cutshort() { # killed while a file comes in: the note says which
  fresh; share_file film.mp4 60000000; wait_for "the copy" 60 receiving_now; kill_app
  receiving_now || die "the copy was over too soon for this test"
  "$ADB" shell input keyevent KEYCODE_HOME; "$ADB" shell cmd jobscheduler run -f "$PACKAGE" 7201 >/dev/null 2>&1 || true
  start; wait_for "a note" 60 one_note
  app "sh -c 'cat vaults/Test/Inbox/*.md'" | grep "was not received completely" >/dev/null || die "the note does not name the file"
}
# Nothing left for apps: one large file, then small ones until the disk refuses.
fill_disk() {
  "$ADB" shell 'f=/data/local/tmp/frostflake_fill; mkdir -p $f; free=$(df -k /data | tail -1 | awk "{print \$4}"); fallocate -l $((free - 20000))K $f/large; n=0; while dd if=/dev/zero of=$f/$n bs=64k count=1 2>/dev/null; do n=$((n + 1)); [ $n -lt 3000 ] || break; done' >/dev/null 2>&1 || true
}
free_disk() { "$ADB" shell rm -rf /data/local/tmp/frostflake_fill; }
case_fulldisk() { # the phone's storage really is full
  fresh; start; type_text "Before"; fill_disk
  "$ADB" shell input text "%safter"; sleep 5; tap "$PACKAGE:id/capture_save"; sleep 8; shot fulldisk
  if ! on_screen "Not saved" || ! on_screen "Before after"; then free_disk; die "the words did not stay on screen, or nothing said why"; fi
  free_disk; sleep 2; tap "$PACKAGE:id/capture_save"
  wait_for "the whole note" 60 in_inbox "Before after"; one_note || die "more than one note: $(inbox)"
}
case_twoshares() { # the second arrives before the first is saved
  fresh; local n
  for n in One Two Three; do "$ADB" shell am start -n "$PACKAGE/.CaptureActivity" -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT "$n\ share" >/dev/null; done
  wait_for "the first note" 60 in_inbox "One share"; wait_for "the second note" 60 in_inbox "Two share"
  wait_for "the third draft" 30 drafted "Three share"; wait_for "the Save button" 10 tap "$PACKAGE:id/capture_save"
  wait_for "the third note" 60 in_inbox "Three share"; [ "$(inbox | grep -c .)" = 3 ] || die "not one note each: $(inbox)"
}
one_note() { [ "$(inbox | grep -c .)" = 1 ]; }

[ $# -gt 0 ] || set -- typed killed left share offline nobook photo camerakill cameradied discard full fullkeep recreated refused away files cutshort fulldisk twoshares
for name in "$@"; do
  "case_$name"
  echo "ok $name"
done
