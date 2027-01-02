package dev.frostflake.Frostflake

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/** The kinds of widgets. [wish] is what the core calls its list (`Wish` in task_widget.rs); quick capture has none. */
enum class WidgetKind(val wish: String?, val provider: Class<out AppWidgetProvider>, val label: Int) {
    CAPTURE(null, CaptureWidget::class.java, R.string.frostflake_capture_name),
    TASKS("tasks", TaskWidget::class.java, R.string.frostflake_tasks_name),
    DAILY("daily", DailyWidget::class.java, R.string.frostflake_daily_name),
    NOTE("note", NoteWidget::class.java, R.string.frostflake_note_name),
    NOTES("notes", NotesWidget::class.java, R.string.frostflake_notes_name);

    fun placed(context: Context): IntArray =
        context.getSystemService(AppWidgetManager::class.java)?.getAppWidgetIds(ComponentName(context, provider)) ?: IntArray(0)

    companion object {
        /** Null for a number that is no widget of ours. */
        fun of(context: Context, id: Int): WidgetKind? = entries.firstOrNull { id in it.placed(context) }
    }
}

/**
 * What one widget was set up as. The values left alone are how the widgets were
 * before they could be set up. Kept by the widget's number, in the app's
 * private data, until the widget is taken off the home screen.
 */
data class WidgetSettings(
    /** A notebook by its id; empty for the one opened last. */
    val vault: String = "",
    val show: String = "today",
    /** The tag or folder to show. */
    val of: String = "",
    val group: String = "none",
    val done: Boolean = false,
    val path: String = "",
    val paths: List<Chosen> = emptyList(),
    /** Where a capture goes: `inbox` or `daily`. */
    val place: String = "inbox",
    val theme: String = "system",
    /** Of the background, in percent. */
    val opacity: Int = 100,
    val text: Int = TEXT,
) {
    /** A note, with what it was called when it was chosen, for the setup only. */
    data class Chosen(val path: String, val name: String, val icon: String, val color: String)

    /** What the core makes the widget's list from. */
    fun wish(kind: WidgetKind): JSONObject = JSONObject().put("kind", kind.wish).put("vault", vault).put("show", show).put("of", of)
        .put("group", group).put("done", done).put("path", path).put("paths", JSONArray(paths.map { it.path }))

    private fun json(): JSONObject = wish(WidgetKind.TASKS).put("place", place).put("theme", theme).put("opacity", opacity).put("text", text)
        .put("paths", JSONArray(paths.map { JSONObject().put("path", it.path).put("name", it.name).put("icon", it.icon).put("color", it.color) }))

    /** For a screen that Android takes away and brings back. */
    fun text() = json().toString()

    fun save(context: Context, id: Int) = store(context).edit().putString(id.toString(), text()).apply()

    companion object {
        const val TEXT = 15
        val TEXTS = listOf(13, 15, 17, 20)

        private fun store(context: Context) = context.getSharedPreferences("widgets", Context.MODE_PRIVATE)

        /** Null for a widget nobody set up. */
        fun read(context: Context, id: Int): WidgetSettings? = try {
            store(context).getString(id.toString(), null)?.let { of(it) }
        } catch (error: Exception) {
            null
        }

        fun of(text: String): WidgetSettings {
            val json = JSONObject(text)
            val paths = json.optJSONArray("paths") ?: JSONArray()
            return WidgetSettings(
                json.optString("vault"), json.optString("show", "today"), json.optString("of"), json.optString("group", "none"),
                json.optBoolean("done"), json.optString("path"),
                (0 until paths.length()).map { paths.getJSONObject(it) }
                    .map { Chosen(it.getString("path"), it.optString("name"), it.optString("icon"), it.optString("color")) },
                json.optString("place", "inbox"), json.optString("theme", "system"),
                json.optInt("opacity", 100).coerceIn(0, 100), json.optInt("text", TEXT),
            )
        }

        /** The start for a kind: a note shows its ticked boxes, as the app does. */
        fun start(kind: WidgetKind) = WidgetSettings(done = kind == WidgetKind.NOTE || kind == WidgetKind.DAILY)

        fun forget(context: Context, ids: IntArray) {
            val edit = store(context).edit()
            for (id in ids) edit.remove(id.toString())
            edit.apply()
        }
    }
}

/** A list on the home screen and the widgets that show it: all task widgets nobody set up share one. */
class Placed(val key: String, val kind: WidgetKind, val settings: WidgetSettings, val ids: List<Int>) {
    companion object {
        /** The key of the shared list; `SHARED` in task_widget.rs. */
        const val SHARED = "tasks"

        fun all(context: Context): List<Placed> = WidgetKind.entries.filter { it.wish != null }.flatMap { kind ->
            kind.placed(context).map { Triple(key(context, kind, it), it, WidgetSettings.read(context, it) ?: WidgetSettings.start(kind)) }
                .groupBy { it.first }.map { (key, same) -> Placed(key, kind, same[0].third, same.map { it.second }) }
        }

        private fun key(context: Context, kind: WidgetKind, id: Int) =
            if (kind == WidgetKind.TASKS && WidgetSettings.read(context, id) == null) SHARED else id.toString()

        fun any(context: Context) = WidgetKind.entries.any { it.wish != null && it.placed(context).isNotEmpty() }
    }
}

/** What a widget shows (`List` in task_widget.rs). [problem] is a code. */
class WidgetList(val today: String, val title: String, val icon: String, val color: String, val rows: List<Row>, val total: Int, val problem: String?) {
    /** [id] names the row for a tap; [word] is a group the phone has words for; [due] is a day as YYYY-MM-DD, [time] as HH:MM or empty. */
    class Row(
        val id: Long, val kind: String, val title: String, val word: String, val due: String, val time: String, val done: Boolean,
        val level: Int, val icon: String, val color: String,
    )

    companion object {
        fun of(list: JSONObject): WidgetList {
            val rows = list.getJSONArray("rows")
            return WidgetList(
                list.getString("today"), list.optString("title"), list.optString("icon"), list.optString("color"),
                (0 until rows.length()).map { rows.getJSONObject(it) }.map {
                    Row(
                        it.getLong("id"), it.optString("kind").ifEmpty { "task" }, it.getString("title"), it.optString("word"), it.optString("due"),
                        it.optString("time"), it.getBoolean("done"), it.optInt("level"), it.optString("icon"), it.optString("color"),
                    )
                },
                list.getInt("total"),
                if (list.isNull("problem")) null else list.getString("problem"),
            )
        }
    }
}
