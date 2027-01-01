#!/usr/bin/env bash
# Recording sound on a real Android: in a note of the app and in quick capture.
# Made-up notes only; it clears and removes the app, so it refuses a phone.
#
#   scripts/android_recording.sh APK [SHOTS]
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $# -ge 1 ]] || { echo "usage: android_recording.sh APK [SHOTS]" >&2; exit 2; }
ADB=${ADB:-${ANDROID_HOME:-$HOME/pkm-android-build/sdk}/platform-tools/adb}
export ADB
[[ -x "$ADB" ]] || { echo "no adb at $ADB (set ANDROID_HOME)" >&2; exit 1; }
[[ "$("$ADB" shell getprop ro.kernel.qemu </dev/null | tr -d '\r')" == 1 ]] || { echo "This needs an emulator: it removes the app." >&2; exit 1; }
exec node scripts/android_recording.mjs "$@"
