package dev.frostflake.Frostflake

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import java.io.File

/**
 * A notebook in a folder other apps use too, such as an Obsidian vault. The
 * core works with files by their path, and links and search need all of them, so
 * the user lets the app into the phone's files first. Without that Android shows
 * a folder with most of its files missing: `shared_files.rs` opens nothing then.
 */
object SharedFiles {
    @JvmStatic
    fun allowed(): Boolean =
        if (Build.VERSION.SDK_INT >= 30) Environment.isExternalStorageManager() else Environment.getExternalStorageDirectory().canWrite()

    private var asking: ActivityResultLauncher<*>? = null

    /** The system's own screen for it on Android 11 and later, its question before. */
    fun allow(activity: Activity, answered: (Boolean) -> Unit) {
        if (allowed()) return answered(true)
        val registry = (activity as ComponentActivity).activityResultRegistry
        asking?.unregister()
        fun done() {
            asking?.unregister()
            asking = null
            answered(allowed())
        }
        if (Build.VERSION.SDK_INT < 30) {
            asking = registry.register("frostflake-files", ActivityResultContracts.RequestMultiplePermissions()) { said ->
                if (said.values.all { it } && !allowed()) {
                    // Android tells a running app only at its next start.
                    asking = null
                    answered(activity.checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED)
                } else done()
            }.also { it.launch(arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE, Manifest.permission.WRITE_EXTERNAL_STORAGE)) }
            return
        }
        val screen = registry.register("frostflake-files", ActivityResultContracts.StartActivityForResult()) { done() }
        asking = screen
        try {
            screen.launch(Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:${activity.packageName}")))
        } catch (_: ActivityNotFoundException) {
            try {
                screen.launch(Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION))
            } catch (_: ActivityNotFoundException) {
                done()
            }
        }
    }

    /** The path of a folder from the system's dialog; null for one that is no folder of this phone, such as a cloud's. */
    fun path(tree: Uri): String? {
        val id = try { DocumentsContract.getTreeDocumentId(tree) } catch (_: IllegalArgumentException) { return null }
        val path = pathOf(tree.authority, id, Environment.getExternalStorageDirectory().path) ?: return null
        return path.takeIf { File(it).isDirectory }
    }
}
