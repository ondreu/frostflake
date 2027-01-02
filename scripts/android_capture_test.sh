#!/usr/bin/env bash
# Checks what scripts/android_capture.sh does to a generated project: twice in
# any order with the other helpers gives one of each part, and every class and
# resource the manifest names is there.
set -euo pipefail
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
code="$root/app/src/main/java/dev/frostflake/Frostflake"
manifest="$root/app/src/main/AndroidManifest.xml"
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
scripts/android_capture.sh "$root" >/dev/null
scripts/android_open_intent.sh "$root" >/dev/null
scripts/android_capture.sh "$root" >/dev/null
python3 - "$manifest" "$code" "$root/app/src/main/res" <<'PY'
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

manifest, code, res = map(Path, sys.argv[1:])
android = "{http://schemas.android.com/apk/res/android}"
app = ET.parse(manifest).getroot().find("application")
names = [part.get(android + "name") for part in app]
for name in (".CaptureActivity", ".PhotoActivity", ".CaptureWidget", ".CaptureJob", ".CaptureFiles", ".TaskWidget", ".DailyWidget", ".NoteWidget", ".NotesWidget", ".WidgetSetup", ".TaskOpenActivity", ".TaskWidgetJob", ".SyncService", ".SyncReceiver", ".FrostflakeOpenProvider"):
    assert names.count(name) == 1, (name, names)
sources = "\n".join(path.read_text() for path in code.glob("*.kt"))
for name in names:
    assert re.search(rf"class {name[1:]}\b", sources), name
capture = next(part for part in app if part.get(android + "name") == ".CaptureActivity")
actions = {action.get(android + "name") for action in capture.iter("action")}
assert actions == {"android.intent.action.SEND", "android.intent.action.SEND_MULTIPLE"}, actions
exported = {part.get(android + "name") for part in app if part.get(android + "exported") == "true"}
assert exported == {".MainActivity", ".CaptureActivity"}, exported
# Every widget can be set up when it is placed and again later, by the one screen for it, which only the home screen and the app open.
for part in app.iter("receiver"):
    for about in part.iter("meta-data"):
        if about.get(android + "name") != "android.appwidget.provider": continue
        widget = ET.parse(res / f"xml/{about.get(android + 'resource').removeprefix('@xml/')}.xml").getroot()
        found = (widget.get(android + "configure"), widget.get(android + "widgetFeatures"), widget.get(android + "updatePeriodMillis", "0"), widget.get(android + "resizeMode"))
        assert found == ("dev.frostflake.Frostflake.WidgetSetup", "reconfigurable", "0", "horizontal|vertical"), (part.attrib, found)
setup = next(part for part in app if part.get(android + "name") == ".WidgetSetup")
assert [action.get(android + "name") for action in setup.iter("action")] == ["android.appwidget.action.APPWIDGET_CONFIGURE"]
# Joining a device scans its code and reaches it on the local network. With the
# camera declared, Android asks before the camera app may take a photo, too.
wanted = [part.get(android + "name").rpartition(".")[2] for part in ET.parse(manifest).getroot().iter("uses-permission")]
assert wanted == ["CAMERA", "ACCESS_LOCAL_NETWORK", "ACCESS_NETWORK_STATE", "RECORD_AUDIO", "MODIFY_AUDIO_SETTINGS", "POST_NOTIFICATIONS", "RECEIVE_BOOT_COMPLETED", "SCHEDULE_EXACT_ALARM",
                  "FOREGROUND_SERVICE", "FOREGROUND_SERVICE_CONNECTED_DEVICE", "CHANGE_WIFI_MULTICAST_STATE", "WAKE_LOCK",
                  "MANAGE_EXTERNAL_STORAGE", "READ_EXTERNAL_STORAGE", "WRITE_EXTERNAL_STORAGE"], wanted
assert app.get(android + "requestLegacyExternalStorage") == "true"
features = [(part.get(android + "name"), part.get(android + "required")) for part in ET.parse(manifest).getroot().iter("uses-feature")]
assert features == [("android.hardware.camera", "false"), ("android.hardware.microphone", "false")], features
# Without this Android 11 and later hide the speech service, and dictation says there is none.
asked = [part.get(android + "name") for part in ET.parse(manifest).getroot().findall("queries/intent/action")]
assert asked.count("android.speech.RecognitionService") == 1, asked
for name in ("CaptureActivity", "PhotoActivity"):
    source = (code / f"{name}.kt").read_text()
    assert "cameraLocked(this)" in source and "onRequestPermissionsResult" in source, name
