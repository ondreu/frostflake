#!/usr/bin/env bash
# Adds the Android share target to a generated Tauri project. Run after
# `tauri android init` (and before `tauri android build`); it is idempotent.
#
# The app receives ACTION_SEND text and dispatches a `pkm-share` event to the
# webview. apps/desktop/src/share.ts saves it through `save_shared_text` and
# opens the new note. Binary streams are not handled yet.
set -euo pipefail
root="${1:-apps/desktop/src-tauri/gen/android}"
manifest="$root/app/src/main/AndroidManifest.xml"
activity="$(find "$root/app/src/main" -name MainActivity.kt -print -quit)"
[[ -f "$manifest" && -n "$activity" ]] || { echo "Run tauri android init first (missing $manifest or MainActivity.kt)." >&2; exit 1; }

python3 - "$manifest" "$activity" <<'PY'
import re
import sys
from pathlib import Path

manifest, activity = map(Path, sys.argv[1:])
text = manifest.read_text()
if "android.intent.action.SEND" not in text:
    match = re.search(r'(<activity\b[^>]*android:name="[^"]*MainActivity"[^>]*>)', text)
    if not match:
        raise SystemExit("MainActivity activity entry not found in AndroidManifest.xml")
    intent = '''
            <intent-filter>
                <action android:name="android.intent.action.SEND" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="text/*" />
            </intent-filter>'''
    text = text[:match.end()] + intent + text[match.end():]
    manifest.write_text(text)

source = activity.read_text()
if "pkm-share" not in source:
    source = source.replace(
        "import android.os.Bundle",
        "import android.content.Intent\nimport android.os.Bundle\nimport android.webkit.WebView\nimport org.json.JSONObject",
    )
    methods = '''
    private var shareWebView: WebView? = null
    private var pendingShare: String? = null

    override fun onWebViewCreate(webView: WebView) {
        shareWebView = webView
        super.onWebViewCreate(webView)
        pendingShare?.let { deliverShare(it) }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        readShare(intent)
    }

    private fun readShare(intent: Intent?) {
        if (intent?.action != Intent.ACTION_SEND || intent.type?.startsWith("text/") != true) return
        val text = intent.getStringExtra(Intent.EXTRA_TEXT) ?: return
        if (text.isBlank()) return
        pendingShare = text
        deliverShare(text)
    }

    private fun deliverShare(text: String) {
        val webView = shareWebView ?: return
        pendingShare = null
        webView.post {
            webView.evaluateJavascript(
                "window.dispatchEvent(new CustomEvent('pkm-share',{detail:${JSONObject.quote(text)}}))",
                null,
            )
        }
    }
'''
    source = source.rstrip()
    if not source.endswith("}"):
        raise SystemExit("MainActivity.kt does not end with a class brace")
    # Tauri's template already has onCreate; call readShare from it rather
    # than declaring a second overload.
    if re.search(r"override fun onCreate\s*\(", source):
        source = re.sub(
            r"(override fun onCreate\([^)]*\)\s*\{[\s\S]*?super\.onCreate\([^)]*\))",
            r"\1\n        readShare(intent)",
            source,
            count=1,
        )
    else:
        methods += """\n    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        readShare(intent)
    }
"""
    source = source[:-1] + methods + "}\n"
    activity.write_text(source)
print(f"share target ready: {manifest} and {activity}")
PY
