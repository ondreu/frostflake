#!/usr/bin/env bash
# Adds quick capture, the share target, the camera for notes and the capture
# widget to a generated Tauri Android project: copies
# apps/desktop/src-tauri/android into it and declares its parts in the
# manifest. Run after `tauri android init`, before the Gradle build, in any
# order with the other android_*.sh helpers. It is idempotent.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
sources="$here/apps/desktop/src-tauri/android"
root="${1:-apps/desktop/src-tauri/gen/android}"
manifest="$root/app/src/main/AndroidManifest.xml"
activity="$(find "$root/app/src/main" -name MainActivity.kt -print -quit)"
[[ -f "$manifest" && -n "$activity" ]] || { echo "Run tauri android init first (missing $manifest or MainActivity.kt)." >&2; exit 1; }

cp "$sources"/kotlin/*.kt "$(dirname "$activity")/"
cp -R "$sources/res/." "$root/app/src/main/res/"
# R8 must not rename what the Rust library looks up by name.
cat > "$root/app/frostflake-capture.pro" <<'PRO'
-keep class cz.frostflake.desktop.FrostflakeCore { native <methods>; }
PRO

python3 - "$manifest" "$activity" <<'PY'
import re
import sys
from pathlib import Path

manifest, activity = map(Path, sys.argv[1:])
text = manifest.read_text()
start, end = "<!-- frostflake capture -->", "<!-- /frostflake capture -->"
text = re.sub(rf"\s*{re.escape(start)}.*?{re.escape(end)}", "", text, flags=re.S)

shortcuts = f'''
            {start}
            <meta-data android:name="android.app.shortcuts" android:resource="@xml/frostflake_shortcuts" />
            {end}'''
main = re.search(r'<activity\b[^>]*android:name="[^"]*MainActivity"[^>]*>', text)
if not main:
    raise SystemExit("MainActivity activity entry not found in AndroidManifest.xml")
text = text[:main.end()] + shortcuts + text[main.end():]

types = "".join(
    f'\n                <data android:mimeType="{kind}" />'
    for kind in ("text/*", "image/*", "application/pdf", "audio/*", "video/*")
)
parts = f'''
        {start}
        <activity
            android:name=".CaptureActivity"
            android:autoRemoveFromRecents="true"
            android:configChanges="orientation|keyboardHidden|keyboard|screenSize|smallestScreenSize|screenLayout"
            android:exported="true"
            android:label="@string/frostflake_capture_name"
            android:launchMode="singleTask"
            android:taskAffinity="${{applicationId}}.capture"
            android:theme="@style/Theme.Frostflake.Capture">
            <intent-filter android:label="@string/app_name">
                <action android:name="android.intent.action.SEND" />
                <action android:name="android.intent.action.SEND_MULTIPLE" />
                <category android:name="android.intent.category.DEFAULT" />{types}
            </intent-filter>
        </activity>
        <activity
            android:name=".PhotoActivity"
            android:configChanges="orientation|keyboardHidden|keyboard|screenSize|smallestScreenSize|screenLayout"
            android:exported="false"
            android:theme="@style/Theme.Frostflake.Photo" />
        <receiver
            android:name=".CaptureWidget"
            android:exported="false"
            android:label="@string/frostflake_capture_name">
            <intent-filter>
                <action android:name="android.appwidget.action.APPWIDGET_UPDATE" />
            </intent-filter>
            <meta-data android:name="android.appwidget.provider" android:resource="@xml/frostflake_capture_widget" />
        </receiver>
        <service
            android:name=".CaptureJob"
            android:exported="false"
            android:permission="android.permission.BIND_JOB_SERVICE" />
        <provider
            android:name=".CaptureFiles"
            android:authorities="${{applicationId}}.capture"
            android:exported="false"
            android:grantUriPermissions="true">
            <meta-data android:name="android.support.FILE_PROVIDER_PATHS" android:resource="@xml/frostflake_capture_paths" />
        </provider>
        {end}'''
text = text.replace("</application>", parts.lstrip("\n") + "\n    </application>", 1)
manifest.write_text(text)

source = activity.read_text()
if "CaptureBridge.attach" not in source:
    line = "        CaptureBridge.attach(this, webView)"
    if "super.onWebViewCreate(webView)" in source:
        source = source.replace("super.onWebViewCreate(webView)", "super.onWebViewCreate(webView)\n" + line, 1)
    else:
        source = source.rstrip()
        if not source.endswith("}"):
            raise SystemExit("MainActivity.kt does not end with a class brace")
        source = source[:-1] + f'''
    override fun onWebViewCreate(webView: android.webkit.WebView) {{
        super.onWebViewCreate(webView)
{line}
    }}
}}
'''
    activity.write_text(source)
print(f"quick capture ready: {manifest} and {activity}")
PY
