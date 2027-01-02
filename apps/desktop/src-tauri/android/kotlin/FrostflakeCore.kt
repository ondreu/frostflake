package dev.frostflake.Frostflake

import android.content.Context
import android.util.Log
import org.json.JSONObject

/** The app's Rust core, for screens that run without the app's own page (captures.rs, task_widget.rs, reminders.rs, background_sync.rs). */
object FrostflakeCore {
    private val loaded: Boolean by lazy {
        try {
            System.loadLibrary("pkm_desktop_lib")
            true
        } catch (error: UnsatisfiedLinkError) {
            Log.e("Frostflake", "The core did not load", error)
            false
        }
    }

    /** The core opens no notebook in the shared storage before it is told that it may (shared_files.rs). */
    private val ready: Boolean get() = loaded && try { files(SharedFiles.allowed()); true } catch (_: UnsatisfiedLinkError) { false }

    /** Tells the core again whether it may work in the phone's own folders. */
    fun tellFiles() { ready }

    @JvmStatic private external fun files(allowed: Boolean)
    @JvmStatic private external fun collect(dataDir: String): String?
    @JvmStatic private external fun live(id: String, live: Boolean)
    @JvmStatic private external fun claim(dataDir: String, id: String): Boolean
    @JvmStatic private external fun retry(dataDir: String, id: String, file: String): String?
    @JvmStatic private external fun drop(dataDir: String, id: String, file: String): Boolean
    @JvmStatic private external fun widgetShown(dataDir: String, key: String): String?
    @JvmStatic private external fun widgetsRefresh(dataDir: String, today: String, wishes: String): String?
    @JvmStatic private external fun widgetPreview(dataDir: String, today: String, wish: String): String?
    @JvmStatic private external fun widgetChoices(dataDir: String, vault: String, kind: String, words: String): String?
    @JvmStatic private external fun widgetTick(dataDir: String, today: String, key: String, id: Long, done: Boolean): String?
    @JvmStatic private external fun remind(dataDir: String, now: String, look: Boolean): String?
    @JvmStatic private external fun widgetAsk(dataDir: String, key: String, kind: String, id: Long)

    @JvmStatic private external fun syncWanted(dataDir: String): Boolean
    @JvmStatic private external fun syncStart(context: Context, dataDir: String, network: Boolean, wifi: Boolean, charging: Boolean): Boolean
    @JvmStatic private external fun syncPause(dataDir: String, pause: Boolean)
    @JvmStatic private external fun syncNext(seen: Long): String?
    /** What [SyncService] calls, in its own process. They do nothing before [syncStart]. */
    @JvmStatic external fun syncPhone(network: Boolean, wifi: Boolean, charging: Boolean): Boolean
    @JvmStatic external fun syncSettings()
    @JvmStatic external fun syncVisit()
    @JvmStatic external fun syncEnd()
    @JvmStatic external fun syncStop()
    @JvmStatic private external fun syncInSight(sight: Boolean)

    /** A file the notebook did not take; the note of its capture is saved without it. */
    class Refused(val id: String, val file: String, val name: String, val problem: String)

    /** What happened to the waiting captures. `problem` is a code, then words. */
    class Collected(val saved: Int, val waiting: Int, val onScreen: Int, val problem: String?, val refused: List<Refused>, val noDay: Boolean)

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
            result.optBoolean("noDay"),
        )
    }

    /** The list of a widget as it was last made. */
    fun shown(context: Context, key: String): WidgetList? = if (ready) list(widgetShown(context.dataDir.path, key)) else null

    /** Reads the notebooks and makes the lists of all widgets for [today]: what each is set up to show, by its key. */
    fun refresh(context: Context, today: String, wishes: Map<String, JSONObject>): Map<String, WidgetList> {
        if (!ready) return emptyMap()
        val lists = JSONObject(widgetsRefresh(context.dataDir.path, today, JSONObject(wishes).toString()) ?: return emptyMap())
        return wishes.keys.filter { lists.has(it) }.associateWith { WidgetList.of(lists.getJSONObject(it)) }
    }

    /** What a widget would show; nothing is kept of it. */
    fun preview(context: Context, today: String, wish: JSONObject): WidgetList? =
        if (ready) list(widgetPreview(context.dataDir.path, today, wish.toString())) else null

    /** What there is to choose in a notebook: `notes` with these [words], or the `places` tasks are in. */
    fun choices(context: Context, vault: String, kind: String, words: String): JSONObject? =
        if (ready) widgetChoices(context.dataDir.path, vault, kind, words)?.let { JSONObject(it) } else null

    /** Ticks the box of a row or takes the tick back, through the app's own safe write; the list as it is then. */
    fun tick(context: Context, today: String, key: String, id: Long, done: Boolean): WidgetList? =
        if (ready) list(widgetTick(context.dataDir.path, today, key, id, done)) else null

    private fun list(json: String?): WidgetList? = json?.let { WidgetList.of(JSONObject(it)) }

    /** The reminders due at [now], which count as shown from then on; with [look] only when the next one is (reminders.rs). */
    fun remind(context: Context, now: String, look: Boolean): Reminders.Due? {
        if (!ready) return null
        val due = JSONObject(remind(context.dataDir.path, now, look) ?: return null)
        val notices = due.getJSONArray("notices")
        return Reminders.Due(
            (0 until notices.length()).map { notices.getJSONObject(it) }
                .map { Reminders.Notice(it.getLong("id"), it.getString("title"), it.getString("body")) },
            if (due.isNull("next")) null else due.getString("next"),
            due.getBoolean("retry"),
        )
    }

    /** Remembers what the page is to open: `task`, `add`, `list`, `note`, `daily`, or the `reminder` tapped. */
    fun ask(context: Context, key: String, kind: String, id: Long) {
        if (ready) widgetAsk(context.dataDir.path, key, kind, id)
    }

    /** Whether the user wants sync while the app is closed. */
    fun syncWanted(context: Context): Boolean = ready && syncWanted(context.dataDir.path)

    fun syncStart(context: Context, network: Boolean, wifi: Boolean, charging: Boolean): Boolean =
        ready && syncStart(context.applicationContext, context.dataDir.path, network, wifi, charging)

    fun syncPause(context: Context, pause: Boolean) = syncPause(context.dataDir.path, pause)

    /** The state as soon as it is another than version [seen]. */
    fun syncNews(seen: Long): SyncService.Shown? {
        val news = JSONObject(syncNext(seen) ?: return null)
        val shown = news.getJSONObject("shown")
        return SyncService.Shown(
            news.getLong("version"), shown.getString("state"),
            if (shown.isNull("last")) null else shown.getLong("last"), shown.getInt("failed"),
        )
    }

    /** The app came into sight, or went. */
    fun inSight(sight: Boolean) {
        if (ready) syncInSight(sight)
    }

    /** While an entry is on screen nothing moves it. */
    fun setLive(id: String, value: Boolean) {
        if (ready) live(id, value)
    }

    /** Takes an entry back on screen; false when it is already in the Inbox. */
    fun claim(context: Context, id: String): Boolean = ready && claim(context.dataDir.path, id)
}
