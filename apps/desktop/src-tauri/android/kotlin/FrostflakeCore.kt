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
    @JvmStatic private external fun claim(dataDir: String, id: String): Boolean
    @JvmStatic private external fun retry(dataDir: String, id: String, file: String): String?
    @JvmStatic private external fun drop(dataDir: String, id: String, file: String): Boolean

    /** A file the notebook did not take; the note of its capture is saved without it. */
    class Refused(val id: String, val file: String, val name: String, val problem: String)

    /** What happened to the waiting captures. `problem` is a code, then words. */
    class Collected(val saved: Int, val waiting: Int, val onScreen: Int, val problem: String?, val refused: List<Refused>)

    /** Moves waiting captures into the Inbox. Null when the core could not run: they keep waiting. */
    fun collect(context: Context): Collected? {
        if (!ready) return null
        return read(collect(context.dataDir.path) ?: return null)
    }

    /** Tries a refused file again, with everything else that waits. */
    fun retry(context: Context, refused: Refused): Collected? {
        if (!ready) return null
        return read(retry(context.dataDir.path, refused.id, refused.file) ?: return null)
    }

    /** Throws a refused file away, because the user said so. */
    fun discard(context: Context, refused: Refused): Boolean = ready && drop(context.dataDir.path, refused.id, refused.file)

    private fun read(json: String): Collected {
        val result = JSONObject(json)
        // The code only: the words can name a file.
        if (!result.isNull("problem")) {
            val code = result.getString("problem").substringBefore(':')
            Log.w("Frostflake", "capture waits: " + if (code.matches(Regex("[a-z_]+"))) code else "other")
        }
        val refused = result.getJSONArray("refused")
        return Collected(
            result.getJSONArray("saved").length(),
            result.getInt("waiting"),
            result.getInt("onScreen"),
            if (result.isNull("problem")) null else result.getString("problem"),
            (0 until refused.length()).map { refused.getJSONObject(it) }
                .map { Refused(it.getString("id"), it.getString("file"), it.getString("name"), it.getString("problem")) },
        )
    }

    /** While an entry is on screen nothing moves it. */
    fun setLive(id: String, value: Boolean) {
        if (ready) live(id, value)
    }

    /** Takes an entry back on screen; false when it is already in the Inbox. */
    fun claim(context: Context, id: String): Boolean = ready && claim(context.dataDir.path, id)
}
