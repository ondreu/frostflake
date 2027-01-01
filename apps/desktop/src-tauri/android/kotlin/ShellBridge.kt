package dev.frostflake.Frostflake

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.view.HapticFeedbackConstants
import android.view.View
import android.view.WindowManager
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.util.concurrent.Executors
import org.json.JSONObject

/**
 * `window.FrostflakeShell` for the app's own page (apps/desktop/src/phone-shell.ts).
 *
 * The window runs from edge to edge, so the page is told what of it the
 * status bar, the gesture bar and the keyboard cover, and lays itself out
 * around them. The keyboard's height is sent once, when it starts to move and
 * with the time it will take, so the page can move along with it. Joining a
 * device asks here for the local network and keeps the screen on.
 */
object ShellBridge {
    private const val LOCAL_NETWORK = "android.permission.ACCESS_LOCAL_NETWORK"
    private var page: JavaScriptReplyProxy? = null
    private var bars = Insets.NONE
    private var keyboard = 0
    private var moving = false

    private var asking: ActivityResultLauncher<String>? = null

    /** From Android 17 on, reaching another device on the same Wi-Fi needs the user's word. */
    private fun allowNetwork(activity: Activity, answered: (Boolean) -> Unit) {
        if (Build.VERSION.SDK_INT < 37 || activity.checkSelfPermission(LOCAL_NETWORK) == PackageManager.PERMISSION_GRANTED) {
            answered(true)
            return
        }
        val registry = (activity as ComponentActivity).activityResultRegistry
        asking?.unregister()
        asking = registry.register("frostflake-network", ActivityResultContracts.RequestPermission()) { granted ->
            asking?.unregister()
            asking = null
            answered(granted)
        }.also { it.launch(LOCAL_NETWORK) }
    }

    private var telling: ActivityResultLauncher<String>? = null

    /** From Android 13 on, notifications need the user's word. */
    private fun allowReminders(activity: Activity, answered: (Boolean) -> Unit) {
        if (Build.VERSION.SDK_INT < 33 || Reminders.allowed(activity)) {
            answered(Reminders.allowed(activity))
            return
        }
        val registry = (activity as ComponentActivity).activityResultRegistry
        telling?.unregister()
        telling = registry.register("frostflake-reminders", ActivityResultContracts.RequestPermission()) {
            telling?.unregister()
            telling = null
            answered(Reminders.allowed(activity))
        }.also { it.launch(android.Manifest.permission.POST_NOTIFICATIONS) }
    }

