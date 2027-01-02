package dev.frostflake.Frostflake

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import java.util.Calendar

/** Makes the widgets' lists again: after a tick, after the app was used, and when a new day begins. */
class TaskWidgetJob : JobService() {
    override fun onStartJob(parameters: JobParameters): Boolean {
        ListWidget.work.execute {
            try {
                // Without a widget no notebook is read.
                if (Placed.any(applicationContext)) {
                    ListWidget.refresh(applicationContext)
                    schedule(applicationContext, TOMORROW, untilTomorrow(Calendar.getInstance()))
                }
            } catch (error: Exception) {
                android.util.Log.e("Frostflake", "widgets: ${error.javaClass.simpleName}")
            }
            jobFinished(parameters, false)
        }
        return true
    }

    override fun onStopJob(parameters: JobParameters) = true

    companion object {
        private const val SOON = 7202
        private const val TOMORROW = 7203
        /** How long a ticked task stays, to take a slip back. */
        const val SLIP = 30_000L

        fun soon(context: Context, delay: Long) {
            if (Placed.any(context)) schedule(context, SOON, delay)
        }

        /** The first widget was set up: its list is made, and the next day is waited for. */
        fun begin(context: Context) = schedule(context, TOMORROW, untilTomorrow(Calendar.getInstance()))

        private fun schedule(context: Context, id: Int, delay: Long) {
            val job = JobInfo.Builder(id, ComponentName(context, TaskWidgetJob::class.java))
                .setMinimumLatency(delay).setOverrideDeadline(delay + 15 * 60_000L).build()
            context.getSystemService(JobScheduler::class.java).schedule(job)
        }

        fun cancel(context: Context) {
            val jobs = context.getSystemService(JobScheduler::class.java)
            jobs.cancel(SOON)
            jobs.cancel(TOMORROW)
        }
    }
}
