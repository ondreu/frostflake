#!/usr/bin/env bash
# Set how the generated Tauri Android project packs the native library, which
# is nearly all of the APK. Run after `tauri android init`.
#
# - `ndkVersion` names the installed NDK. Without the version it expects, the
#   Android Gradle plugin finds no strip tool and packs the symbols too,
#   with only a warning in the log.
# - `useLegacyPackaging` stores the library compressed; Android unpacks it at
#   install. Measured in docs/perf/2026-12-22-download-size.md.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
GRADLE="${PKM_ANDROID_GRADLE:-$ROOT/apps/desktop/src-tauri/gen/android/app/build.gradle.kts}"
NDK="${NDK_HOME:?NDK_HOME}"

[[ -f "$GRADLE" ]] || { echo "android_packaging: missing $GRADLE (run tauri android init first)" >&2; exit 1; }
version=$(sed -n 's/^Pkg.Revision *= *//p' "$NDK/source.properties")
[[ -n "$version" ]] || { echo "android_packaging: no version in $NDK/source.properties" >&2; exit 1; }

python3 - "$GRADLE" "$version" <<'PY'
from pathlib import Path
import sys

path, version = Path(sys.argv[1]), sys.argv[2]
text = path.read_text()
anchor = '    buildTypes {'
if text.count(anchor) != 1:
    raise SystemExit(f'android_packaging: no single buildTypes block in {path}')
if 'useLegacyPackaging' not in text:
    text = text.replace(anchor, f'''    ndkVersion = "{version}"
    packaging {{ jniLibs {{ useLegacyPackaging = true }} }}
{anchor}''')
    path.write_text(text)
print(f'android_packaging: compressed library, stripped by NDK {version}')
PY
