#!/usr/bin/env bash
# Checks the generated-project contract of scripts/android_open_intent.sh.
# The Tauri template already declares a FileProvider (authority .fileprovider);
# the attachment bridge must still add its own .open provider and use it.
set -euo pipefail
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
mkdir -p "$root/app/src/main/java/cz/frostflake/desktop"
cat > "$root/app/src/main/AndroidManifest.xml" <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application>
        <provider
            android:name="androidx.core.content.FileProvider"
            android:authorities="${applicationId}.fileprovider"
            android:exported="false"
            android:grantUriPermissions="true">
            <meta-data
                android:name="android.support.FILE_PROVIDER_PATHS"
                android:resource="@xml/file_paths" />
        </provider>
    </application>
</manifest>
XML
cat > "$root/app/src/main/java/cz/frostflake/desktop/MainActivity.kt" <<'KT'
package cz.frostflake.desktop

import android.os.Bundle

class MainActivity : TauriActivity() {
}
KT
scripts/android_open_intent.sh "$root" >/dev/null
grep -q 'android:authorities="${applicationId}.open"' "$root/app/src/main/AndroidManifest.xml"
grep -q 'android.support.FILE_PROVIDER_PATHS' "$root/app/src/main/AndroidManifest.xml"
grep -q 'getUriForFile(activity, activity.packageName + ".open", copy)' \
  "$root/app/src/main/java/cz/frostflake/desktop/FrostflakeOpener.kt"
grep -q 'android:name=".FrostflakeOpenProvider"' "$root/app/src/main/AndroidManifest.xml"
grep -q 'class FrostflakeOpenProvider : FileProvider()' \
  "$root/app/src/main/java/cz/frostflake/desktop/FrostflakeOpenProvider.kt"
grep -q 'override fun onWebViewCreate' \
  "$root/app/src/main/java/cz/frostflake/desktop/MainActivity.kt"
# The bridge must be idempotent.
before=$(grep -c 'android:authorities="${applicationId}.open"' "$root/app/src/main/AndroidManifest.xml")
scripts/android_open_intent.sh "$root" >/dev/null
after=$(grep -c 'android:authorities="${applicationId}.open"' "$root/app/src/main/AndroidManifest.xml")
[[ "$before" == "1" && "$after" == "1" ]]
echo "android open intent fixture passed"
