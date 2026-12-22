package cz.frostflake.desktop

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.widget.Toast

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
        val before = state?.getString("id")?.let { CaptureEntry.open(this, it) }
        if (before != null) {
            entry = before
            photo = state.getString("photo").orEmpty()
            return
        }
        entry = CaptureEntry.create(this)
        photo = ""
        try {
            entry.write("", ready = false, durable = true)
            FrostflakeCore.setLive(entry.id, true)
            val file = entry.newPhoto()
            photo = file.name
            CaptureJob.schedule(this, CaptureJob.LATER)
            @Suppress("DEPRECATION")
            startActivityForResult(CaptureActivity.cameraIntent(this, file), 1)
        } catch (error: Exception) {
            entry.discard()
            Toast.makeText(this, R.string.frostflake_capture_no_camera, Toast.LENGTH_LONG).show()
            CaptureBridge.photoTaken(null)
            finish()
        }
    }

    override fun onSaveInstanceState(state: Bundle) {
        super.onSaveInstanceState(state)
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
            FrostflakeCore.setLive(entry.id, false)
            if (result == RESULT_OK) Toast.makeText(this, R.string.frostflake_capture_photo_failed, Toast.LENGTH_LONG).show()
            CaptureBridge.photoTaken(null)
        } else if (!CaptureBridge.photoTaken(entry.id)) {
            val app = applicationContext
            CaptureEntry.work.execute {
                entry.write("", ready = true, durable = true)
                FrostflakeCore.setLive(entry.id, false)
                FrostflakeCore.collect(app)
            }
            CaptureJob.schedule(app, CaptureJob.SOON)
            Toast.makeText(this, R.string.frostflake_capture_photo_inbox, Toast.LENGTH_LONG).show()
        }
        finish()
    }
}

/** Lends the camera app the one file it fills. A class of its own, because Android merges providers that share one. */
class CaptureFiles : androidx.core.content.FileProvider()
