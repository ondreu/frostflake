package dev.frostflake.Frostflake

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Intent
import android.os.Build
import android.webkit.WebView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.LifecycleOwner
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject

/**
 * `window.FrostflakeCapture` for the app's own page (apps/desktop/src/capture.ts):
 * a message listener, not a JavaScript interface, because pages embedded in a
 * note would get the latter too.
 */
object CaptureBridge {
    /** Where the photo being taken is awaited; gone when the process was killed under the camera. */
    private var waiting: JavaScriptReplyProxy? = null

    @JvmStatic
    fun attach(activity: Activity, webView: WebView) {
        // What was done in the app shows on the tasks widget once the app is out of sight.
        (activity as? LifecycleOwner)?.lifecycle?.addObserver(LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) TaskWidgetJob.soon(activity.applicationContext, 0)
        })
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
        val origins = setOf("http://tauri.localhost", "https://tauri.localhost")
        WebViewCompat.addWebMessageListener(webView, "FrostflakeCapture", origins) { _, message, _, mainFrame, reply ->
            if (mainFrame) answer(activity, JSONObject(message.data ?: "{}"), reply)
        }
    }

    private fun answer(activity: Activity, message: JSONObject, reply: JavaScriptReplyProxy) {
        when (message.optString("do")) {
            "photo" -> {
                photoTaken(null)
                waiting = reply
                activity.startActivity(Intent(activity, PhotoActivity::class.java))
            }
            "capture" -> {
                val action = if (message.optBoolean("photo")) CaptureActivity.ACTION_PHOTO else CaptureActivity.ACTION_CAPTURE
                activity.startActivity(CaptureActivity.intent(activity, action).putExtra(CaptureActivity.EXTRA_TEXT, message.optString("text")))
                reply.postMessage("""{"type":"capture"}""")
            }
            "voice" -> {
                // Without a choice in it, it only asks what is chosen.
                if (message.has("records")) CaptureWidget.setRecords(activity.applicationContext, message.optBoolean("records"))
                reply.postMessage(JSONObject().put("type", "voice").put("records", CaptureWidget.records(activity)).toString())
            }
            "widget" -> {
                val widget = if (message.optString("kind") == "tasks") TaskWidget::class.java else CaptureWidget::class.java
                val manager = activity.getSystemService(AppWidgetManager::class.java)
                val asked = Build.VERSION.SDK_INT >= 26 && manager.isRequestPinAppWidgetSupported &&
                    manager.requestPinAppWidget(ComponentName(activity, widget), null, null)
                reply.postMessage(JSONObject().put("type", "widget").put("asked", asked).toString())
            }
        }
    }

    /** Tells the page which entry holds its photo, or that there is none. False when no page waits. */
    fun photoTaken(id: String?): Boolean {
        val page = waiting ?: return false
        waiting = null
        page.postMessage(JSONObject().put("type", "photo").put("id", id ?: JSONObject.NULL).toString())
        return true
    }
}
