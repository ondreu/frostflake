package cz.frostflake.desktop

import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.MediaStore
import android.text.Editable
import android.text.TextWatcher
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.EditText
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import java.io.File
import java.lang.ref.WeakReference
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Quick capture without the rest of the app: one field with the keyboard up.
 * What is typed is on disk as it is typed. Closing the screen in any way saves
 * it; only the cross throws it away, and it asks first.
 */
class CaptureActivity : Activity() {
    private lateinit var entry: CaptureEntry
    private lateinit var field: EditText
    private lateinit var strip: LinearLayout
    private lateinit var save: TextView
    /** The name of the file the camera app is filling, while it is open. */
    private var photo: String? = null
    private var receiving = 0
    /** Saved or thrown away: nothing may write this entry again. */
    private var closed = false
    /** Saved and out of sight, only waiting to say how it went. */
    private var leaving = false
    /** When this screen went out of sight, by the clock that never jumps; 0 while it is in sight. */
    private var hiddenAt = 0L
    private val main = Handler(Looper.getMainLooper())
    private val leave = Runnable { super.finish() }
    private val writing = AtomicBoolean(false)
    @Volatile private var latest = ""

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        if (state != null && state.getString(KEY_ID) == null) {
            closed = true
            super.finish()
            return
        }
        WindowCompat.setDecorFitsSystemWindows(window, false)
        setContentView(R.layout.frostflake_capture)
        // The layout sits above the keyboard and the system bars by itself.
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE or WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        field = findViewById(R.id.capture_text)
        strip = findViewById(R.id.capture_files)
        save = findViewById(R.id.capture_save)
        val scrim = findViewById<View>(R.id.capture_scrim)
        ViewCompat.setOnApplyWindowInsetsListener(scrim) { view, insets ->
            val safe = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
            insets
        }
        scrim.setOnClickListener { finish() }
        save.setOnClickListener { finish() }
        findViewById<ImageButton>(R.id.capture_photo).setOnClickListener { takePhoto() }
        findViewById<ImageButton>(R.id.capture_discard).setOnClickListener { askToDiscard() }

