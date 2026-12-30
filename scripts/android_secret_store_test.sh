#!/usr/bin/env bash
# Host-only test for the generated Android secret-store helper and its
# release-build keep rule. No emulator, Gradle or real credentials involved.
set -uo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
gen="$tmp/gen/android"
activity_dir="$gen/app/src/main/java/dev/frostflake/Frostflake"
mkdir -p "$activity_dir"
printf '%s\n' '<manifest xmlns:android="http://schemas.android.com/apk/res/android">' \
  '  <application android:label="synthetic"></application>' '</manifest>' \
  > "$gen/app/src/main/AndroidManifest.xml"
printf '%s\n' 'package dev.frostflake.Frostflake' 'class MainActivity' \
  > "$activity_dir/MainActivity.kt"
: > "$gen/app/proguard-rules.pro"

bash "$root/scripts/android_secret_store.sh" "$gen" >/dev/null || {
  echo "FAIL - helper script did not run on a generated project"; exit 1; }

failed=0
check() { # label, command, arguments...
  local label=$1
  shift
  if "$@"; then printf 'ok - %s\n' "$label"; else printf 'FAIL - %s\n' "$label"; failed=1; fi
}
has_line() { grep -Fxq -- "$2" "$1"; }
has_text() { grep -Fq -- "$2" "$1"; }
helper="$activity_dir/FrostflakeSecretStore.kt"
manifest="$gen/app/src/main/AndroidManifest.xml"
rules="$gen/app/proguard-rules.pro"
keep='-keep class dev.frostflake.Frostflake.FrostflakeSecretStore { *; }'

check "helper keeps the generated package" has_line "$helper" 'package dev.frostflake.Frostflake'
check "helper exposes static JNI methods" has_text "$helper" '@JvmStatic'
check "manifest disables backup" has_text "$manifest" 'android:allowBackup="false"'
# The helper is reached only by name from JNI (loadClass), so R8 sees no
# reference and strips its methods from the release APK: the class loads but
# get/set/delete throw NoSuchMethodError, which the Rust side maps to the
# typed unavailable error. The release build must keep the whole class.
check "release build keeps the JNI-only helper" has_line "$rules" "$keep"

bash "$root/scripts/android_secret_store.sh" "$gen" >/dev/null || {
  echo "FAIL - helper script is not idempotent"; exit 1; }
count=$(grep -Fxc -- "$keep" "$rules")
check "keep rule is idempotent" test "$count" -eq 1

exit "$failed"
