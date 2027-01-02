#!/usr/bin/env bash
# Adds quick capture, the share target, the camera for notes, the home
# screen widgets and their setup, and the main window's own bridge (its insets, keyboard and Back) to a
# generated Tauri Android project: copies
# apps/desktop/src-tauri/android into it and declares its parts in the
# manifest. Run after `tauri android init`, before the Gradle build, in any
# order with the other android_*.sh helpers. It is idempotent, and takes out
# the share code an older version put into the project.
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
-keep class dev.frostflake.Frostflake.FrostflakeCore { native <methods>; }
-keep class dev.frostflake.Frostflake.BackupFolder { *; }
PRO

python3 - "$manifest" "$activity" <<'PY'
import re
import sys
from pathlib import Path

manifest, activity = map(Path, sys.argv[1:])
text = manifest.read_text()
start, end = "<!-- frostflake capture -->", "<!-- /frostflake capture -->"
text = re.sub(rf"\s*{re.escape(start)}.*?{re.escape(end)}", "", text, flags=re.S)

# The camera scans another device's code, the local network carries the sync
# (asked for since Android 17), the network's state shows a VPN, and the
# microphone is for dictation in quick capture and for recordings; the web view
# records only with the audio settings as well. Reminders are shown, set again
# after a restart, and come to the minute when the user allows it. The last
# four are for sync with the app closed (docs/background-sync.md).
permissions = "".join(
    f'\n    <uses-permission android:name="android.permission.{name}" />'
    for name in ("CAMERA", "ACCESS_LOCAL_NETWORK", "ACCESS_NETWORK_STATE", "RECORD_AUDIO", "MODIFY_AUDIO_SETTINGS",
                 "POST_NOTIFICATIONS", "RECEIVE_BOOT_COMPLETED", "SCHEDULE_EXACT_ALARM",
                 "FOREGROUND_SERVICE", "FOREGROUND_SERVICE_CONNECTED_DEVICE", "CHANGE_WIFI_MULTICAST_STATE", "WAKE_LOCK")
)
# A notebook in a folder other apps use too (SharedFiles.kt). Asked for only
# when the user opens one. The two old names are what it was called before Android 11.
permissions += '''
    <uses-permission android:name="android.permission.MANAGE_EXTERNAL_STORAGE" />
    <uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" android:maxSdkVersion="29" />
    <uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="29" />'''
text = re.sub(r"\s*<application\b", f'''
    {start}{permissions}
    <uses-feature android:name="android.hardware.camera" android:required="false" />
    <uses-feature android:name="android.hardware.microphone" android:required="false" />
    <queries>
        <intent>
            <action android:name="android.speech.RecognitionService" />
        </intent>
    </queries>
    {end}
    <application''', text, count=1)

# Android 10 lets an app work with files by their path only with this.
text = re.sub(r'\s*android:requestLegacyExternalStorage="[^"]*"', "", text)
text = re.sub(r"<application\b", '<application\n        android:requestLegacyExternalStorage="true"', text, count=1)

shortcuts = f'''
            {start}
            <meta-data android:name="android.app.shortcuts" android:resource="@xml/frostflake_shortcuts" />
            {end}'''
# What scripts/android_share_intent.sh, now gone, put into projects generated
# before quick capture: left there, the main window would still take shares,
# with nothing behind it to save them.
text = re.sub(
    r'\s*<intent-filter\b(?:(?!</intent-filter>).)*?android\.intent\.action\.SEND"(?:(?!</intent-filter>).)*?</intent-filter>',
    "",
    text,
    flags=re.S,
)
main = re.search(r'<activity\b[^>]*android:name="[^"]*MainActivity"[^>]*>', text)
if not main:
    raise SystemExit("MainActivity activity entry not found in AndroidManifest.xml")