# The Rust library calls it by name, so R8 must leave it alone.
rules = (manifest.parents[2] / "frostflake-capture.pro").read_text()
assert "-keep class dev.frostflake.Frostflake.BackupFolder { *; }" in rules and "object BackupFolder" in sources, rules
# Sync with the app closed: a kind of service without a time limit, in the
# process that its alarm wakes, too.
sync = next(part for part in app if part.get(android + "name") == ".SyncService")
assert sync.get(android + "foregroundServiceType") == "connectedDevice", sync.attrib
assert {part.get(android + "process") for part in app if part.get(android + "name") in (".SyncService", ".SyncReceiver")} == {":sync"}
# Switched on with sync itself (SyncService.kt): until then Android starts nothing.
assert next(part for part in app if part.get(android + "name") == ".SyncReceiver").get(android + "enabled") == "false"
shell = (code / "ShellBridge.kt").read_text()
assert '"folder" -> chooseFolder(' in shell and '"vault" -> chooseVault(' in shell
assert '"network" -> allowNetwork(' in shell and "android.permission.ACCESS_LOCAL_NETWORK" in shell
main = (code / "MainActivity.kt").read_text()
assert main.count("CaptureBridge.attach(") == 1 and main.count("override fun onWebViewCreate") == 1, main
# The window tells the page its insets and keyboard, and is not pushed up by the keyboard.
assert main.count("ShellBridge.attach(this, webView)") == 1, main
window = next(part for part in app if part.get(android + "name") == ".MainActivity")
assert window.get(android + "windowSoftInputMode") == "adjustResize", window.attrib

text = manifest.read_text() + sources + "".join(path.read_text() for path in res.rglob("frostflake*.xml"))
values = (res / "values/frostflake_capture.xml").read_text()
for kind, name in set(re.findall(r"(?:@|R\.)(string|color|drawable|layout|xml)[/.](frostflake\w+)", text)):
    if name in ("frostflake_paths",) or name.startswith("frostflake_you_"):
        continue
    found = f'name="{name}"' in values if kind in ("string", "color") else (res / kind / f"{name}.xml").is_file()
    assert found, f"{kind}/{name} is missing"
# The widget is one cell wide and two high, on launchers that read cells and on those that count dp.
widget = ET.parse(res / "xml/frostflake_capture_widget.xml").getroot()
cells = [widget.get(android + key) for key in ("targetCellWidth", "targetCellHeight")]
assert cells == ["1", "2"], f"the widget takes {cells} cells"
width, height = (int(widget.get(android + key).removesuffix("dp")) for key in ("minWidth", "minHeight"))
assert width <= 40 and 56 < height <= 110, (width, height)
# Whichever layout it draws, both buttons are in it.
for name in ("frostflake_capture_widget", "frostflake_capture_widget_wide"):
    ids = {part.get(android + "id") for part in ET.parse(res / f"layout/{name}.xml").iter()}
    assert {"@+id/widget_text", "@+id/widget_photo"} <= ids, (name, ids)
    assert "@+id/widget_voice" not in ids, (name, "the widget has no microphone of its own")
# What the widgets draw and tap is in their layouts, and the heights are those the row count uses.
drawn = (code / "WidgetDraw.kt").read_text()
names = {*re.findall(r"R\.layout\.(\w+)", drawn), *(path.stem for path in res.glob("layout/frostflake_preview_*.xml"))}
layouts = {name: ET.parse(res / f"layout/{name}.xml").getroot() for name in names}
ids = {part.get(android + "id", "").removeprefix("@+id/") for layout in layouts.values() for part in layout.iter()}
used = set(re.findall(r"[^.]R\.id\.(\w+)", drawn + (code / "WidgetLook.kt").read_text()))
assert used and used <= ids, used - ids
heights = {key: int(value) for key, value in re.findall(r"const val (\w+)_DP = (\d+)", (code / "TaskRows.kt").read_text())}
def named(layout, name):
    return next(part for part in layouts[layout].iter() if part.get(android + "id", "").endswith("/" + name))
list_view = next(part for part in layouts["frostflake_tasks_widget"] if part.tag == "LinearLayout")
measured = {"BAR": list_view[0].get(android + "layout_height"), "EDGE": list_view.get(android + "paddingBottom"),
            "ROW": layouts["frostflake_tasks_widget_row"].get(android + "layout_height"), "GROUP": layouts["frostflake_widget_group"].get(android + "layout_height")}
