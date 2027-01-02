package dev.frostflake.Frostflake

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import java.io.File
import java.util.Calendar
import java.util.concurrent.Executors

/**
 * A list on the home screen. The Rust core makes the lists and ticks
 * (task_widget.rs), also while the app is closed; WidgetDraw.kt draws them.
 */
abstract class ListWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        // The list of before at once, a new one when Android has a moment.
        later(context) { shown(it) }
        TaskWidgetJob.soon(context, 0)
    }

    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) =
        later(context) { shown(it) }

    override fun onDeleted(context: Context, ids: IntArray) {
        WidgetSettings.forget(context, ids)
        later(context) { app -> for (id in ids) File(app.dataDir, "widget-$id.json").delete() }
    }

    override fun onDisabled(context: Context) {
        if (!Placed.any(context)) TaskWidgetJob.cancel(context)
    }

    /** Does [work] off the main thread. */
    protected fun later(context: Context, work: (Context) -> Unit) {
        val app = context.applicationContext
        val pending = goAsync()
        ListWidget.work.execute {
            try {
                work(app)
            } catch (error: Exception) {
                android.util.Log.e("Frostflake", "widget: ${error.javaClass.simpleName}")
            } finally {
                pending.finish()
            }
        }
    }

    /** All of these on [work]'s thread. */
    companion object {
        /** Ticks and lists one after the other, in the order of the taps. */
        val work = Executors.newSingleThreadExecutor()

        fun today() = dayOf(Calendar.getInstance())

        /** Draws the lists as they were last made. */
        fun shown(context: Context) {
            for (placed in Placed.all(context)) draw(context, placed, FrostflakeCore.shown(context, placed.key))
        }

        /** Makes every list again, and draws it. */
        fun refresh(context: Context) {
            val all = Placed.all(context)
            val lists = FrostflakeCore.refresh(context, today(), all.associate { it.key to it.settings.wish(it.kind) })
            for (placed in all) draw(context, placed, lists[placed.key])
        }

        fun draw(context: Context, placed: Placed, list: WidgetList?) {
            val manager = context.getSystemService(AppWidgetManager::class.java)
            for (id in placed.ids) WidgetDraw(context, id, placed.key, placed.kind, placed.settings).update(manager, list)
        }
    }
}

/** Tasks: today's and overdue ones, until it is set up for others. It takes the ticks of all widgets. */
class TaskWidget : ListWidget() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ACTION_TICK) {
            super.onReceive(context, intent)
            return
        }
        val (key, id, done) = tickOf(intent.data ?: return) ?: return
        later(context) { app ->
            val list = FrostflakeCore.tick(app, today(), key, id, done)
            Placed.all(app).firstOrNull { it.key == key }?.let { draw(app, it, list) }
        }
        // The ticked row stays for a moment, to take a slip back; then the lists are made again.
        TaskWidgetJob.soon(context, TaskWidgetJob.SLIP)
    }

    companion object {
        const val ACTION_TICK = "dev.frostflake.Frostflake.TASK_TICK"

        /** Without a key it is from a widget drawn before the app was updated. */
        private fun tickOf(address: Uri): Triple<String, Long, Boolean>? {
            val parts = address.schemeSpecificPart.split("/").let { if (it.size == 3) listOf(it[0], Placed.SHARED) + it.drop(1) else it }
            if (parts.size != 4 || parts[0] != "tick") return null
            return Triple(parts[1], parts[2].toLongOrNull() ?: return null, parts[3] == "true")
        }
    }
}

/** Today's daily note, with a + that adds a line to it. */
class DailyWidget : ListWidget()

/** One chosen note, whose boxes can be ticked. */
class NoteWidget : ListWidget()

/** Shortcuts to chosen notes. */
class NotesWidget : ListWidget()
