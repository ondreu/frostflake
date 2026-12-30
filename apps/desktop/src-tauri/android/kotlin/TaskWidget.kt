package dev.frostflake.Frostflake

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.widget.RemoteViews
import java.util.Calendar
import java.util.concurrent.Executors

/**
 * Today's and overdue tasks on the home screen. The Rust core makes the list
 * and ticks (task_widget.rs), also while the app is closed; this only draws,
 * and hands on which row was tapped, by its number.
 */
class TaskWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        // The list of before at once, a new one when Android has a moment.
        later(context) { FrostflakeCore.shownTasks(it) }
        TaskWidgetJob.soon(context, 0)
    }

    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) =
        later(context) { FrostflakeCore.shownTasks(it) }

    override fun onDisabled(context: Context) = TaskWidgetJob.cancel(context)

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ACTION_TICK) {
            super.onReceive(context, intent)
            return
        }
        val (id, done) = tickOf(intent.data ?: return) ?: return
        later(context) { FrostflakeCore.tickTask(it, today(), id, done) }
        // The ticked row stays for a moment, to take a slip back; then the list is made again.
        TaskWidgetJob.soon(context, TaskWidgetJob.SLIP)
    }

    /** Does [work] off the main thread, and draws what it answers. */
    private fun later(context: Context, work: (Context) -> TaskList?) {
        val app = context.applicationContext
        val pending = goAsync()
        TaskWidget.work.execute {
            try {
                draw(app, work(app))
            } catch (error: Exception) {
                android.util.Log.e("Frostflake", "tasks widget: ${error.javaClass.simpleName}")
            } finally {
                pending.finish()
            }
        }
    }

    companion object {
        private const val ACTION_TICK = "dev.frostflake.Frostflake.TASK_TICK"
        /** Ticks and lists one after the other, in the order of the taps. */
        val work = Executors.newSingleThreadExecutor()

        fun today() = dayOf(Calendar.getInstance())

        fun placed(context: Context): IntArray =
            context.getSystemService(AppWidgetManager::class.java)?.getAppWidgetIds(ComponentName(context, TaskWidget::class.java)) ?: IntArray(0)

        /** On [work]'s thread. */
        fun draw(context: Context, list: TaskList?) {
            val manager = context.getSystemService(AppWidgetManager::class.java)
            for (id in placed(context)) {
                val options = manager.getAppWidgetOptions(id)
                // Upright a widget is as high as its largest height, on its side as its smallest.
                val upright = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT)
                val sideways = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT)
                manager.updateAppWidget(id, RemoteViews(views(context, list, sideways), views(context, list, upright)))
            }
        }

        private fun views(context: Context, list: TaskList?, height: Int): RemoteViews {
            val views = RemoteViews(context.packageName, R.layout.frostflake_tasks_widget)
            views.setOnClickPendingIntent(R.id.tasks_title, open(context, "list", 0))
            views.setOnClickPendingIntent(R.id.tasks_add, open(context, "add", 0))
            views.removeAllViews(R.id.tasks_rows)
            val rows = list?.rows.orEmpty()
            // Just placed, no list was made yet: nothing is said until there is one.
            val message = when (list?.problem) {
                null -> if (list == null) R.string.frostflake_tasks_not_read else if (rows.isEmpty() && list.today.isNotEmpty()) R.string.frostflake_tasks_none else null
                "no_vault" -> R.string.frostflake_tasks_no_notebook
                "task_changed" -> R.string.frostflake_tasks_changed
                "read_only", "vault_away", "not_written" -> R.string.frostflake_tasks_not_ticked
                else -> R.string.frostflake_tasks_not_read
            }
            if (message != null) views.addView(R.id.tasks_rows, line(context, context.getString(message)))
            if (list == null || rows.isEmpty()) return views
            val fit = fit(height, rows.size, list.total, message != null)
            for (row in rows.take(fit.rows)) views.addView(R.id.tasks_rows, row(context, row, list.today))
            if (fit.more > 0) views.addView(R.id.tasks_rows, line(context, context.getString(R.string.frostflake_tasks_more, fit.more)))
            return views
        }

        private fun row(context: Context, row: TaskList.Row, today: String): RemoteViews {
            val views = RemoteViews(context.packageName, R.layout.frostflake_tasks_widget_row)
            views.setImageViewResource(R.id.task_box, if (row.done) R.drawable.frostflake_ic_task_done else R.drawable.frostflake_ic_task)
            views.setContentDescription(R.id.task_box, context.getString(if (row.done) R.string.frostflake_tasks_untick else R.string.frostflake_tasks_tick, row.title))
            views.setOnClickPendingIntent(R.id.task_box, tick(context, row.id, !row.done))
            views.setTextViewText(R.id.task_title, row.title)
            val due = dueOn(row.due, today)
            views.setViewVisibility(R.id.task_due, if (due is Due.Today && row.time.isEmpty()) View.GONE else View.VISIBLE)
            views.setTextViewText(R.id.task_due, when (due) {
                is Due.Today -> row.time
                is Due.Before -> due.label
                is Due.Yesterday -> context.getString(R.string.frostflake_tasks_yesterday)
            })
            views.setOnClickPendingIntent(R.id.task_open, open(context, "task", row.id))
            return views
        }

        private fun line(context: Context, text: String): RemoteViews {
            val views = RemoteViews(context.packageName, R.layout.frostflake_tasks_widget_line)
            views.setTextViewText(R.id.tasks_line, text)
            views.setOnClickPendingIntent(R.id.tasks_line, open(context, "list", 0))
            return views
        }

        // Android tells pending intents apart by their address, not by their extras.
        private fun tick(context: Context, id: Long, done: Boolean): PendingIntent = PendingIntent.getBroadcast(
            context, 0,
            Intent(context, TaskWidget::class.java).setAction(ACTION_TICK).setData(Uri.parse("frostflake-task:tick/$id/$done"))
                .addFlags(Intent.FLAG_RECEIVER_FOREGROUND),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        private fun tickOf(address: Uri): Pair<Long, Boolean>? {
            val parts = address.schemeSpecificPart.split("/")
            if (parts.size != 3 || parts[0] != "tick") return null
            return Pair(parts[1].toLongOrNull() ?: return null, parts[2] == "true")
        }

        private fun open(context: Context, kind: String, id: Long): PendingIntent = PendingIntent.getActivity(
            context, 0, TaskOpenActivity.intent(context, kind, id),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }
}
