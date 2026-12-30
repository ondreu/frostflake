package dev.frostflake.Frostflake

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle

/**
 * Stands between the tasks widget or a reminder and the app for an instant: it leaves word
 * with the core what was tapped, and brings the app to the front, whose page
 * then asks. The main window takes no such request from outside, so no other
 * app can send one.
 */
class TaskOpenActivity : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val parts = intent.data?.schemeSpecificPart.orEmpty().split("/")
        if (state == null && parts.size == 3 && parts[0] == "open") {
            FrostflakeCore.askForTask(applicationContext, parts[1], parts[2].toLongOrNull() ?: 0)
        }
        packageManager.getLaunchIntentForPackage(packageName)?.let { startActivity(it) }
        finish()
    }

    companion object {
        fun intent(context: Context, kind: String, id: Long): Intent = Intent(context, TaskOpenActivity::class.java)
            .setData(Uri.parse("frostflake-task:open/$kind/$id")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
}