assert measured == {key: f"{heights[key]}dp" for key in measured}, (measured, heights)
# The background is a picture of its own, so that it alone can be see-through, in every layout that is a whole widget.
frames = re.findall(r"R\.layout\.(\w+)", drawn.partition("val FRAMES")[2].partition(")")[0])
assert {name for name in names if any(part.get(android + "id") == "@+id/widget_back" for part in layouts[name].iter()) and not name.startswith("frostflake_preview")} == set(frames), frames
# Home screens draw only a few kinds of views.
tags = {part.tag for layout in layouts.values() for part in layout.iter()}
assert tags <= {"FrameLayout", "LinearLayout", "TextView", "ImageView"}, tags
# Nothing may fill in or redirect what a tap on a widget does, and every native call has its Rust half.
made = drawn + (code / "WidgetSetup.kt").read_text()
assert made.count("PendingIntent.get") == made.count("PendingIntent.FLAG_IMMUTABLE") == 3 and "FLAG_MUTABLE" not in sources
rust = "".join(Path(f"apps/desktop/src-tauri/src/{name}.rs").read_text() for name in ("background_sync", "captures", "reminders", "shared_files", "task_widget"))
for call in re.findall(r"external fun (\w+)", (code / "FrostflakeCore.kt").read_text()):
    assert f"FrostflakeCore_{call}(" in rust, call
# The microphone is asked for by a tap on Dictate or on Record audio only.
capture_source = (code / "CaptureActivity.kt").read_text()
assert sources.count("arrayOf(Manifest.permission.RECORD_AUDIO)") == 2 and capture_source.count("REQUEST_MICROPHONE)") == 2 and capture_source.count("REQUEST_RECORDING)") == 2, "who asks for the microphone"
night = set(re.findall(r'<color name="(\w+)"', (res / "values-night/frostflake_capture.xml").read_text()))
assert night == set(re.findall(r'<color name="(\w+)"', values)), "a colour lacks its dark or light value"
# The phone's own colours, which there are since Android 12 only.
you = [set(re.findall(r'<color name="(\w+)"', (res / f"values{night}-v31/frostflake_you.xml").read_text())) for night in ("", "-night")]
asked = set(re.findall(r"R\.color\.(frostflake_you_\w+)", sources))
assert asked and asked == you[0] == you[1], (asked, you)
PY

# A project generated before quick capture: the main window took shares then.
for old in plain oncreate; do
  cp scripts/fixtures/android_old_share/AndroidManifest.xml "$manifest"
  cp "scripts/fixtures/android_old_share/MainActivity.$old.kt" "$code/MainActivity.kt"
  scripts/android_capture.sh "$root" >/dev/null
  scripts/android_capture.sh "$root" >/dev/null
  python3 - "$manifest" "$code/MainActivity.kt" <<'PY'
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

name = "{http://schemas.android.com/apk/res/android}name"
takes = {part.get(name): {action.get(name) for action in part.iter("action")} for part in ET.parse(sys.argv[1]).getroot().iter("activity")}
assert takes[".MainActivity"] == {"android.intent.action.MAIN"}, takes
assert "android.intent.action.SEND" in takes[".CaptureActivity"], takes
main = Path(sys.argv[2]).read_text()
for gone in ("hare", "pendingFiles", "deliverFiles", "onNewIntent", "JSONObject", "import android.content.Intent"):
    assert gone not in main, (gone, main)
for kept in ("super.onWebViewCreate(webView)", "CaptureBridge.attach(this, webView)", "ShellBridge.attach(this, webView)", "FrostflakeOpener(this)", "import android.webkit.WebView"):
    assert main.count(kept) == 1, (kept, main)
assert main.count("{") == main.count("}"), main
assert ("super.onCreate(savedInstanceState)" in main) == ("enableEdgeToEdge()" in main), main
PY
done

# Someone's own code between the old parts: neither file is touched.
for own in '    private fun keepMine() {\n        println("mine")\n    }' '    private val mine = 1' '    // My own note.' '\tprivate val tabbed = 1'; do
  cp scripts/fixtures/android_old_share/AndroidManifest.xml "$manifest"
  awk -v own="$own" '/private fun deliverShare/ { print own "\n" } { print }' scripts/fixtures/android_old_share/MainActivity.plain.kt > "$code/MainActivity.kt"
  cp "$code/MainActivity.kt" "$root/before.kt"
  if scripts/android_capture.sh "$root" >/dev/null 2>&1; then echo "unknown code in MainActivity.kt was accepted" >&2; exit 1; fi
  cmp "$root/before.kt" "$code/MainActivity.kt"
  cmp scripts/fixtures/android_old_share/AndroidManifest.xml "$manifest"
done
echo "Android capture project check passed"