# The page makes room for the keyboard itself (ShellBridge); without this Android may push the whole window up instead.
entry = re.sub(r'\s*android:windowSoftInputMode="[^"]*"', "", main[0])
entry = entry[:-1].rstrip() + '\n            android:windowSoftInputMode="adjustResize">'
text = text[:main.start()] + entry + shortcuts + text[main.end():]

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
        <receiver
            android:name=".TaskWidget"
            android:exported="false"
            android:label="@string/frostflake_tasks_name">
            <intent-filter>
                <action android:name="android.appwidget.action.APPWIDGET_UPDATE" />
            </intent-filter>
            <meta-data android:name="android.appwidget.provider" android:resource="@xml/frostflake_tasks_widget" />
        </receiver>
        <receiver
            android:name=".DailyWidget"
            android:exported="false"
            android:label="@string/frostflake_daily_name">
            <intent-filter>
                <action android:name="android.appwidget.action.APPWIDGET_UPDATE" />
            </intent-filter>
            <meta-data android:name="android.appwidget.provider" android:resource="@xml/frostflake_daily_widget" />
        </receiver>
        <receiver
            android:name=".NoteWidget"
            android:exported="false"
            android:label="@string/frostflake_note_name">
            <intent-filter>
                <action android:name="android.appwidget.action.APPWIDGET_UPDATE" />
            </intent-filter>
            <meta-data android:name="android.appwidget.provider" android:resource="@xml/frostflake_note_widget" />
        </receiver>
        <receiver
            android:name=".NotesWidget"
            android:exported="false"
            android:label="@string/frostflake_notes_name">
            <intent-filter>
                <action android:name="android.appwidget.action.APPWIDGET_UPDATE" />
            </intent-filter>
            <meta-data android:name="android.appwidget.provider" android:resource="@xml/frostflake_notes_widget" />
        </receiver>
        <activity
            android:name=".WidgetSetup"
            android:excludeFromRecents="true"
            android:exported="false"
            android:label="@string/frostflake_setup_title"
            android:taskAffinity=""
            android:theme="@style/Theme.Frostflake.Setup">
            <intent-filter>
                <action android:name="android.appwidget.action.APPWIDGET_CONFIGURE" />
            </intent-filter>
        </activity>
        <activity
            android:name=".TaskOpenActivity"
            android:excludeFromRecents="true"
            android:exported="false"
            android:noHistory="true"
            android:taskAffinity=""
            android:theme="@android:style/Theme.NoDisplay" />
        <receiver
            android:name=".ReminderReceiver"
            android:exported="false">
            <intent-filter>
                <action android:name="android.intent.action.BOOT_COMPLETED" />
                <action android:name="android.intent.action.MY_PACKAGE_REPLACED" />
                <action android:name="android.intent.action.TIME_SET" />
                <action android:name="android.intent.action.TIMEZONE_CHANGED" />
                <action android:name="android.app.action.SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED" />
            </intent-filter>
        </receiver>
        <service
            android:name=".SyncService"
            android:exported="false"
            android:foregroundServiceType="connectedDevice"
            android:process=":sync" />
        <receiver
            android:name=".SyncReceiver"
            android:enabled="false"
            android:exported="false"
            android:process=":sync">
            <intent-filter>
                <action android:name="android.intent.action.BOOT_COMPLETED" />
                <action android:name="android.intent.action.MY_PACKAGE_REPLACED" />
            </intent-filter>
        </receiver>
        <service
            android:name=".TaskWidgetJob"
            android:exported="false"
            android:permission="android.permission.BIND_JOB_SERVICE" />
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

source = activity.read_text()
unknown = f"{activity} holds share code this script does not recognize; nothing was changed in it. Run tauri android init again."
if "pkm-share" in source:
    # onWebViewCreate stays: the attachment opener lives in it too.
    source = re.sub(r"\n    private var (?:shareWebView|pendingShare|pendingFiles): .*", "", source)
    source = re.sub(r"\n        (?:shareWebView = webView|pending(?:Share|Files)\?\.let .*)", "", source)
    shared = re.search(
        r"\n    override fun onNewIntent\(intent: Intent\) \{\n        super\.onNewIntent\(intent\)\n        readShare\(intent\)\n    }\n"
        r".*?\n    private fun deliverFiles\(.*?\n    }\n",
        source, flags=re.S)
    if shared:
        # Only what that script wrote goes: anything else between its parts is someone's own.
        known = {
            "override fun onNewIntent(intent: Intent) {",
            "private fun readShare(intent: Intent?) {",
            "private fun sharedUris(intent: Intent): List<android.net.Uri> {",
            "private fun readSharedFiles(uris: List<android.net.Uri>): String? {",
            "private fun displayName(uri: android.net.Uri): String? {",
            "private fun deliverShare(text: String) {",
            "private fun deliverFiles(payload: String) {",
            "}",
        }
        if not {part.strip() for part in re.findall(r"^(?! {8}).*\S.*$", shared[0], flags=re.M)} <= known:
            raise SystemExit(unknown)
        source = source[:shared.start()] + source[shared.end():]
    source = re.sub(
        r"\n    override fun onCreate\(savedInstanceState: Bundle\?\) \{\n        super\.onCreate\(savedInstanceState\)\n        readShare\(intent\)\n    }\n",
        "", source)
    source = re.sub(r"\n *readShare\(intent\)", "", source)
    body = re.sub(r"^import .*$", "", source, flags=re.M)
    for name, line in (("Intent", "android.content.Intent"), ("JSONObject", "org.json.JSONObject")):
        if not re.search(rf"\b{name}\b", body):
            source = source.replace(f"import {line}\n", "")
    if re.search(r"[sS]hare|pendingFiles|deliverFiles", source) or source.count("{") != source.count("}"):
        raise SystemExit(unknown)
for bridge in ("CaptureBridge", "ShellBridge"):
    if f"{bridge}.attach" in source:
        continue
    line = f"        {bridge}.attach(this, webView)"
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
# Both files are written only once all of it worked out.
manifest.write_text(text)
activity.write_text(source)
print(f"quick capture ready: {manifest} and {activity}")
PY
