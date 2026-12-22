#!/usr/bin/env bash
# Adds "open with another app" to a generated Tauri Android project: a
# FileProvider, its cache-path, and the FrostflakeOpener JavaScript bridge that
# the webview calls for an attachment (attachments.rs `open_external` returns
# {"how":"android","path","mime"} on Android). Run it after
# `tauri android init` and scripts/android_capture.sh (which may declare
# onWebViewCreate; this script adds the bridge to it or declares it when the
# capture script has not run). It is idempotent.
#
# Vaults live in the app's data folder (`Context.getDataDir()/vaults`), outside
# the files folder a FileProvider can serve directly, so the bridge copies the
# one file it is asked to open into `cacheDir/open` and shares that copy.
#
# UNVERIFIED: written in a container without the Android SDK. Build and check
# it on the emulator (see the commands in the report of the change that added it).
set -euo pipefail
root="${1:-apps/desktop/src-tauri/gen/android}"
manifest="$root/app/src/main/AndroidManifest.xml"
resources="$root/app/src/main/res/xml"
activity="$(find "$root/app/src/main" -name MainActivity.kt -print -quit)"
[[ -f "$manifest" && -n "$activity" ]] || { echo "Run tauri android init first (missing $manifest or MainActivity.kt)." >&2; exit 1; }
activity_dir="$(dirname "$activity")"

mkdir -p "$resources"
cat > "$resources/frostflake_paths.xml" <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<paths>
    <cache-path name="open" path="open/" />
</paths>
XML

python3 - "$manifest" "$activity" "$activity_dir" <<'PY'
import re
import sys
from pathlib import Path

manifest, activity, activity_dir = sys.argv[1], Path(sys.argv[2]), Path(sys.argv[3])

text = Path(manifest).read_text()
# Android collapses provider declarations that share a class name; this one
# must be a distinct class so its .open authority is actually installed.
text = re.sub(
    r"\n\s*<provider\b(?:(?!</provider>).)*?\$\{applicationId\}\.open(?:(?!</provider>).)*?</provider>\s*",
    "\n",
    text,
    flags=re.S,
)
provider = '''
        <provider
            android:name=".FrostflakeOpenProvider"
            android:authorities="${applicationId}.open"
            android:exported="false"
            android:grantUriPermissions="true">
            <meta-data
                android:name="android.support.FILE_PROVIDER_PATHS"
                android:resource="@xml/frostflake_paths" />
        </provider>
'''
if "</application>" not in text:
    raise SystemExit("</application> not found in AndroidManifest.xml")
text = text.replace("</application>", provider + "    </application>", 1)
if 'android.intent.action.VIEW' not in text:
    # Android 11+ hides other apps from queryIntentActivities unless declared.
    queries = '''    <queries>
        <intent>
            <action android:name="android.intent.action.VIEW" />
            <data android:mimeType="*/*" />
        </intent>
    </queries>
'''
    if "<application" not in text:
        raise SystemExit("<application> not found in AndroidManifest.xml")
    text = text.replace("<application", queries + "    <application", 1)
Path(manifest).write_text(text)

source = activity.read_text()
package = re.search(r"^package\s+([\w.]+)", source, re.MULTILINE)
if not package:
    raise SystemExit("MainActivity.kt has no package line")
package = package.group(1)

provider_file = activity_dir / "FrostflakeOpenProvider.kt"
provider_file.write_text(f'''package {package}

import androidx.core.content.FileProvider

/** The only provider that serves the cache copy of an attachment. A distinct
 * class is needed because Android collapses providers with the same class. */
class FrostflakeOpenProvider : FileProvider()
''')

bridge = activity_dir / "FrostflakeOpener.kt"
bridge.write_text(f'''package {package}

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.webkit.JavascriptInterface
import androidx.core.content.FileProvider
import java.io.File
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The webview's `window.FrostflakeOpener.open(path, mime)`: opens one vault
 * file with an app the user picks. Only files under the vault folder
 * (`dataDir/vaults`) are shared, as a copy in the app cache served by the
 * FileProvider. Returns false when the file is refused or no app can open it.
 */
class FrostflakeOpener(private val activity: Activity) {{
    private val vaults: File by lazy {{ File(activity.dataDir, "vaults").canonicalFile }}

    @JavascriptInterface
    fun open(path: String, mime: String): Boolean {{
        return try {{
            val source = File(path).canonicalFile
            if (!source.isFile || !source.path.startsWith(vaults.path + File.separator)) return false
            val folder = File(activity.cacheDir, "open").apply {{ mkdirs() }}
            val copy = File(folder, source.name)
            source.copyTo(copy, overwrite = true)
            val uri = FileProvider.getUriForFile(activity, activity.packageName + ".open", copy)
            startOnUiThread(uri, mime)
        }} catch (error: IOException) {{
            false
        }} catch (error: IllegalArgumentException) {{
            false
        }}
    }}

    /** Starts the chooser on the UI thread and waits for its outcome. */
    private fun startOnUiThread(uri: Uri, mime: String): Boolean {{
        val started = AtomicBoolean(false)
        val done = CountDownLatch(1)
        activity.runOnUiThread {{
            try {{
                val view = Intent(Intent.ACTION_VIEW)
                    .setDataAndType(uri, mime)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                if (activity.packageManager.queryIntentActivities(view, PackageManager.MATCH_DEFAULT_ONLY).isNotEmpty()) {{
                    activity.startActivity(Intent.createChooser(view, null))
                    started.set(true)
                }}
            }} catch (error: ActivityNotFoundException) {{
                started.set(false)
            }} finally {{
                done.countDown()
            }}
        }}
        return done.await(5, TimeUnit.SECONDS) && started.get()
    }}
}}
''')

source = activity.read_text()
if "FrostflakeOpener(this)" not in source:
    if "import android.webkit.WebView" not in source:
        source = source.replace("import android.os.Bundle", "import android.os.Bundle\nimport android.webkit.WebView", 1)
    if "import android.webkit.WebView" not in source:
        raise SystemExit("MainActivity.kt has no android.os.Bundle import to anchor WebView")
    bridge_line = '        webView.addJavascriptInterface(FrostflakeOpener(this), "FrostflakeOpener")'
    if re.search(r"super\.onWebViewCreate\(webView\)", source):
        # The capture script may have declared onWebViewCreate: add the bridge after its super call.
        source = re.sub(r"(super\.onWebViewCreate\(webView\)[^\n]*)", r"\1\n" + bridge_line, source, count=1)
    else:
        source = source.rstrip()
        if not source.endswith("}"):
            raise SystemExit("MainActivity.kt does not end with a class brace")
        source = source[:-1] + f'''
    override fun onWebViewCreate(webView: WebView) {{
        super.onWebViewCreate(webView)
{bridge_line}
    }}
}}
'''
    activity.write_text(source)
print(f"open target ready: {manifest}, {bridge}, and {activity}")
PY
