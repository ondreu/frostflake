#!/usr/bin/env bash
# A real update on Android: installs the older APK, lets the app find and
# check the newer one, says yes in the system's installer, and looks for the
# newer version with the same notes. Before and after it: a wrong signature, a
# cut download and an older version. Synthetic notes only; it removes the app
# first, so it wants an emulator or a phone without Frostflake.
#
#   scripts/android_update.sh FOLDER [SHOTS]
#
# FOLDER comes from `scripts/update_test_builds.sh FOLDER apk`.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $# -ge 1 ]] || { echo "usage: android_update.sh FOLDER [SHOTS]" >&2; exit 2; }
ADB=${ADB:-${ANDROID_HOME:-$HOME/pkm-android-build/sdk}/platform-tools/adb}
export ADB
[[ -x "$ADB" ]] || { echo "no adb at $ADB (set ANDROID_HOME)" >&2; exit 1; }
if "$ADB" shell pm path dev.frostflake.Frostflake </dev/null | grep -q package: && [[ -z "${CI:-}" ]]; then
  echo "Frostflake is installed on this device. Remove it yourself first: its notes would go." >&2
  exit 1
fi
exec node scripts/android_update.mjs "$@"
