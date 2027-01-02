package dev.frostflake.Frostflake

import android.Manifest
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import java.util.Calendar
import java.util.concurrent.Executors

/**
 * Shows the reminders of tasks, also with the app closed. What and when is the
 * Rust core's (reminders.rs); this wakes up for the next one, and shows it.
 */
object Reminders {
    private const val CHANNEL = "tasks"
    private const val AGAIN = 15 * 60_000L
    private val work = Executors.newSingleThreadExecutor()

    fun allowed(context: Context): Boolean = context.getSystemService(NotificationManager::class.java).areNotificationsEnabled() &&
        (Build.VERSION.SDK_INT < 33 || context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED)

    /** Sets the alarm for the next one, or takes it away when none is wanted. */
    fun arm(context: Context) {
        val app = context.applicationContext
        work.execute { quietly { set(app, FrostflakeCore.remind(app, nowOf(Calendar.getInstance()), look = true) ?: return@quietly) } }
    }

    /** Shows what is due and sets the alarm for the next. */
    fun run(context: Context, done: () -> Unit) {
        val app = context.applicationContext
        work.execute {
            try {
                quietly {
                    // Should Android stop this in the middle, it is not the last one.
                    alarm(app, System.currentTimeMillis() + AGAIN)
                    val due = FrostflakeCore.remind(app, nowOf(Calendar.getInstance()), look = false) ?: return@quietly
                    for (notice in due.notices) show(app, notice)
                    set(app, due)
                }
            } finally {
                done()
            }
        }
    }

    private fun quietly(work: () -> Unit) = try {
        work()
    } catch (error: Exception) {
        android.util.Log.e("Frostflake", "reminders: ${error.javaClass.simpleName}")
        Unit
    }

    private fun set(context: Context, due: Due) = when {
        due.retry -> alarm(context, System.currentTimeMillis() + AGAIN)
        due.next == null -> context.getSystemService(AlarmManager::class.java).cancel(wake(context))
        else -> alarm(context, momentOf(due.next) ?: (System.currentTimeMillis() + AGAIN))
    }

    /** Whether the app may wake the phone to the minute, which the user allows in the system's settings. */
    fun exact(context: Context): Boolean =
        Build.VERSION.SDK_INT < 31 || context.getSystemService(AlarmManager::class.java).canScheduleExactAlarms()

    /** At that time, or near it when the phone does not allow more. */
    private fun alarm(context: Context, at: Long) {
        val alarms = context.getSystemService(AlarmManager::class.java)
        if (exact(context)) alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, wake(context))
        else alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, wake(context))
    }

    private fun wake(context: Context): PendingIntent = PendingIntent.getBroadcast(
        context, 0, Intent(context, ReminderReceiver::class.java).setAction(ReminderReceiver.DUE).addFlags(Intent.FLAG_RECEIVER_FOREGROUND),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    fun sample(context: Context) = show(
        context, Notice(0, context.getString(R.string.frostflake_reminder_sample), context.getString(R.string.frostflake_reminder_sample_more)),
    )

    private fun show(context: Context, notice: Notice) {
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, context.getString(R.string.frostflake_reminders), NotificationManager.IMPORTANCE_DEFAULT),
        )
        manager.notify(
            "reminder", (notice.id % Int.MAX_VALUE).toInt(),
            builder(context, notice.id)
                .setContentTitle(notice.title)
                .setContentText(notice.body.lineSequence().joinToString(", "))
                .setStyle(Notification.BigTextStyle().bigText(notice.body))
                .build(),
        )
        // Android puts several together by itself, and a tap on those would open the app's first screen.
        if (manager.activeNotifications.count { it.tag == "reminder" } > 1) {
            manager.notify("reminders", 0, builder(context, 0).setGroupSummary(true).build())
        }
    }

    /** What all have in common; a tap opens what the reminder with that id is about, and the tasks for 0. */
    private fun builder(context: Context, id: Long): Notification.Builder = Notification.Builder(context, CHANNEL)
        .setSmallIcon(R.drawable.frostflake_ic_notice)
        .setCategory(Notification.CATEGORY_REMINDER)
        // On a locked screen that hides private things, the words stay hidden.
        .setVisibility(Notification.VISIBILITY_PRIVATE)
        .setGroup("reminders")
        .setGroupAlertBehavior(Notification.GROUP_ALERT_CHILDREN)
        .setContentIntent(
            PendingIntent.getActivity(
                context, 0, TaskOpenActivity.intent(context, Placed.SHARED, "reminder", id),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            ),
        )
        .setAutoCancel(true)

    class Notice(val id: Long, val title: String, val body: String)
    /** [next] is a time as `2026-12-31 08:00`; null when none is wanted. */
    class Due(val notices: List<Notice>, val next: String?, val retry: Boolean)
}

/** The alarm, and all after which Android has forgotten it or its time is another. */
class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val pending = goAsync()
        Reminders.run(context) { pending.finish() }
    }

    companion object {
        const val DUE = "dev.frostflake.Frostflake.REMIND"
    }
}
