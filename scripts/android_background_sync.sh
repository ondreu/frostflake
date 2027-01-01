#!/usr/bin/env bash
# Sync with the app closed, on a real Android (docs/background-sync.md): the
# phone is an emulator, the other device is `pkm-mesh` on this computer, and
# the notes are made here. It restarts the emulator, cuts its networks and
# removes the app, so it refuses a phone.
#
#   scripts/android_background_sync.sh APK BINARIES [SHOTS]
#
# BINARIES holds `pkm-mesh` (cargo build -p pkm-mesh-native). MINUTES says how
# long each of the two idle measurements takes; 16 holds one wake-up.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $# -ge 2 ]] || { echo "usage: android_background_sync.sh APK BINARIES [SHOTS]" >&2; exit 2; }
ADB=${ADB:-${ANDROID_HOME:-$HOME/pkm-android-build/sdk}/platform-tools/adb}
export ADB
[[ -x "$ADB" ]] || { echo "no adb at $ADB (set ANDROID_HOME)" >&2; exit 1; }
[[ "$("$ADB" shell getprop ro.kernel.qemu </dev/null | tr -d '\r')" == 1 ]] || { echo "This needs an emulator: it restarts the phone and removes the app." >&2; exit 1; }
exec node scripts/android_background_sync.mjs "$@"
