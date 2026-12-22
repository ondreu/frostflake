package cz.frostflake.desktop

import android.content.Context
import android.util.Log
import org.json.JSONObject

/** The app's Rust core, for screens that run without the app's own page (captures.rs). */
object FrostflakeCore {
    private val ready: Boolean by lazy {
        try {
            System.loadLibrary("pkm_desktop_lib")
            true
        } catch (error: UnsatisfiedLinkError) {
            Log.e("Frostflake", "The core did not load", error)
            false
        }
    }

    @JvmStatic private external fun collect(dataDir: String): String?
    @JvmStatic private external fun live(id: String, live: Boolean)

    /** What happened to the waiting captures. `problem` is a code, then words. */
    class Collected(val saved: Int, val waiting: Int, val onScreen: Int, val problem: String?)

    /** Moves waiting captures into the Inbox. Null when the core could not run: they keep waiting. */
    fun collect(context: Context): Collected? {
        if (!ready) return null
        val json = collect(context.dataDir.path) ?: return null
        val result = JSONObject(json)
        // The code only: the words can name a file.
        if (!result.isNull("problem")) {
            val code = result.getString("problem").substringBefore(':')
            Log.w("Frostflake", "capture waits: " + if (code.matches(Regex("[a-z_]+"))) code else "other")
        }
        return Collected(
            result.getJSONArray("saved").length(),
            result.getInt("waiting"),
            result.getInt("onScreen"),
            if (result.isNull("problem")) null else result.getString("problem"),
        )
    }

    /** While an entry is on screen nothing moves it. */
    fun setLive(id: String, value: Boolean) {
        if (ready) live(id, value)
    }
}
