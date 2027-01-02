package dev.frostflake.Frostflake

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context

/** Moves captures to the Inbox when nothing else does: the app was killed or swiped away mid-capture. */
class CaptureJob : JobService() {
    override fun onStartJob(parameters: JobParameters): Boolean {
        CaptureActivity.saveForgotten()
        CaptureEntry.work.execute {
            val result = try { FrostflakeCore.collect(applicationContext) } catch (error: Exception) { null }
            if (result != null && result.saved > 0) TaskWidgetJob.soon(applicationContext, 0)
            // Without a notebook, opening one saves them; trying again would not.
            val retry = result == null || result.onScreen > 0 || (result.waiting > 0 && result.problem?.startsWith("no_vault") != true)
            jobFinished(parameters, retry)
        }
        return true
    }

    override fun onStopJob(parameters: JobParameters) = true

    companion object {
        private const val ID = 7201
        const val SOON = 30_000L
        /** Long enough to look something up in another app and come back. */
        const val LATER = 15 * 60_000L

        fun schedule(context: Context, delay: Long) {
            val job = JobInfo.Builder(ID, ComponentName(context, CaptureJob::class.java))
                .setMinimumLatency(delay).setOverrideDeadline(delay * 4).build()
            context.getSystemService(JobScheduler::class.java).schedule(job)
        }

        fun cancel(context: Context) = context.getSystemService(JobScheduler::class.java).cancel(ID)
    }
}
