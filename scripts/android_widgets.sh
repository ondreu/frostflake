#!/usr/bin/env bash
# The home screen widgets on a real Android: adding, setting up, resizing,
# ticking, restarting the phone, and the update from an older version whose
# widgets are placed already. Made-up notes only. It empties the home screen
# and removes the app, so it refuses anything but an emulator.
#
#   scripts/android_widgets.sh APK OLDER_APK [SHOTS]
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $# -ge 2 ]] || { echo "usage: android_widgets.sh APK OLDER_APK [SHOTS]" >&2; exit 2; }
sdk=${ANDROID_HOME:-$HOME/pkm-android-build/sdk}
ADB=${ADB:-$sdk/platform-tools/adb}
export ADB
[[ -x "$ADB" ]] || { echo "no adb at $ADB (set ANDROID_HOME)" >&2; exit 1; }
[[ "$("$ADB" shell getprop ro.kernel.qemu </dev/null | tr -d '\r')" == 1 ]] || { echo "This needs an emulator: it removes the app and empties the home screen." >&2; exit 1; }
"$ADB" root >/dev/null && sleep 2 && "$ADB" wait-for-device
# Android updates an app only under the same key, and the real one is not here:
# both are signed with one made for this run, which opens nothing else.
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
keytool -genkeypair -keystore "$work/key" -storepass widgets -keypass widgets -alias widgets -keyalg RSA -validity 2 -dname CN=widgets 2>/dev/null
signer=$(find "$sdk/build-tools" -name apksigner | sort | tail -n 1)
"$signer" sign --ks "$work/key" --ks-pass pass:widgets --out "$work/new.apk" "$1"
"$signer" sign --ks "$work/key" --ks-pass pass:widgets --out "$work/old.apk" "$2"
node scripts/android_widgets.mjs "$work/new.apk" "$work/old.apk" "${3:-}"
