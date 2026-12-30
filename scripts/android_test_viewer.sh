#!/usr/bin/env bash
# Adds the throwaway docx viewer used by the Android attachment verification.
# It is not part of the app: run it only against a generated Android project
# while verifying scripts/android_open_intent.sh. The activity runs in its own
# process so the chooser cannot interfere with the app's main process.
set -euo pipefail
root=${1:-apps/desktop/src-tauri/gen/android}
main="$root/app/src/main"
manifest="$main/AndroidManifest.xml"
main_activity=$(find "$main/java" -name MainActivity.kt -print -quit)
[[ -n "$main_activity" && -f "$manifest" ]] || {
  echo "generated Android project not found under $root" >&2
  exit 1
}
package=$(sed -n 's/^package //p' "$main_activity" | head -1)
[[ -n "$package" ]] || { echo "MainActivity has no package" >&2; exit 1; }
activity="$main/java/${package//.//}/TestViewerActivity.kt"
mkdir -p "$(dirname "$activity")"
cat > "$activity" <<'KOTLIN'
package dev.frostflake.Frostflake

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.util.Log
import android.widget.TextView
import java.security.MessageDigest

/** Synthetic viewer for the attachment check. Logs the URI, the read grant,
 * and the SHA-256 of the bytes it is allowed to read, then exits. */
class TestViewerActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val uri: Uri? = intent?.data
        val flags = intent?.flags ?: 0
        val grant = flags and Intent.FLAG_GRANT_READ_URI_PERMISSION != 0
        val message = if (uri == null) {
            "no uri"
        } else {
            try {
                val bytes = contentResolver.openInputStream(uri)?.use { it.readBytes() }
                val digest = MessageDigest.getInstance("SHA-256")
                    .digest(bytes ?: ByteArray(0))
                    .joinToString("") { "%02x".format(it) }
                Log.i(
                    "FrostflakeTestViewer",
                    "uri=$uri authority=${uri.authority} grantRead=$grant flags=0x${flags.toString(16)} bytes=${bytes?.size ?: -1} sha256=$digest",
                )
                "uri=$uri\nauthority=${uri.authority}\ngrantRead=$grant\nbytes=${bytes?.size ?: -1}\nsha256=$digest"
            } catch (error: Exception) {
                Log.e("FrostflakeTestViewer", "read failed: $error")
                "read failed: $error"
            }
        }
        setContentView(TextView(this).apply { text = message })
        window.decorView.postDelayed({ finish() }, 1200)
    }
}
KOTLIN
sed -i "1s/^package .*/package $package/" "$activity"
python3 - "$manifest" "$package" <<'PY'
from pathlib import Path
import re
import sys

manifest = Path(sys.argv[1])
package = sys.argv[2]
text = manifest.read_text()
# Remove a previous copy added by this script, so rerunning is safe.
text = re.sub(
    r'\n\s*<activity\s+android:name="\.TestViewerActivity".*?</activity>\s*',
    "\n",
    text,
    flags=re.S,
)
activity = f'''
        <activity
            android:name=".TestViewerActivity"
            android:process=":viewer"
            android:exported="true"
            android:label="Frostflake test viewer">
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <data
                    android:scheme="content"
                    android:mimeType="application/vnd.openxmlformats-officedocument.wordprocessingml.document" />
            </intent-filter>
        </activity>
'''
marker = "        <provider"
if marker not in text:
    marker = "    </application>"
if marker not in text:
    raise SystemExit("AndroidManifest.xml has no provider or closing application tag")
text = text.replace(marker, activity + marker, 1)
manifest.write_text(text)
PY
echo "test viewer added for package $package: $activity"
