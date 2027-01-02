package dev.frostflake.Frostflake

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle

/**
 * Stands between a widget or a reminder and the app for an instant: it leaves word
 * with the core what was tapped, and brings the app to the front, whose page
 * then asks. The main window takes no such request from outside, so no other
 * app can send one.
 */
class TaskOpenActivity : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        // Without a key it is a reminder, or from a widget drawn before the app was updated.
        val parts = intent.data?.schemeSpecificPart.orEmpty().split("/").let { if (it.size == 3) listOf(it[0], Placed.SHARED) + it.drop(1) else it }
        if (state == null && parts.size == 4 && parts[0] == "open") {
            FrostflakeCore.ask(applicationContext, parts[1], parts[2], parts[3].toLongOrNull() ?: 0)
        }
        packageManager.getLaunchIntentForPackage(packageName)?.let { startActivity(it) }
        finish()
    }

    companion object {
        /** [kind] is what to open of the row with this [id] in the list with this [key]. */
        fun intent(context: Context, key: String, kind: String, id: Long): Intent = Intent(context, TaskOpenActivity::class.java)
            .setData(Uri.parse("frostflake-task:open/$key/$kind/$id")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
}
