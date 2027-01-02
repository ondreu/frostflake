package dev.frostflake.Frostflake

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.text.Layout
import android.text.SpannableString
import android.text.Spanned
import android.text.StaticLayout
import android.text.TextPaint
import android.text.style.StrikethroughSpan
import android.util.TypedValue
import android.view.View
import android.widget.RemoteViews
import dev.frostflake.Frostflake.WidgetLook.Role

/**
 * Draws one widget: what the core says it shows (task_widget.rs), in the look
 * it was set up with and as much as has room. A tap hands on only which row it
 * was, by its number.
 */
class WidgetDraw(private val context: Context, private val id: Int, private val key: String, private val kind: WidgetKind, private val settings: WidgetSettings) {
    private val look = WidgetLook(context, settings)
    private val scale = context.resources.configuration.fontScale
    private val density = context.resources.displayMetrics.density

    /** Upright a widget is as high as its largest height and as wide as its smallest width; on its side the other way round. */
    fun update(manager: AppWidgetManager, list: WidgetList?) {
        val options = manager.getAppWidgetOptions(id)
        fun size(name: String) = options.getInt(name)
        val upright = draw(list, size(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH), size(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT), true)
        val sideways = draw(list, size(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH), size(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT), false)
        manager.updateAppWidget(id, RemoteViews(sideways, upright))
    }

    /** [width] and [height] in dp; 0 while the home screen has not said. */
    fun draw(list: WidgetList?, width: Int, height: Int, upright: Boolean): RemoteViews = when {
        kind == WidgetKind.CAPTURE -> capture(width, height, upright)
        kind == WidgetKind.NOTES -> notes(list, if (width > 0) width else 250, if (height > 0) height else 64)
        else -> rows(list, if (width > 0) width else 250, if (height > 0) height else 180)
    }

    private fun capture(width: Int, height: Int, upright: Boolean): RemoteViews {
        // From here on there is room for words; one cell is narrower on every launcher.
        val wide = width >= 120
        val views = of(if (wide) R.layout.frostflake_capture_widget_wide else R.layout.frostflake_capture_widget)
        if (wide) look.words(views, R.id.widget_prompt, settings.text, Role.MUTED)
        look.picture(views, if (wide) R.id.widget_write else R.id.widget_text, Role.ACCENT)
        look.picture(views, R.id.widget_photo, Role.ACCENT)
        // One row high it is a bar with room around it, and not a whole cell of colour.
        if (isCaptureLow(height, upright)) pad(views, if (wide) around(height) else if (height >= 100) 8 else 4)
        views.setOnClickPendingIntent(R.id.widget_text, capture(CaptureActivity.ACTION_CAPTURE, settings.place))
        views.setOnClickPendingIntent(R.id.widget_photo, capture(CaptureActivity.ACTION_PHOTO, settings.place))
        return views
    }

    /** Tasks or a note: a bar with a title, then row under row. */
    private fun rows(list: WidgetList?, width: Int, height: Int): RemoteViews {
        val low = isLow(height)
        val views = of(if (low) R.layout.frostflake_tasks_widget_low else R.layout.frostflake_tasks_widget)
        if (low) pad(views, around(height)) else bar(views, list)
        views.setViewVisibility(R.id.tasks_add, if (kind == WidgetKind.NOTE) View.GONE else View.VISIBLE)
        look.picture(views, R.id.tasks_add, Role.ACCENT)
        if (kind == WidgetKind.DAILY) views.setContentDescription(R.id.tasks_add, context.getString(R.string.frostflake_daily_add))
        views.setOnClickPendingIntent(R.id.tasks_add, if (kind == WidgetKind.DAILY) capture(CaptureActivity.ACTION_CAPTURE, "daily") else open("add", 0))
        views.removeAllViews(R.id.tasks_rows)
        val rows = list?.rows.orEmpty()
        val message = message(list)
        if (message != null && (!low || rows.isEmpty())) views.addView(R.id.tasks_rows, line(message, list?.problem))
        if (list == null || rows.isEmpty()) return views
        if (low) {
            // The first of them, and how many more there are.
            val at = rows.indexOfFirst { it.kind != "group" }
            views.addView(R.id.tasks_rows, row(rows[at], list.today, 1, true))
            if (list.total > 1) {
                views.setViewVisibility(R.id.tasks_more, View.VISIBLE)
                views.setTextViewText(R.id.tasks_more, context.getString(R.string.frostflake_tasks_more, list.total - 1))
                look.words(views, R.id.tasks_more, look.small, Role.MUTED)
            }
            return views
        }
        val room = height - BAR_DP - EDGE_DP - if (message != null) ROW_DP else 0
        val short = isShort(room)
        val fitting = if (short) rows.filter { it.kind != "group" } else rows
        val lines = if (short) 1 else linesInRow(look.text, scale)
        val fit = fit(room, fitting.map { RowSize(high(it, width, short), it.kind != "group") }, list.total, ROW_DP)
        for (row in fitting.take(fit.rows)) views.addView(R.id.tasks_rows, row(row, list.today, lines, short))
        if (fit.more > 0) views.addView(R.id.tasks_rows, line(context.getString(R.string.frostflake_tasks_more, fit.more), null))
        return views
    }

