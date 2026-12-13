#!/usr/bin/env bash
# Adds the Android share target to a generated Tauri project. Run after
# `tauri android init` (and before `tauri android build`); it is idempotent.
#
# The app receives ACTION_SEND text and dispatches a `pkm-share` event to the
# webview. apps/desktop/src/share.ts saves it through `save_shared_text` and
# opens the new note. ACTION_SEND / SEND_MULTIPLE with a stream arrive as
# `pkm-share-files`: the bridge reads each stream's bytes (at most 64 MiB,
# the import cap) and display name directly, and share.ts calls
# `save_shared_files`, which imports them like a paste and opens a note
# linking them.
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
                <action android:name="android.intent.action.SEND_MULTIPLE" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="text/*" />
                <data android:mimeType="image/*" />
                <data android:mimeType="application/pdf" />
                <data android:mimeType="audio/*" />
                <data android:mimeType="video/*" />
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
    private var pendingFiles: String? = null

    override fun onWebViewCreate(webView: WebView) {
        shareWebView = webView
        super.onWebViewCreate(webView)
        pendingShare?.let { deliverShare(it) }
        pendingFiles?.let { deliverFiles(it) }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        readShare(intent)
    }

    private fun readShare(intent: Intent?) {
        val action = intent?.action ?: return
        if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) return
        // A file share: read the stream(s) here, where the URI is readable,
        // and hand the webview base64 bytes plus display names. Over the
        // import cap the file is skipped by name in the payload, so the
        // share still lands and says what it could not take.
        val uris = sharedUris(intent)
        if (uris.isNotEmpty()) {
            val payload = readSharedFiles(uris)
            if (payload != null) {
                pendingFiles = payload
                deliverFiles(payload)
                return
            }
        }
        if (intent.type?.startsWith("text/") != true) return
        val text = intent.getStringExtra(Intent.EXTRA_TEXT) ?: return
        if (text.isBlank()) return
        pendingShare = text
        deliverShare(text)
    }

    private fun sharedUris(intent: Intent): List<android.net.Uri> {
        val single = intent.getParcelableExtra<android.net.Uri>(Intent.EXTRA_STREAM)
        if (single != null) return listOf(single)
        val many = intent.getParcelableArrayListExtra<android.net.Uri>(Intent.EXTRA_STREAM)
        return many ?: emptyList()
    }

    private fun readSharedFiles(uris: List<android.net.Uri>): String? {
        val files = org.json.JSONArray()
        for (uri in uris) {
            val name = displayName(uri) ?: uri.lastPathSegment ?: "shared file"
            val bytes = try {
                contentResolver.openInputStream(uri)?.use { input ->
                    val out = java.io.ByteArrayOutputStream()
                    val buffer = ByteArray(64 * 1024)
                    var total = 0
                    while (true) {
                        val read = input.read(buffer)
                        if (read < 0) break
                        total += read
                        if (total > 64 * 1024 * 1024) return@use null
                        out.write(buffer, 0, read)
                    }
                    out.toByteArray()
                }
            } catch (error: Exception) {
                null
            }
            val item = org.json.JSONObject()
            item.put("name", name)
            if (bytes == null) {
                item.put("skipped", "too_large")
            } else {
                item.put("bytesBase64", android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP))
            }
            files.put(item)
        }
        if (files.length() == 0) return null
        return files.toString()
    }

    private fun displayName(uri: android.net.Uri): String? {
        contentResolver.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val index = cursor.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME)
                if (index >= 0) return cursor.getString(index)
            }
        }
        return null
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

    private fun deliverFiles(payload: String) {
        val webView = shareWebView ?: return
        pendingFiles = null
        webView.post {
            webView.evaluateJavascript(
                "window.dispatchEvent(new CustomEvent('pkm-share-files',{detail:${JSONObject.quote(payload)}}))",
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
