package dev.frostflake.Frostflake

import android.content.Context
import android.util.Log
import org.json.JSONObject

/** The tasks widget's list (task_widget.rs). [problem] is a code. */
class TaskList(val today: String, val rows: List<Row>, val total: Int, val problem: String?) {
    /** [id] names the task for a tick; [due] is a day as YYYY-MM-DD, [time] as HH:MM or empty. */
    class Row(val id: Long, val title: String, val due: String, val time: String, val done: Boolean)
}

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
    @JvmStatic private external fun tasksShown(dataDir: String): String?
    @JvmStatic private external fun tasksRefresh(dataDir: String, today: String): String?
    @JvmStatic private external fun taskTick(dataDir: String, today: String, id: Long, done: Boolean): String?
    @JvmStatic private external fun remind(dataDir: String, now: String, look: Boolean): String?
    @JvmStatic private external fun taskAsk(dataDir: String, kind: String, id: Long)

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

    /** The tasks widget's list as it was last made. */
    fun shownTasks(context: Context): TaskList? = if (ready) tasks(tasksShown(context.dataDir.path)) else null

    /** Reads the notebook and makes the list for [today]. */
    fun refreshTasks(context: Context, today: String): TaskList? = if (ready) tasks(tasksRefresh(context.dataDir.path, today)) else null

    /** Ticks the task of a row or takes the tick back, through the app's own safe write; the list as it is then. */
    fun tickTask(context: Context, today: String, id: Long, done: Boolean): TaskList? =
        if (ready) tasks(taskTick(context.dataDir.path, today, id, done)) else null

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

    /** Remembers what the page is to open: `task`, `add`, `list`, or the `reminder` tapped. */
    fun askForTask(context: Context, kind: String, id: Long) {
        if (ready) taskAsk(context.dataDir.path, kind, id)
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

    private fun tasks(json: String?): TaskList? {
        val list = JSONObject(json ?: return null)
        val rows = list.getJSONArray("rows")
        return TaskList(
            list.getString("today"),
            (0 until rows.length()).map { rows.getJSONObject(it) }
                .map { TaskList.Row(it.getLong("id"), it.getString("title"), it.getString("due"), it.optString("time"), it.getBoolean("done")) },
            list.getInt("total"),
            if (list.isNull("problem")) null else list.getString("problem"),
        )
    }

    /** While an entry is on screen nothing moves it. */
    fun setLive(id: String, value: Boolean) {
        if (ready) live(id, value)
    }

    /** Takes an entry back on screen; false when it is already in the Inbox. */
    fun claim(context: Context, id: String): Boolean = ready && claim(context.dataDir.path, id)
}