    /** The system's own switch for alarms to the minute. */
    private fun allowExact(activity: Activity) {
        if (Build.VERSION.SDK_INT < 31) return
        try {
            activity.startActivity(Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:${activity.packageName}")))
        } catch (_: ActivityNotFoundException) {
            // This phone has no such switch.
        }
    }

    private var choosing: ActivityResultLauncher<Uri?>? = null

    /** The system's folder dialog, for the daily backups. An empty answer: none was chosen. */
    private fun chooseFolder(activity: Activity, answered: (String) -> Unit) {
        val registry = (activity as ComponentActivity).activityResultRegistry
        choosing?.unregister()
        choosing = registry.register("frostflake-folder", ActivityResultContracts.OpenDocumentTree()) { folder ->
            choosing?.unregister()
            choosing = null
            answered(if (folder == null) "" else try {
                BackupFolder.keep(activity, folder)
                folder.toString()
            } catch (_: SecurityException) {
                ""
            })
        }
        try {
            choosing?.launch(null)
        } catch (_: ActivityNotFoundException) {
            answered("")
        }
    }

    private var opening: ActivityResultLauncher<Uri?>? = null

    /** A folder of the phone to open as a notebook where it is, once the app may work in it. */
    private fun chooseVault(activity: Activity, tell: (JSONObject) -> Unit) {
        fun said(path: String? = null, problem: String? = null) = tell(JSONObject().put("vault", JSONObject().put("path", path).put("problem", problem)))
        SharedFiles.allow(activity) { allowed ->
            FrostflakeCore.tellFiles()
            if (!allowed) return@allow said(problem = "refused")
            val registry = (activity as ComponentActivity).activityResultRegistry
            opening?.unregister()
            opening = registry.register("frostflake-vault", ActivityResultContracts.OpenDocumentTree()) { folder ->
                opening?.unregister()
                opening = null
                if (folder == null) said() else SharedFiles.path(folder)?.let { said(path = it) } ?: said(problem = "elsewhere")
            }
            try {
                opening?.launch(null)
            } catch (_: ActivityNotFoundException) {
                said(problem = "elsewhere")
            }
        }
    }

    private var importing: ActivityResultLauncher<*>? = null
    private val copying = Executors.newSingleThreadExecutor()
    private var started = false

    /** The system's dialog for notes to import, and the copy of them the import reads (ImportSource.kt). */
    private fun chooseImport(activity: Activity, folder: Boolean, tell: (JSONObject) -> Unit) {
        val registry = (activity as ComponentActivity).activityResultRegistry
        importing?.unregister()
        fun chosen(from: Uri?) {
            importing?.unregister()
            importing = null
            if (from == null) return tell(JSONObject().put("imported", JSONObject()))
            var last = 0L
            copying.execute {
                val copy = ImportSource.copy(activity.applicationContext, from, folder) { files ->
                    val now = System.currentTimeMillis()
                    if (now - last > 200) {
                        last = now
                        activity.runOnUiThread { tell(JSONObject().put("importing", files)) }
                    }
                }
                activity.runOnUiThread { tell(JSONObject().put("imported", copy)) }
            }
        }
        try {
            if (folder) {
                importing = registry.register("frostflake-import", ActivityResultContracts.OpenDocumentTree(), ::chosen).also { it.launch(null) }
            } else {
                // Some file apps do not know a ZIP by its kind and would hide it.
                importing = registry.register("frostflake-import", ActivityResultContracts.OpenDocument(), ::chosen).also { it.launch(arrayOf("*/*")) }
            }
        } catch (_: ActivityNotFoundException) {
            chosen(null)
        }
    }

    @JvmStatic
    fun attach(activity: Activity, webView: WebView) {
        val content = activity.findViewById<View>(android.R.id.content)
        val density = activity.resources.displayMetrics.density
        val talks = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
        fun tell(ms: Long) {
            page?.postMessage(JSONObject().put("top", bars.top / density).put("bottom", bars.bottom / density)
                .put("keyboard", keyboard / density).put("ms", ms).toString())
        }

        page = null
        // What an import left behind when the app was closed in the middle of it.
        if (!started) copying.execute { ImportSource.clear(activity.applicationContext) }
        started = true
        FrostflakeCore.tellFiles()
        // Android forgets the alarm when the app is stopped by force.
        Reminders.arm(activity)
        SyncService.watch(activity)
        if (talks) {
            val origins = setOf("http://tauri.localhost", "https://tauri.localhost")
            WebViewCompat.addWebMessageListener(webView, "FrostflakeShell", origins) { _, message, _, mainFrame, reply ->
                if (mainFrame) when (val what = JSONObject(message.data ?: "{}").optString("do")) {
                    "watch" -> { page = reply; tell(0) }
                    "tick" -> webView.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                    // As Android itself does with Back on the first screen: the app goes, its unsaved work stays alive.
                    "leave" -> activity.moveTaskToBack(true)
                    "network" -> allowNetwork(activity) { reply.postMessage(JSONObject().put("network", it).toString()) }
                    // The choices changed: the alarm follows them. Asked for when they are switched on.
                    "reminders" -> { Reminders.arm(activity); reply.postMessage(JSONObject().put("reminders", Reminders.allowed(activity)).toString()) }
                    "allow-reminders" -> allowReminders(activity) { reply.postMessage(JSONObject().put("remindersAsked", it).toString()) }
                    "exact" -> reply.postMessage(JSONObject().put("exact", Reminders.exact(activity)).toString())
                    "allow-exact" -> { allowExact(activity); reply.postMessage(JSONObject().put("exact", Reminders.exact(activity)).toString()) }
                    // What was chosen for sync with the app closed has changed.
                    "background-sync" -> SyncService.update(activity)
                    "try-reminder" -> Reminders.sample(activity)
                    "folder" -> chooseFolder(activity) { reply.postMessage(JSONObject().put("folder", it).toString()) }
                    "vault" -> chooseVault(activity) { reply.postMessage(it.toString()) }
                    "files" -> reply.postMessage(JSONObject().put("files", SharedFiles.allowed()).toString())
                    "import-folder", "import-zip" -> chooseImport(activity, what == "import-folder") { reply.postMessage(it.toString()) }
                    "stop-import" -> ImportSource.stop()
                    "import-over" -> copying.execute { ImportSource.clear(activity.applicationContext) }
                    "awake" -> activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                    "asleep" -> activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                }
            }
        }

        ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
            bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            keyboard = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
            // A WebView that cannot be told keeps clear of it all.
            if (talks) view.setPadding(bars.left, 0, bars.right, 0)
            else view.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, keyboard))
            if (!moving) tell(0)
            // The WebView would make room for the keyboard a second time.
            WindowInsetsCompat.CONSUMED
        }
        ViewCompat.setWindowInsetsAnimationCallback(content, object : WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_STOP) {
            private fun isKeyboard(animation: WindowInsetsAnimationCompat) = animation.typeMask and WindowInsetsCompat.Type.ime() != 0

            override fun onPrepare(animation: WindowInsetsAnimationCompat) {
                if (isKeyboard(animation)) moving = true
            }

            // By now the insets above are those at the end of the way.
            override fun onStart(animation: WindowInsetsAnimationCompat, bounds: WindowInsetsAnimationCompat.BoundsCompat): WindowInsetsAnimationCompat.BoundsCompat {
                if (isKeyboard(animation)) tell(animation.durationMillis)
                return bounds
            }

            override fun onProgress(insets: WindowInsetsCompat, running: List<WindowInsetsAnimationCompat>) = insets

            override fun onEnd(animation: WindowInsetsAnimationCompat) {
                if (!isKeyboard(animation)) return
                moving = false
                tell(0)
            }
        })
        ViewCompat.requestApplyInsets(content)
    }
}