        val before = state?.getString(KEY_ID)?.let { CaptureEntry.open(this, it) }
        entry = before ?: CaptureEntry.create(this)
        photo = if (before == null) null else state.getString(KEY_PHOTO)
        latest = entry.text()
        field.setText(latest)
        field.setSelection(latest.length)
        field.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(text: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(text: CharSequence?, start: Int, before: Int, count: Int) = Unit
            override fun afterTextChanged(text: Editable?) = keep()
        })
        val id = entry.id
        CaptureEntry.work.execute {
            FrostflakeCore.setLive(id, true)
            // A capture an earlier, killed screen left behind goes to the Inbox now.
            FrostflakeCore.collect(applicationContext)
        }
        showNotebook()
        showFiles()
        field.requestFocus()
        if (before == null) handle(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        // A share is a capture of its own; the one in progress is saved first.
        if (leaving || isShare(intent) && !isEmpty()) {
            commit()
            show()
            closed = false
            entry = CaptureEntry.create(this)
            latest = ""
            field.setText("")
            val id = entry.id
            CaptureEntry.work.execute { FrostflakeCore.setLive(id, true) }
            showFiles()
        }
        handle(intent)
    }

    override fun onSaveInstanceState(state: Bundle) {
        super.onSaveInstanceState(state)
        state.putString(KEY_ID, if (closed) null else entry.id)
        state.putString(KEY_PHOTO, photo)
    }

    override fun onPause() {
        super.onPause()
        if (closed) return
        if (isFinishing) {
            commit()
        } else if (!isEmpty()) {
            val (entry, text) = entry to latest
            CaptureEntry.work.execute { attempt { entry.write(text, ready = false, durable = true) } }
            // Left open and forgotten, or killed: the job finds it.
            CaptureJob.schedule(this, CaptureJob.LATER)
        }
    }

    /**
     * Every way out of this screen. It disappears at once, but its window stays
     * until the save is done: Android drops the message of an app that is no
     * longer in front.
     */
    override fun finish() {
        if (leaving) return
        if (closed || isEmpty()) {
            commit()
            super.finish()
            return
        }
        leaving = true
        commit()
        window.addFlags(UNSEEN)
        window.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
        findViewById<View>(R.id.capture_scrim).visibility = View.GONE
        WindowCompat.getInsetsController(window, field).hide(WindowInsetsCompat.Type.ime())
        main.postDelayed(leave, LONGEST_LEAVE)
    }

    /** Back in sight for a new capture. */
    private fun show() {
        if (!leaving) return
        leaving = false
        main.removeCallbacks(leave)
        window.clearFlags(UNSEEN)
        window.addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
        findViewById<View>(R.id.capture_scrim).visibility = View.VISIBLE
        field.requestFocus()
        WindowCompat.getInsetsController(window, field).show(WindowInsetsCompat.Type.ime())
    }

    override fun onStart() {
        super.onStart()
        hiddenAt = 0
        current = WeakReference(this)
    }

    override fun onStop() {
        super.onStop()
        hiddenAt = SystemClock.elapsedRealtime()
    }

    private fun isShare(intent: Intent) = intent.action == Intent.ACTION_SEND || intent.action == Intent.ACTION_SEND_MULTIPLE

    private fun handle(intent: Intent) {
        if (isShare(intent)) {
            receive(intent)
            return
        }
        intent.getStringExtra(EXTRA_TEXT)?.takeIf { it.isNotEmpty() }?.let { add(it) }
        if (intent.action == ACTION_PHOTO) takePhoto()
    }

    /** Puts text at the end of what is there. */
    private fun add(text: String) {
        if (text.isEmpty()) return
        val gap = if (field.text.isBlank()) "" else "\n"
        field.append(gap + text)
    }

    private fun receive(intent: Intent) {
        val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.trim().orEmpty()
        val subject = intent.getStringExtra(Intent.EXTRA_SUBJECT)?.trim().orEmpty()
        val words = listOf(subject, text).filter { it.isNotEmpty() }
        add((if (text.contains(subject)) listOf(text) else words).joinToString("\n"))
        @Suppress("DEPRECATION")
        val uris: List<Uri> = if (intent.action == Intent.ACTION_SEND) listOfNotNull(intent.getParcelableExtra(Intent.EXTRA_STREAM))
        else intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)?.filterNotNull() ?: emptyList()
        if (uris.isEmpty()) return
        val entry = entry
        receiving += 1
        showState()
        CaptureEntry.work.execute {
            // Android takes the permission back when this screen closes, so
            // every stream is opened before the first is copied.
            attempt { entry.write(latest, ready = false, durable = false) }
            val shared = uris.map { CaptureEntry.openShared(applicationContext, it) }
            val problems = shared.mapNotNull { file -> attempt { entry.receive(file) } }
            // Closed meanwhile: the words must still say what is missing.
            runOnUiThread {
                receiving -= 1
                if (problems.isNotEmpty()) {
                    if (!closed && this.entry === entry) add(problems.joinToString("\n"))
                    else Toast.makeText(applicationContext, problems.joinToString("\n"), Toast.LENGTH_LONG).show()
                }
                showFiles()
            }
        }
    }

    private fun takePhoto() {
        try {
            val file = entry.newPhoto()
            photo = file.name
            // Durable before the camera: Android may kill this app while the
            // camera is in front, and the entry must be there to come back to.
            entry.write(latest, ready = false, durable = true)
            // Killed before it could save its state, this screen never comes back.
            CaptureJob.schedule(this, CaptureJob.LATER)
            @Suppress("DEPRECATION")
            startActivityForResult(cameraIntent(this, file), REQUEST_PHOTO)
        } catch (error: ActivityNotFoundException) {
            photo?.let { entry.photo(it).delete() }
            photo = null
            say(R.string.frostflake_capture_no_camera)
        } catch (error: Exception) {
            photo = null
            say(R.string.frostflake_capture_photo_failed)
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(request: Int, result: Int, data: Intent?) {
        @Suppress("DEPRECATION")
        super.onActivityResult(request, result, data)
        if (request != REQUEST_PHOTO) return
        val file = photo?.let { entry.photo(it) } ?: return
        photo = null
        if (result == RESULT_OK) {
            if (attempt { entry.keepPhoto(file) } != true) say(R.string.frostflake_capture_photo_failed)
        } else {
            file.delete()
        }
        showFiles()
    }

    /** Writes the newest text on the capture thread; typing faster than the disk skips states in between. */
    private fun keep() {
        latest = field.text.toString()
        showState()
        if (closed || !writing.compareAndSet(false, true)) return
        val entry = entry
        CaptureEntry.work.execute {
            writing.set(false)
            if (this.entry === entry && !closed) attempt { entry.write(latest, ready = false, durable = false) }
        }
    }

    private fun isEmpty() = latest.isBlank() && receiving == 0 && entry.files().isEmpty()

    /** Hands the capture over. From here on it is on disk as finished, and gets to the Inbox whatever happens to this screen. */
    private fun commit() {
        if (closed) return
        val (entry, text, app) = Triple(entry, latest, applicationContext)
        closed = true
        if (isEmpty()) {
            CaptureEntry.work.execute {
                entry.discard()
                FrostflakeCore.setLive(entry.id, false)
            }
            return
        }
        CaptureJob.schedule(app, CaptureJob.SOON)
        // Behind any file still being copied, because this thread takes them in order.
        CaptureEntry.work.execute {
            attempt { entry.write(text, ready = true, durable = true) }
            FrostflakeCore.setLive(entry.id, false)
            val result = attempt { FrostflakeCore.collect(app) }
            val message = when {
                result != null && result.waiting == 0 -> R.string.frostflake_capture_saved
                result?.problem?.startsWith("no_vault") == true -> R.string.frostflake_capture_waiting
                else -> R.string.frostflake_capture_retry
            }
            if (result != null && result.waiting == 0) CaptureJob.cancel(app)
            main.post {
                Toast.makeText(app, message, Toast.LENGTH_SHORT).show()
                if (leaving && this.entry === entry) {
                    main.removeCallbacks(leave)
                    leave.run()
                }
            }
        }
    }

    private fun askToDiscard() {
        if (isEmpty()) {
            finish()
            return
        }
        AlertDialog.Builder(this)
            .setMessage(R.string.frostflake_capture_discard_question)
            .setNegativeButton(R.string.frostflake_capture_keep, null)
            .setPositiveButton(R.string.frostflake_capture_discard) { _, _ ->
                closed = true
                val entry = entry
                CaptureEntry.work.execute {
                    entry.discard()
                    FrostflakeCore.setLive(entry.id, false)
                }
                finish()
            }
            .show()
    }

    private fun showNotebook() {
        val name = CaptureEntry.notebook(this)
        findViewById<TextView>(R.id.capture_where).text =
            if (name == null) getString(R.string.frostflake_capture_no_notebook) else getString(R.string.frostflake_capture_where, name)
    }

    private fun showState() {
        save.isEnabled = !isEmpty()
        save.alpha = if (save.isEnabled) 1f else 0.5f
        findViewById<View>(R.id.capture_receiving).visibility = if (receiving > 0) View.VISIBLE else View.GONE
    }

    private fun showFiles() {
        showState()
        strip.removeAllViews()
        val files = entry.files()
        (strip.parent as View).visibility = if (files.isEmpty()) View.GONE else View.VISIBLE
        for (file in files) strip.addView(tile(file))
    }

    private fun tile(file: File): View {
        val view = layoutInflater.inflate(R.layout.frostflake_capture_file, strip, false)
        val name = file.name.substringAfter(' ')
        view.findViewById<TextView>(R.id.file_name).text = name
        val remove = view.findViewById<ImageButton>(R.id.file_remove)
        remove.contentDescription = getString(R.string.frostflake_capture_remove_file, name)
        remove.setOnClickListener {
            entry.removeFile(file)
            showFiles()
        }
        val picture = view.findViewById<ImageView>(R.id.file_picture)
        val edge = picture.layoutParams.let { maxOf(it.width, it.height) }
        CaptureEntry.work.execute {
            val small = thumbnail(file, edge)
            if (small != null) runOnUiThread {
                picture.setImageBitmap(small)
                view.findViewById<View>(R.id.file_name).visibility = View.GONE
            }
        }
        return view
    }

    private fun say(message: Int) = Toast.makeText(this, message, Toast.LENGTH_LONG).show()

    /** Runs [work]; a failure is logged without what the user wrote. */
    private fun <T> attempt(work: () -> T): T? = try {
        work()
    } catch (error: Exception) {
        android.util.Log.e("Frostflake", "capture: ${error.javaClass.simpleName}")
        null
    }

    companion object {
        private var current = WeakReference<CaptureActivity>(null)

        /** Saves a capture left behind another app for as long as the job waits. Not one whose camera is still open. */
        fun saveForgotten() {
            val screen = current.get() ?: return
            val hidden = if (screen.hiddenAt == 0L) 0 else SystemClock.elapsedRealtime() - screen.hiddenAt
            if (hidden >= CaptureJob.LATER - 60_000L && screen.photo == null) screen.finish()
        }

        private const val UNSEEN = WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
        private const val LONGEST_LEAVE = 4_000L
        const val ACTION_CAPTURE = "cz.frostflake.desktop.CAPTURE"
        const val ACTION_PHOTO = "cz.frostflake.desktop.CAPTURE_PHOTO"
        /** Text the app's own add sheet hands over. */
        const val EXTRA_TEXT = "text"
        private const val KEY_ID = "id"
        private const val KEY_PHOTO = "photo"
        private const val REQUEST_PHOTO = 1

        fun intent(context: Context, action: String): Intent = Intent(context, CaptureActivity::class.java)
            .setAction(action).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

        /** The phone's camera app, writing straight into [file]. This app needs no camera permission for it. */
        fun cameraIntent(context: Context, file: File): Intent {
            val uri = CaptureEntry.uri(context, file)
            return Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, uri)
                .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
                .apply { clipData = ClipData.newRawUri(null, uri) }
        }

        private fun thumbnail(file: File, edge: Int): Bitmap? {
            val size = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeFile(file.path, size)
            if (size.outWidth <= 0) return null
            var sample = 1
            while (minOf(size.outWidth, size.outHeight) / (sample * 2) >= edge) sample *= 2
            return BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = sample })
        }
    }
}
