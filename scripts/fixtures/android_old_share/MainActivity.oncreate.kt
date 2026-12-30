package dev.frostflake.Frostflake

import android.content.Intent
import android.os.Bundle
import android.webkit.WebView
import org.json.JSONObject
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
        readShare(intent)
  }

    private var shareWebView: WebView? = null
    private var pendingShare: String? = null
    private var pendingFiles: String? = null

    override fun onWebViewCreate(webView: WebView) {
        shareWebView = webView
        super.onWebViewCreate(webView)
        webView.addJavascriptInterface(FrostflakeOpener(this), "FrostflakeOpener")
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
}