    private fun bar(views: RemoteViews, list: WidgetList?) {
        val title = when (kind) {
            WidgetKind.DAILY -> list?.today?.takeIf { it.isNotEmpty() }?.let { dayTitle(it) } ?: context.getString(R.string.frostflake_daily_name)
            WidgetKind.NOTE -> list?.title?.takeIf { it.isNotEmpty() } ?: context.getString(R.string.frostflake_note_name)
            // A tag and a folder are the notebook's own words, and go with it.
            else -> if (list?.problem in AWAY) context.getString(R.string.frostflake_tasks_name) else when (settings.show) {
                "week" -> context.getString(R.string.frostflake_show_week)
                "open" -> context.getString(R.string.frostflake_show_open)
                "tag" -> "#${settings.of}"
                "folder" -> settings.of.substringAfterLast('/')
                else -> context.getString(R.string.frostflake_tasks_title)
            }
        }
        views.setTextViewText(R.id.tasks_title, title)
        look.words(views, R.id.tasks_title, look.small, Role.MUTED)
        views.setOnClickPendingIntent(R.id.tasks_title, whole(list?.problem))
        if (list != null && list.icon.isNotEmpty()) {
            views.setViewVisibility(R.id.tasks_icon, View.VISIBLE)
            look.icon(views, R.id.tasks_icon, list.icon, list.color)
            views.setViewPadding(R.id.tasks_title, px(8), 0, px(8), 0)
        }
    }

    /** What is said in place of a list, or above it. Just placed, no list was made yet: nothing is said until there is one. */
    private fun message(list: WidgetList?): String? {
        val tasks = kind == WidgetKind.TASKS
        val words = when (list?.problem) {
            null -> if (list == null) notRead(tasks) else if (list.rows.isNotEmpty() || list.today.isEmpty()) return null else when {
                !tasks -> R.string.frostflake_widget_note_empty
                settings.show == "today" -> R.string.frostflake_tasks_none
                settings.show == "week" -> R.string.frostflake_tasks_none_week
                else -> R.string.frostflake_tasks_none_open
            }
            "no_vault" -> if (tasks) R.string.frostflake_tasks_no_notebook else R.string.frostflake_widget_no_notebook
            "vault_gone" -> R.string.frostflake_widget_vault_gone
            "vault_away" -> R.string.frostflake_widget_vault_away
            "note_gone" -> R.string.frostflake_widget_note_gone
            "not_set" -> R.string.frostflake_widget_not_set
            "no_day" -> R.string.frostflake_daily_none
            "task_changed" -> R.string.frostflake_tasks_changed
            "read_only", "not_written" -> R.string.frostflake_tasks_not_ticked
            else -> notRead(tasks)
        }
        return context.getString(words)
    }

    private fun notRead(tasks: Boolean) = if (tasks) R.string.frostflake_tasks_not_read else R.string.frostflake_widget_note_not_read

