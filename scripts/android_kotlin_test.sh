#!/usr/bin/env bash
# Tests the Android app's own logic that needs no phone: where dictated words
# go, which speech recognition is used and when it asks, what the tasks
# widget has room for, and where a chosen folder is. CI's runners bring kotlinc; without it this is skipped
# elsewhere, and says so. KOTLINC names another compiler.
set -euo pipefail
cd "$(dirname "$0")/.."
kotlinc="${KOTLINC:-$(command -v kotlinc || true)}"
if [[ -z "$kotlinc" ]]; then
  [[ -z "${CI:-}" ]] || { echo "kotlinc is missing: the Android logic was not tested" >&2; exit 1; }
  echo "Android logic check SKIPPED: no kotlinc here (CI runs it)"
  exit 0
fi
build=$(mktemp -d)
trap 'rm -rf "$build"' EXIT
code=apps/desktop/src-tauri/android/kotlin
"$kotlinc" -nowarn -include-runtime -d "$build/test.jar" "$code/Dictation.kt" "$code/TaskRows.kt" "$code/SharedPath.kt" scripts/tests/android/PlainTest.kt
java -cp "$build/test.jar" dev.frostflake.Frostflake.PlainTestKt
echo "Android logic check passed"
