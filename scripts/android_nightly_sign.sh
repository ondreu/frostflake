#!/usr/bin/env bash
# Add release signing to a generated Tauri Android project for nightly builds.
# Run after `tauri android init` and after keystore.properties has been written
# from GitHub secrets. The generated project is throwaway; no secret is stored
# in the checkout.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
GRADLE="$ROOT/apps/desktop/src-tauri/gen/android/app/build.gradle.kts"
PROPS="$ROOT/apps/desktop/src-tauri/gen/android/keystore.properties"

[[ -f "$GRADLE" ]] || { echo "android_nightly_sign: missing $GRADLE (run tauri android init first)" >&2; exit 1; }
[[ -f "$PROPS" ]] || { echo "android_nightly_sign: missing keystore.properties" >&2; exit 1; }

python3 - "$GRADLE" <<'PY'
from pathlib import Path
import sys

path = Path(sys.argv[1])
text = path.read_text()
anchor = '    buildTypes {'
if anchor not in text:
    raise SystemExit(f'android_nightly_sign: no buildTypes block in {path}')

if 'signingConfigs {' not in text:
    signing = '''    signingConfigs {
        create("release") {
            val props = Properties()
            val propsFile = rootProject.file("keystore.properties")
            if (propsFile.exists()) props.load(propsFile.inputStream())
            keyAlias = props["keyAlias"] as String
            keyPassword = props["password"] as String
            storeFile = file(props["storeFile"] as String)
            storePassword = props["password"] as String
        }
    }

'''
    text = text.replace(anchor, signing + anchor, 1)

line = 'signingConfig = signingConfigs.getByName("release")'
if line not in text:
    release_anchor = '        getByName("release") {'
    if release_anchor in text:
        start = text.index(release_anchor) + len(release_anchor)
        text = text[:start] + '\n            ' + line + text[start:]
    else:
        start = text.index(anchor) + len(anchor)
        release = '\n        getByName("release") {\n            ' + line + '\n        }'
        text = text[:start] + release + text[start:]

path.write_text(text)
print('android_nightly_sign: release signing configured')
PY
