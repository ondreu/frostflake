#!/usr/bin/env bash
# Lets an APK that people download themselves offer its new versions: adds
# UpdateInstaller.kt, the permission to open the system's installer, and the
# folder that a new version waits in. Run it after `tauri android init` and
# scripts/android_open_intent.sh, whose file provider it uses. Idempotent.
#
# NEVER for a build that goes to Google Play: the store updates the app and
# does not allow this permission. Without this script the app says that its
# versions come from the store, and never looks for one (updates.rs).
set -euo pipefail
source="$(cd "$(dirname "$0")/.." && pwd)/apps/desktop/src-tauri/android/updates/UpdateInstaller.kt"
root="${1:-apps/desktop/src-tauri/gen/android}"
manifest="$root/app/src/main/AndroidManifest.xml"
paths="$root/app/src/main/res/xml/frostflake_paths.xml"
activity="$(find "$root/app/src/main" -name MainActivity.kt -print -quit)"
[[ -f "$manifest" && -n "$activity" ]] || { echo "Run tauri android init first (missing $manifest or MainActivity.kt)." >&2; exit 1; }
[[ -f "$paths" ]] || { echo "Run scripts/android_open_intent.sh first (missing $paths)." >&2; exit 1; }

python3 - "$source" "$activity" "$manifest" "$paths" "$root/app/proguard-rules.pro" <<'PY'
import re
import sys
from pathlib import Path

source, activity, manifest, paths, rules = map(Path, sys.argv[1:])
package = re.search(r"^package\s+([\w.]+)", activity.read_text(), re.MULTILINE)
if not package:
    raise SystemExit("MainActivity.kt has no package line")
package = package.group(1)
(activity.parent / "UpdateInstaller.kt").write_text(source.read_text().replace("__PACKAGE__", package))


def add(path, line, before):
    text = path.read_text()
    if line.strip() in text:
        return
    if before not in text:
        raise SystemExit(f"{before} not found in {path}")
    path.write_text(text.replace(before, line + "\n" + before, 1))


add(manifest, '    <uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />', "    <application")
add(paths, '    <cache-path name="updates" path="updates/" />', "</paths>")
# Only Rust names the class: without the rule a release build drops it.
keep = f"-keep class {package}.UpdateInstaller {{ *; }}"
text = rules.read_text() if rules.is_file() else ""
if keep not in text.splitlines():
    rules.write_text(text + ("" if not text or text.endswith("\n") else "\n") + keep + "\n")
PY
echo "updates ready: $(dirname "$activity")/UpdateInstaller.kt"