    /** How high a row will be, in dp. The words of a note take the lines they need. */
    private fun high(row: WidgetList.Row, width: Int, short: Boolean): Int = when (row.kind) {
        "group" -> GROUP_DP
        "task", "check" -> ROW_DP
        else -> {
            val paint = TextPaint().apply {
                textSize = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, look.text.toFloat(), context.resources.displayMetrics)
                isFakeBoldText = row.kind == "heading"
            }
            val most = if (short) 1 else if (row.kind == "heading") 2 else 4
            val words = StaticLayout.Builder.obtain(row.title, 0, row.title.length, paint, maxOf(1, px(width - 32 - indent(row))))
                .setBreakStrategy(Layout.BREAK_STRATEGY_HIGH_QUALITY).setMaxLines(most).build()
            val lines = minOf(words.lineCount, most)
            Math.ceil((words.getLineBottom(lines - 1) / density).toDouble()).toInt() + 8
        }
    }

    private fun indent(row: WidgetList.Row) = if (row.kind == "heading") 0 else 16 * minOf(row.level, 4)

    private fun row(row: WidgetList.Row, today: String, lines: Int, short: Boolean): RemoteViews {
        when (row.kind) {
            "task", "check" -> Unit
            "group" -> return of(R.layout.frostflake_widget_group).also {
                it.setTextViewText(R.id.group_title, row.title.ifEmpty { GROUPS[row.word]?.let(context::getString) ?: row.word })
                look.words(it, R.id.group_title, look.small, Role.MUTED)
            }
            else -> return of(if (row.kind == "heading") R.layout.frostflake_widget_heading else R.layout.frostflake_widget_text).also {
                it.setTextViewText(R.id.note_words, said(row))
                look.words(it, R.id.note_words, look.text, if (row.done) Role.MUTED else Role.TEXT, Role.TEXT)
                it.setViewPadding(R.id.note_words, px(16 + indent(row)), px(4), px(16), px(4))
                if (short) it.setInt(R.id.note_words, "setMaxLines", 1)
                it.setOnClickPendingIntent(R.id.note_words, open("note", 0))
            }
        }
        val views = of(R.layout.frostflake_tasks_widget_row)
        look.box(views, R.id.task_box, row.done)
        views.setContentDescription(R.id.task_box, context.getString(if (row.done) R.string.frostflake_tasks_untick else R.string.frostflake_tasks_tick, row.title))
        views.setOnClickPendingIntent(R.id.task_box, tick(row.id, !row.done))
        views.setTextViewText(R.id.task_title, said(row))
        look.words(views, R.id.task_title, look.text, if (row.done) Role.MUTED else Role.TEXT, Role.TEXT)
        if (lines != 2) views.setInt(R.id.task_title, "setMaxLines", lines)
        if (indent(row) > 0) views.setViewPadding(R.id.task_row, px(indent(row)), 0, 0, 0)
        val due = dueOn(row.due, today)
        val (words, late) = when (due) {
            is Due.None -> "" to false
            is Due.Today -> row.time to false
            is Due.Yesterday -> context.getString(R.string.frostflake_tasks_yesterday) to true
            is Due.Tomorrow -> context.getString(R.string.frostflake_tasks_tomorrow) to false
            is Due.Day -> due.label to due.late
        }
        // What is late is red; what is done is not late any more. The time of today stays red, as it was.
        val red = !row.done && (late || due is Due.Today)
        val shown = if (red) R.id.task_due else R.id.task_when
        if (words.isNotEmpty()) {
            views.setViewVisibility(shown, View.VISIBLE)
            views.setTextViewText(shown, words)
            look.words(views, shown, look.small, if (red) Role.DANGER else Role.MUTED)
        }
        views.setOnClickPendingIntent(R.id.task_open, open(if (row.kind == "task") "task" else "note", row.id))
        return views
    }

    private fun said(row: WidgetList.Row): CharSequence =
        if (!row.done) row.title else SpannableString(row.title).apply { setSpan(StrikethroughSpan(), 0, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE) }

    private fun line(text: String, problem: String?): RemoteViews {
        val views = of(R.layout.frostflake_tasks_widget_line)
        views.setTextViewText(R.id.tasks_line, text)
        look.words(views, R.id.tasks_line, look.small, Role.MUTED)
        views.setOnClickPendingIntent(R.id.tasks_line, whole(problem))
        return views
    }

    /** Shortcuts: next to each other while there is one row, then under each other, and in two columns where it is wide. */
    private fun notes(list: WidgetList?, width: Int, height: Int): RemoteViews {
        val rows = list?.rows.orEmpty()
        val high = height - 2 * EDGE_DP
        val low = high < 2 * ROW_DP
        val views = of(R.layout.frostflake_widget_notes)
        if (low) pad(views, if (height >= 100) (height - 72) / 2 else 4)
        views.removeAllViews(R.id.tasks_rows)
        val message = message(list)
        if (rows.isEmpty()) {
            if (message != null) views.addView(R.id.tasks_rows, line(message, list?.problem))
            return views
        }
        val columns = if (low) tiles(width) else if (width >= COLUMNS_DP) 2 else 1
        val room = if (low) columns else high / ROW_DP * columns
        for (some in rows.take(room).chunked(columns)) {
            val cells = of(if (low) R.layout.frostflake_widget_tiles else R.layout.frostflake_widget_cells)
            for (row in some) cells.addView(R.id.cells, note(row, low))
            // The last one alone stays in its column.
            if (!low) repeat(columns - some.size) { cells.addView(R.id.cells, of(R.layout.frostflake_widget_note)) }
            views.addView(R.id.tasks_rows, cells)
        }
        return views
    }

    private fun note(row: WidgetList.Row, tile: Boolean): RemoteViews {
        val views = of(if (tile) R.layout.frostflake_widget_tile else R.layout.frostflake_widget_note)
        val gone = row.kind == "gone"
        views.setTextViewText(R.id.note_name, if (gone) said(WidgetList.Row(0, "", row.title, "", "", "", true, 0, "", "")) else row.title)
        look.words(views, R.id.note_name, if (tile) look.small else look.text, if (gone) Role.MUTED else Role.TEXT, Role.TEXT)
        if (!tile && linesInRow(look.text, scale) == 1) views.setInt(R.id.note_name, "setMaxLines", 1)
        look.icon(views, R.id.note_icon, row.icon, if (gone) "" else row.color)
        if (gone) views.setContentDescription(R.id.note_open, "${row.title}. ${context.getString(R.string.frostflake_widget_note_gone)}")
        views.setOnClickPendingIntent(R.id.note_open, if (gone) WidgetSetup.pending(context, id) else open("note", row.id))
        return views
    }

    private fun of(layout: Int) = RemoteViews(context.packageName, layout).also { if (layout in FRAMES) look.back(it) }

    private fun pad(views: RemoteViews, space: Int) = views.setViewPadding(android.R.id.background, 0, px(space), 0, px(space))

    private fun px(dp: Int) = Math.round(dp * density)

    /** What the title and the messages open: what the widget is about, or its setup when that is what it needs. */
    private fun whole(problem: String?) = if (problem in SETUP) WidgetSetup.pending(context, id) else open(if (kind == WidgetKind.TASKS) "list" else "note", 0)

    // Android tells pending intents apart by their address, not by their extras.
    private fun tick(row: Long, done: Boolean): PendingIntent = PendingIntent.getBroadcast(
        context, 0,
        Intent(context, TaskWidget::class.java).setAction(TaskWidget.ACTION_TICK).setData(Uri.parse("frostflake-task:tick/$key/$row/$done"))
            .addFlags(Intent.FLAG_RECEIVER_FOREGROUND),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    private fun open(what: String, row: Long): PendingIntent = activity(0, TaskOpenActivity.intent(context, key, what, row))

    /** A capture, aimed where this widget says. Nobody set up means the plain one, as every other way in. */
    private fun capture(action: String, place: String): PendingIntent = activity(
        action.hashCode(),
        CaptureActivity.intent(context, action).apply {
            if (place != "inbox" || settings.vault.isNotEmpty()) {
                setData(Uri.parse("frostflake-capture:$id")).putExtra(CaptureActivity.EXTRA_PLACE, place).putExtra(CaptureActivity.EXTRA_VAULT, settings.vault)
            }
        },
    )

    private fun activity(request: Int, intent: Intent): PendingIntent =
        PendingIntent.getActivity(context, request, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    private companion object {
        /** The notebook cannot be read: nothing of it stays on the home screen. */
        val AWAY = setOf("no_vault", "vault_gone", "vault_away", "not_read")
        /** What only the setup can put right. */
        val SETUP = setOf("vault_gone", "note_gone", "not_set")
        /** The layouts a whole widget is made of, with the background in them. */
        val FRAMES = setOf(
            R.layout.frostflake_capture_widget, R.layout.frostflake_capture_widget_wide, R.layout.frostflake_tasks_widget,
            R.layout.frostflake_tasks_widget_low, R.layout.frostflake_widget_notes,
        )
        /** The groups the core names by a code (`groups_of` in task_widget.rs). */
        val GROUPS = mapOf(
            "overdue" to R.string.frostflake_group_overdue, "today" to R.string.frostflake_group_today, "week" to R.string.frostflake_group_week,
            "later" to R.string.frostflake_group_later, "none" to R.string.frostflake_group_none, "done" to R.string.frostflake_group_done,
            "highest" to R.string.frostflake_group_highest, "high" to R.string.frostflake_group_high, "medium" to R.string.frostflake_group_medium,
            "low" to R.string.frostflake_group_low, "lowest" to R.string.frostflake_group_lowest, "no_priority" to R.string.frostflake_group_no_priority,
            "open" to R.string.frostflake_group_open, "in_progress" to R.string.frostflake_group_in_progress,
            "no_tag" to R.string.frostflake_group_no_tag, "vault" to R.string.frostflake_group_vault,
        )
    }
}
