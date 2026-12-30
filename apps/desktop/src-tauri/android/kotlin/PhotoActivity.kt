package dev.frostflake.Frostflake

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.widget.Toast
import java.io.File

/**
 * The camera for the open note. It has no screen of its own; it is separate
 * from the app's page so that a photo survives the page being killed while the
 * camera is in front. Then nobody asks for it any more, and it goes to the Inbox.
 */
class PhotoActivity : Activity() {
    private lateinit var entry: CaptureEntry
    private lateinit var photo: String

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        if (state != null) {
            // Brought back by Android. Its photo may be in the Inbox by now; it
            // is never taken twice.
            val before = state.getString("id")?.let { CaptureEntry.open(this, it) }
            if (before == null || !FrostflakeCore.claim(this, before.id)) {
                CaptureBridge.photoTaken(null)
                finish()
                return
            }
            entry = before
            photo = state.getString("photo").orEmpty()
            return
        }
        entry = CaptureEntry.create(this)
        photo = ""
        try {
            entry.write("", ready = false, durable = true)
            val file = entry.newPhoto()
            photo = file.name
            CaptureJob.schedule(this, CaptureJob.LATER)
            if (CaptureActivity.cameraLocked(this)) requestPermissions(arrayOf(Manifest.permission.CAMERA), 2)
            else openCamera(file)
        } catch (error: Exception) {
            giveUp(if (error is ActivityNotFoundException) R.string.frostflake_capture_no_camera else R.string.frostflake_capture_photo_failed)
        }
    }

    private fun openCamera(file: File) {
        @Suppress("DEPRECATION")
        startActivityForResult(CaptureActivity.cameraIntent(this, file), 1)
    }

    private fun giveUp(words: Int) {
        entry.discard()
        entry.release()
        Toast.makeText(this, words, Toast.LENGTH_LONG).show()
        CaptureBridge.photoTaken(null)
        finish()
    }

    override fun onRequestPermissionsResult(request: Int, permissions: Array<String>, results: IntArray) {
        super.onRequestPermissionsResult(request, permissions, results)
        if (request != 2 || !::entry.isInitialized || isFinishing) return
        if (CaptureActivity.cameraLocked(this)) { giveUp(R.string.frostflake_capture_camera_locked); return }
        try {
            openCamera(entry.photo(photo))
        } catch (error: Exception) {
            giveUp(if (error is ActivityNotFoundException) R.string.frostflake_capture_no_camera else R.string.frostflake_capture_photo_failed)
        }
    }

    override fun onSaveInstanceState(state: Bundle) {
        super.onSaveInstanceState(state)
        if (!::entry.isInitialized) return
        state.putString("id", entry.id)
        state.putString("photo", photo)
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(request: Int, result: Int, data: Intent?) {
        @Suppress("DEPRECATION")
        super.onActivityResult(request, result, data)
        val taken = result == RESULT_OK && try { entry.keepPhoto(entry.photo(photo)) } catch (error: Exception) { false }
        // A photo that could not be filed is still a photo: the core finds it.
        val somewhere = taken || (result == RESULT_OK && entry.photo(photo).length() > 0)
        if (!somewhere) {
            entry.discard()
            entry.release()
            if (result == RESULT_OK) Toast.makeText(this, R.string.frostflake_capture_photo_failed, Toast.LENGTH_LONG).show()
            CaptureBridge.photoTaken(null)
        } else if (!CaptureBridge.photoTaken(entry.id)) {
            val app = applicationContext
            CaptureEntry.work.execute {
                entry.release()
                val message = entry.outcome(try { FrostflakeCore.collect(app) } catch (error: Exception) { null })
                Handler(Looper.getMainLooper()).post { Toast.makeText(app, message, Toast.LENGTH_LONG).show() }
            }
            CaptureJob.schedule(app, CaptureJob.SOON)
        }
        finish()
    }
}

/** Lends the camera app the one file it fills. A class of its own, because Android merges providers that share one. */
class CaptureFiles : androidx.core.content.FileProvider()
