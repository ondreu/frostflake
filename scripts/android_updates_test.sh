#!/usr/bin/env bash
# What scripts/android_updates.sh makes of a generated project, and that a
# project without it (a build for a store) has nothing of it. No SDK needed.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
code="$root/app/src/main/java/dev/frostflake/Frostflake"
manifest="$root/app/src/main/AndroidManifest.xml"
paths="$root/app/src/main/res/xml/frostflake_paths.xml"
mkdir -p "$code"
cat > "$manifest" <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application>
        <activity
            android:name=".MainActivity"
            android:exported="true">
        </activity>
    </application>
</manifest>
XML
cat > "$code/MainActivity.kt" <<'KT'
package dev.frostflake.Frostflake

import android.os.Bundle

class MainActivity : TauriActivity() {
}
KT
printf '%s' '-keep class other { *; }' > "$root/app/proguard-rules.pro"
if scripts/android_updates.sh "$root" >/dev/null 2>&1; then echo "FAIL - it ran without the file provider" >&2; exit 1; fi
for script in android_capture android_open_intent android_secret_store; do scripts/$script.sh "$root" >/dev/null; done
if grep -rqE "REQUEST_INSTALL_PACKAGES|UpdateInstaller" "$root"; then echo "FAIL - a store build could install packages" >&2; exit 1; fi

scripts/android_updates.sh "$root" >/dev/null
scripts/android_updates.sh "$root" >/dev/null
once() { [[ $(grep -Fc -- "$2" "$1") == 1 ]] || { echo "FAIL - $1 should have once: $2" >&2; exit 1; }; }
once "$manifest" 'android.permission.REQUEST_INSTALL_PACKAGES'
once "$paths" '<cache-path name="updates" path="updates/" />'
once "$paths" '<cache-path name="open" path="open/" />'
once "$root/app/proguard-rules.pro" '-keep class dev.frostflake.Frostflake.UpdateInstaller { *; }'
once "$root/app/proguard-rules.pro" '-keep class other { *; }'
once "$code/UpdateInstaller.kt" 'package dev.frostflake.Frostflake'
python3 -c 'import sys, xml.dom.minidom as x; [x.parse(p) for p in sys.argv[1:]]' "$manifest" "$paths"
# The names that updates.rs calls.
once apps/desktop/src-tauri/src/updates.rs '"dev.frostflake.Frostflake.UpdateInstaller"'
once "$code/UpdateInstaller.kt" 'fun install(context: Context, path: String): String'
echo "android updates fixture passed"
