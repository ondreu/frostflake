package dev.frostflake.Frostflake

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.MediaStore
import android.text.Editable
import android.text.format.DateUtils
import android.text.TextWatcher
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import java.io.File
import java.io.FileInputStream
import java.lang.ref.WeakReference
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Quick capture without the rest of the app: one field with the keyboard up.
 * What is typed is on disk as it is typed. Closing the screen in any way saves
 * it; only the cross throws it away, and it asks first.
 */
class CaptureActivity : Activity() {
    @Volatile private lateinit var entry: CaptureEntry
    private lateinit var field: EditText
    private lateinit var strip: LinearLayout
    private lateinit var save: TextView
    /** The name of the file the camera app is filling, while it is open. */
    private var photo: String? = null
    /** The camera is about to open: a second tap must not open another. */
    private var opening = false
    private var receiving = 0
    /** Saved or thrown away: nothing may write this entry again. */
    @Volatile private var closed = false
    /** Saved and out of sight, only waiting to say how it went. */
    private var leaving = false
    /** When this screen went out of sight, by the clock that never jumps; 0 while it is in sight. */
    private var hiddenAt = 0L
    /** Closed, but not yet known to be safely on disk. */
    private var handing = false
    /** The last write failed: these words are on this screen only. */
    @Volatile private var failed = false
    /** False while a screen Android brought back does not know whether its capture is still waiting. */
    private var claimed = true
    /** The camera's answer to a screen that is not [claimed] yet. */
    private var answer: Int? = null
    /** Shares that arrived while the capture before them is being written. */
    private val next = ArrayDeque<Intent>()
    private var refused: List<FrostflakeCore.Refused> = emptyList()
    private val main = Handler(Looper.getMainLooper())
    private val leave = Runnable { super.finish() }
    private val writing = AtomicBoolean(false)
    @Volatile private var latest = ""
    /** The words of the capture handed over last. */
    private var handed = ""
    /** The microphone is open for this capture. */
    private var dictating: Dictating? = null
    private var dictated = Dictated(0)
    /** The sound being recorded for this capture. */
    private var recording: Recording? = null
    private var ticks = 0
    private val tick = Runnable { showRecording() }
    /** The text is changing because words were heard, not because the user types. */
    private var placing = false
    /** The phone's own recognizer does not know the language, so Android's speech service is next. */
    private var phoneCannot = false

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        // Brought back by Android. The intent was dealt with the first time:
        // when its capture has gone to the Inbox meanwhile, nothing is left to
        // do here, and doing it again would make a second note.
        val before = state?.getString(KEY_ID)?.let { CaptureEntry.open(this, it) }
        val unsaved = if (state?.getBoolean(KEY_FAILED) == true) state.getString(KEY_TEXT) else null
        // Closed in onResume: a share or a tap may have brought it back, and
        // Android would drop that for a screen that is already finishing.
        closed = state != null && before == null && unsaved.isNullOrBlank()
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
        findViewById<ImageButton>(R.id.capture_dictate).setOnClickListener { dictate() }
        findViewById<ImageButton>(R.id.capture_record).setOnClickListener { record() }
        findViewById<ImageButton>(R.id.recording_pause).setOnClickListener { pauseOrResume() }
        findViewById<View>(R.id.recording_stop).setOnClickListener { stopRecording() }
        findViewById<View>(R.id.recording_delete).setOnClickListener { askToDelete() }
        findViewById<ImageButton>(R.id.capture_discard).setOnClickListener { askToDiscard() }

        entry = before ?: CaptureEntry.create(this)
        photo = if (before == null) null else state?.getString(KEY_PHOTO)
        // What was on screen can be newer than what is on disk.
        latest = if (closed) "" else state?.getString(KEY_TEXT) ?: entry.text()
        failed = !unsaved.isNullOrBlank()
        // The text is ours to bring back, not Android's: it may be in the Inbox.
        field.isSaveEnabled = false
        field.setText(latest)
        field.setSelection(latest.length)
        field.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(text: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(text: CharSequence?, start: Int, before: Int, count: Int) = Unit
            override fun afterTextChanged(text: Editable?) {
                // Typing takes over: the next words would land in the middle of it.
                if (!placing) stopDictating()
                keep()
            }
        })
        findViewById<View>(R.id.capture_refused).setOnClickListener { askAboutRefused() }
        findViewById<View>(R.id.capture_where).setOnClickListener { chooseNotebook() }
        showNotebook()
        showFiles()
        field.requestFocus()
        if (before != null) claim(before) else if (state != null && !closed) keep()
        CaptureEntry.work.execute {
            // A capture an earlier, killed screen left behind goes to the Inbox now.
            val result = attempt { FrostflakeCore.collect(applicationContext) }
            main.post { showRefused(result) }
        }
        if (state == null) handle(intent)
    }

    override fun onResume() {
        super.onResume()
        // Its capture is in the Inbox, and nothing new came with it.
        if (closed && !handing && !leaving) super.finish()
    }

    /** Asks for the entry back; the job may be saving it at this very moment. */
    private fun claim(entry: CaptureEntry) {
        claimed = false
        field.isEnabled = false
        CaptureEntry.work.execute {
            val ours = attempt { FrostflakeCore.claim(applicationContext, entry.id) } == true
            main.post {
                if (isFinishing && ours) CaptureEntry.work.execute { entry.release() }
                if (isDestroyed || isFinishing) return@post
                claimed = true
                field.isEnabled = true
                if (ours) {
                    keep()
                    answer?.let { photographed(it) }
                    showFiles()
                } else if (failed) {
                    // Saved without the last words, which only this screen has.
                    this.entry = CaptureEntry.create(this).follow(entry)
                    photo = null
                    keep()
                    showFiles()
                } else {
                    closed = true
                    photo = null
                    handed = latest
                    if (next.isEmpty()) {
                        super.finish()
                        return@post
                    }
                    begin()
                }
                answer = null
                showKeyboard()
                handleNext()
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (handing || !claimed) {
            next.add(intent)
            show()
        } else if (closed) {
            show()
            begin()
            handle(intent)
        } else if (isShare(intent) && !isEmpty()) {
            // A share is a capture of its own, once the one in progress is safe.
            next.add(intent)
            commit()
        } else {
            handle(intent)
        }
    }

    /** A new, empty capture on this screen. */
    private fun begin() {
        // Typed while the one before was being written.
        val typed = field.text.toString()
        entry = CaptureEntry.create(this)
        // The old words must not be written into the new entry.
        latest = ""
        closed = false
        failed = false
        field.setText(if (typed.startsWith(handed)) typed.drop(handed.length) else typed)
        field.setSelection(field.text.length)
        showNotebook()
        showFiles()
    }

    private fun handleNext() {
        val waiting = next.toList()
        next.clear()
        waiting.firstOrNull()?.let { handle(it) }
        waiting.drop(1).forEach { onNewIntent(it) }
    }

    override fun onSaveInstanceState(state: Bundle) {
        super.onSaveInstanceState(state)
        state.putString(KEY_ID, if (closed && !handing) null else entry.id)
        state.putString(KEY_PHOTO, photo)
        state.putBoolean(KEY_FAILED, failed)
        // Android refuses a state much over half a megabyte; the text is on disk as well.
        if (!closed || handing) latest.takeIf { it.length < 100_000 }?.let { state.putString(KEY_TEXT, it) }
    }

    override fun onPause() {
        super.onPause()
        // The microphone is open only while the screen that says so is in front.
        stopDictating()
        // Android gives an app that is not in front no sound: it would record silence.
        if (!isFinishing) recording?.takeIf { !it.paused }?.let {
            attempt { it.pause() }
            showRecording()
            say(R.string.frostflake_record_away)
        }
        if (closed || !claimed) return
        if (isFinishing) {
            commit()
        } else if (!isEmpty()) {
            val (entry, text) = entry to latest
            CaptureEntry.words.execute {
                val written = attempt { entry.write(text, ready = false, durable = true) } != null
                main.post { written(entry, written, aloud = true) }
            }
            // Left open and forgotten, or killed: the job finds it.
            CaptureJob.schedule(this, CaptureJob.LATER)
        }
    }

    /**
     * Every way out of this screen. It disappears at once, but its window stays
     * until the save is done: a write that fails brings it back, and Android
     * drops the message of an app that is no longer in front.
     */
    override fun finish() {
        if (leaving || handing) return
        if (!claimed || closed || isEmpty()) {
            if (claimed) commit()
            super.finish()
            return
        }
        leaving = true
        commit()
        window.addFlags(UNSEEN)
        window.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
        findViewById<View>(R.id.capture_scrim).visibility = View.GONE
        WindowCompat.getInsetsController(window, field).hide(WindowInsetsCompat.Type.ime())
    }

    /** Back in sight, for a new capture or for one that was not written. */
    private fun show() {
        if (!leaving) return
        leaving = false
        main.removeCallbacks(leave)
        window.clearFlags(UNSEEN)
        window.addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
        findViewById<View>(R.id.capture_scrim).visibility = View.VISIBLE
        showKeyboard()
    }

    override fun onStart() {
        super.onStart()
        hiddenAt = 0
        current = WeakReference(this)
    }

    override fun onDestroy() {
        // Replaced by Android: the next screen finds the file in the capture.
        stopRecording()
        super.onDestroy()
    }

    override fun onStop() {
        super.onStop()
        hiddenAt = SystemClock.elapsedRealtime()
    }

    /** One tap to typing, also when the keyboard was put away over an open sheet. */
    private fun showKeyboard() {
        field.requestFocus()
        // Asked directly: after Back the insets still count the keyboard as shown, and do nothing.
        field.post { getSystemService(InputMethodManager::class.java).showSoftInput(field, 0) }
    }

    private fun isShare(intent: Intent) = intent.action == Intent.ACTION_SEND || intent.action == Intent.ACTION_SEND_MULTIPLE

    private fun handle(intent: Intent) {
        if (isShare(intent)) {
            receive(intent)
            return
        }
        // A capture already begun stays where its screen said.
        if (isEmpty()) {
            val known = entry.aim(intent.getStringExtra(EXTRA_PLACE).orEmpty(), intent.getStringExtra(EXTRA_VAULT).orEmpty())
            if (!known) say(R.string.frostflake_capture_vault_gone)
            showNotebook()
        }
        intent.getStringExtra(EXTRA_TEXT)?.takeIf { it.isNotEmpty() }?.let { add(it) }
        if (intent.action == ACTION_PHOTO) takePhoto() else showKeyboard()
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
        keep()
        showState()
        CaptureEntry.work.execute {
            val places = attempt { entry.expect(uris.size) }
            // Android takes the permission back when this screen closes, so
            // every stream is opened before the first is copied.
            val shared = uris.map { CaptureEntry.openShared(applicationContext, it) }
            val problems = shared.mapIndexedNotNull { at, file ->
                if (places != null) {
                    entry.receive(places[at], file)
                } else {
                    attempt { file.source?.close() }
                    getString(R.string.frostflake_capture_file_failed, file.name)
                }
            }
            main.post {
                receiving -= 1
                // Android may have replaced this screen during the copy.
                val screen = if (isDestroyed) current.get() else this
                if (screen == null || screen.closed || screen.entry.id != entry.id) {
                    // Closed meanwhile: the note names these files.
                    if (problems.isNotEmpty()) Toast.makeText(applicationContext, problems.joinToString("\n"), Toast.LENGTH_LONG).show()
                    return@post
                }
                if (problems.isNotEmpty()) {
                    screen.add(problems.joinToString("\n"))
                    if (places != null) CaptureEntry.words.execute {
                        val said = attempt { entry.write(screen.latest, ready = false, durable = false) } != null
                        if (said) CaptureEntry.work.execute { entry.forget(places) }
                    }
                }
                screen.showFiles()
            }
        }
    }

    /** The microphone button: starts dictation, asking only for what is still missing, or ends it. */
    private fun dictate() {
        dictating?.let { it.finish(); return }
        if (closed || !claimed || recording != null) return
        val settings = getSharedPreferences(DICTATION, Context.MODE_PRIVATE)
        val way = dictationWay(Dictating.onPhone(this), phoneCannot, Dictating.service(this), settings.getBoolean(MAY_LEAVE, false))
        when (way) {
            DictationWay.NONE -> { say(if (phoneCannot) R.string.frostflake_dictate_language else R.string.frostflake_dictate_none); return }
            DictationWay.ASK -> {
                AlertDialog.Builder(this)
                    .setTitle(R.string.frostflake_dictate_leaves_title)
                    .setMessage(R.string.frostflake_dictate_leaves)
                    .setNegativeButton(android.R.string.cancel, null)
                    .setPositiveButton(R.string.frostflake_dictate) { _, _ ->
                        settings.edit().putBoolean(MAY_LEAVE, true).apply()
                        dictate()
                    }
                    .show()
                return
            }
            else -> Unit
        }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQUEST_MICROPHONE)
            return
        }
        // A word the keyboard is still composing is finished first.
        field.clearComposingText()
        getSystemService(InputMethodManager::class.java).restartInput(field)
        dictated = Dictated(field.selectionEnd.coerceAtLeast(0))
        val started = attempt {
            Dictating(this, way == DictationWay.ON_PHONE, ::place, ::dictationEnded).also {
                dictating = it
                it.start()
            }
        }
        if (started == null) dictationEnded(DictationEnd.FAILED) else showDictating()
    }

    /** Puts words where dictation began; they are on disk as they come. */
    private fun place(words: String, final: Boolean) {
        val edit = dictated.hear(field.text, words)
        if (edit != null) {
            placing = true
            field.text.replace(edit.start, edit.end, edit.words)
            field.setSelection(edit.after)
            placing = false
        }
        if (final) dictated.settle()
    }

    private fun dictationEnded(how: DictationEnd?) {
        stopDictating()
        when (how) {
            null, DictationEnd.QUIET -> Unit
            DictationEnd.NOTHING_HEARD -> say(R.string.frostflake_dictate_silence)
            DictationEnd.OFFLINE -> say(R.string.frostflake_dictate_offline)
            DictationEnd.LOCKED -> say(R.string.frostflake_dictate_locked)
            DictationEnd.FAILED -> say(R.string.frostflake_dictate_failed)
            DictationEnd.OTHER_SERVICE -> {
                phoneCannot = true
                dictate()
            }
        }
    }

    /** Closes the microphone; the words so far stay. */
    private fun stopDictating() {
        val open = dictating ?: return
        dictating = null
        open.cancel()
        showDictating()
    }

    private fun showDictating() {
        val button = findViewById<ImageButton>(R.id.capture_dictate)
        button.isActivated = dictating != null
        button.contentDescription = getString(if (dictating != null) R.string.frostflake_dictate_stop else R.string.frostflake_dictate)
        showState()
    }

    /** The microphone is asked for here, and only now. */
    private fun record() {
        if (closed || !claimed || opening || recording != null) return
        if (!Recording.microphone(this)) { say(R.string.frostflake_record_none); return }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQUEST_RECORDING)
            return
        }
        stopDictating()
        opening = true
        val (entry, text) = entry to latest
        CaptureEntry.words.execute {
            // The entry first: without it a recording that is cut off would belong to nothing.
            val file = attempt {
                entry.write(text, ready = false, durable = true)
                entry.newRecording()
            }
            main.post {
                opening = false
                when {
                    this.entry !== entry || closed || isDestroyed || hiddenAt != 0L -> file?.delete()
                    file == null -> written(entry, false, aloud = true)
                    else -> {
                        val started = attempt { Recording(this, file, ::recordingEnded).also { it.start() } }
                        if (started == null) {
                            file.delete()
                            say(R.string.frostflake_record_failed)
                        } else {
                            recording = started
                            // A dark screen would put this one behind, and the recording with it.
                            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                            showRecording()
                            showState()
                        }
                    }
                }
            }
        }
    }

    private fun recordingEnded() {
        stopRecording()
        say(R.string.frostflake_record_ended)
    }

    private fun pauseOrResume() {
        val open = recording ?: return
        if (attempt { if (open.paused) open.resume() else open.pause() } == null) recordingEnded() else showRecording()
    }

    /** Ends the recording; what there is of it stays with the capture. */
    private fun stopRecording() {
        val open = recording ?: return
        recording = null
        open.stop()
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        showRecording()
        showFiles()
    }

    private fun askToDelete() {
        val open = recording ?: return
        AlertDialog.Builder(this)
            .setMessage(R.string.frostflake_record_delete_question)
            .setNegativeButton(R.string.frostflake_record_keep, null)
            .setPositiveButton(R.string.frostflake_capture_discard) { _, _ ->
                // It may have ended, and been saved, under the question.
                if (recording === open) {
                    stopRecording()
                    entry.removeFile(open.file)
                    showFiles()
                }
            }
            .show()
    }

    private fun showRecording() {
        main.removeCallbacks(tick)
        val open = recording
        findViewById<View>(R.id.capture_recording).visibility = if (open == null) View.GONE else View.VISIBLE
        for (id in listOf(R.id.capture_dictate, R.id.capture_record)) findViewById<View>(id).apply {
            isEnabled = open == null
            alpha = if (open == null) 1f else 0.5f
        }
        if (open == null) return
        // Ten times a second, but a screen reader hears of it only when it changed.
        val time = DateUtils.formatElapsedTime(open.seconds)
        findViewById<TextView>(R.id.recording_time).apply { if (!text.contentEquals(time)) text = time }
        findViewById<ProgressBar>(R.id.recording_level).progress = open.level()
        val button = findViewById<ImageButton>(R.id.recording_pause)
        button.setImageResource(if (open.paused) R.drawable.frostflake_ic_record else R.drawable.frostflake_ic_pause)
        button.contentDescription = getString(if (open.paused) R.string.frostflake_record_resume else R.string.frostflake_record_pause)
        if (open.paused) return
        // To the disk every two seconds, for a phone that loses its power.
        ticks += 1
        if (ticks % 20 == 0) CaptureEntry.words.execute { attempt { FileInputStream(open.file).use { it.fd.sync() } } }
        if (!open.writes()) { recordingEnded(); return }
        main.postDelayed(tick, 100)
    }

    private fun takePhoto() {
        if (closed || !claimed || opening) return
        opening = true
        val (entry, text) = entry to latest
        CaptureEntry.words.execute {
            // Durable before the camera: Android may kill this app while the
            // camera is in front, and the entry must be there to come back to.
            val file = attempt {
                entry.write(text, ready = false, durable = true)
                entry.newPhoto()
            }
            main.post {
                opening = false
                if (this.entry !== entry || closed || isDestroyed) file?.delete()
                else if (file == null) written(entry, false, aloud = true)
                else openCamera(file)
            }
        }
    }

    private fun openCamera(file: File) {
        photo = file.name
        if (cameraLocked(this)) {
            requestPermissions(arrayOf(Manifest.permission.CAMERA), REQUEST_CAMERA)
            return
        }
        // Killed before it could save its state, this screen never comes back.
        CaptureJob.schedule(this, CaptureJob.LATER)
        try {
            @Suppress("DEPRECATION")
            startActivityForResult(cameraIntent(this, file), REQUEST_PHOTO)
        } catch (error: Exception) {
            file.delete()
            photo = null
            say(if (error is ActivityNotFoundException) R.string.frostflake_capture_no_camera else R.string.frostflake_capture_photo_failed)
        }
    }

    override fun onRequestPermissionsResult(request: Int, permissions: Array<String>, results: IntArray) {
        super.onRequestPermissionsResult(request, permissions, results)
        if (request == REQUEST_MICROPHONE) {
            // Android drops a question that was interrupted: no answer is not a no.
            if (results.isEmpty()) return
            if (results[0] == PackageManager.PERMISSION_GRANTED) dictate() else say(R.string.frostflake_dictate_locked)
            return
        }
        if (request == REQUEST_RECORDING) {
            if (results.isEmpty()) return
            if (results[0] == PackageManager.PERMISSION_GRANTED) record() else say(R.string.frostflake_record_locked)
            return
        }
        if (request != REQUEST_CAMERA) return
        // Brought back by Android meanwhile: the camera is one more tap away.
        if (!claimed) { answer = RESULT_CANCELED; return }
        val file = photo?.let { entry.photo(it) } ?: return
        if (!cameraLocked(this)) { openCamera(file); return }
        file.delete()
        photo = null
        say(R.string.frostflake_capture_camera_locked)
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(request: Int, result: Int, data: Intent?) {
        @Suppress("DEPRECATION")
        super.onActivityResult(request, result, data)
        if (request != REQUEST_PHOTO) return
        if (claimed) photographed(result) else answer = result
    }

    private fun photographed(result: Int) {
        val file = photo?.let { entry.photo(it) } ?: return
        photo = null
        if (result == RESULT_OK) {
            if (attempt { entry.keepPhoto(file) } != true) say(R.string.frostflake_capture_photo_failed)
        } else {
            file.delete()
        }
        showFiles()
    }

    /** Writes the newest text; typing faster than the disk skips states in between. */
    private fun keep() {
        latest = field.text.toString()
        showState()
        if (closed || !claimed || !writing.compareAndSet(false, true)) return
        CaptureEntry.words.execute {
            writing.set(false)
            val entry = entry
            if (closed) return@execute
            val written = attempt { entry.write(latest, ready = false, durable = false) } != null
            main.post { written(entry, written, aloud = false) }
        }
    }

    /** What the disk said about the text of [entry]. While it says no, the screen does too. */
    private fun written(entry: CaptureEntry, ok: Boolean, aloud: Boolean) {
        if (this.entry !== entry || closed) return
        failed = !ok
        showState()
        if (failed && aloud) say(R.string.frostflake_capture_not_saved)
    }

    private fun isEmpty() = latest.isBlank() && receiving == 0 && recording == null && !entry.holdsFiles

    /**
     * Hands the capture over, once its words are durably on disk. If they
     * cannot be, nothing is handed over: the screen keeps them and says so.
     */
    private fun commit() {
        stopDictating()
        stopRecording()
        if (closed) return
        val (entry, text, app) = Triple(entry, latest, applicationContext)
        val copying = receiving > 0
        closed = true
        if (isEmpty()) {
            discard()
            return
        }
        handing = true
        handed = text
        CaptureJob.schedule(app, CaptureJob.SOON)
        CaptureEntry.words.execute {
            // While files are being copied the entry is not ready for anyone else.
            val safe = attempt { entry.write(text, ready = !copying && !entry.incomplete, durable = true) } != null
            // First in line on the main thread: a share waiting for this must be
            // taken up before the result below may close the screen.
            main.post { handedOver(entry, safe) }
            // Behind any file still being copied, because this thread takes them in order.
            if (safe) CaptureEntry.work.execute {
                entry.release()
                val result = attempt { FrostflakeCore.collect(app) }
                if (result != null && result.waiting == 0) CaptureJob.cancel(app)
                // It may be in a note that a widget shows.
                if (result != null && result.saved > 0) TaskWidgetJob.soon(app, 0)
                val message = entry.outcome(result)
                main.post {
                    Toast.makeText(app, message, Toast.LENGTH_LONG).show()
                    showRefused(result)
                    if (leaving && this.entry === entry) {
                        main.removeCallbacks(leave)
                        leave.run()
                    }
                }
            }
        }
    }

    private fun handedOver(entry: CaptureEntry, safe: Boolean) {
        handing = false
        if (safe) {
            failed = false
            if (next.isNotEmpty()) {
                show()
                begin()
                handleNext()
            } else if (leaving) {
                main.postDelayed(leave, LONGEST_LEAVE)
            }
            return
        }
        closed = false
        written(entry, false, aloud = true)
        if (isDestroyed || isFinishing && !leaving) {
            // No screen to come back to: at least what was written before is saved.
            CaptureEntry.work.execute { entry.release() }
            return
        }
        show()
        // Not a capture of its own then: it joins the one that could not leave.
        handleNext()
    }

    /** Behind the writes and copies still under way, or they would bring the entry back. */
    private fun discard() {
        val entry = entry
        CaptureEntry.words.execute {
            CaptureEntry.work.execute {
                entry.discard()
                entry.release()
            }
        }
    }

    private fun askToDiscard() {
        stopDictating()
        if (isEmpty()) {
            finish()
            return
        }
        AlertDialog.Builder(this)
            .setMessage(R.string.frostflake_capture_discard_question)
            .setNegativeButton(R.string.frostflake_capture_keep, null)
            .setPositiveButton(R.string.frostflake_capture_discard) { _, _ ->
                stopRecording()
                closed = true
                discard()
                finish()
            }
            .show()
    }

    private fun showNotebook() {
        val name = entry.notebook()?.name
        val where = findViewById<TextView>(R.id.capture_where)
        where.text = if (name == null) getString(R.string.frostflake_capture_no_notebook) else getString(if (entry.isDaily) R.string.frostflake_capture_where_daily else R.string.frostflake_capture_where, name)
        save.setText(if (entry.isDaily) R.string.frostflake_capture_save_daily else R.string.frostflake_capture_save)
        // Not a button while there is nothing else to choose.
        where.isClickable = choices().any { it.id != entry.notebook()?.id }
        where.isFocusable = where.isClickable
    }

    private fun choices() = CaptureEntry.notebooks(this).filter { it.writable }

    /** The Inbox of another notebook, for this capture only. */
    private fun chooseNotebook() {
        if (closed || !claimed) return
        val entry = entry
        val notebooks = choices()
        val names = notebooks.map { if (it.here) it.name else getString(R.string.frostflake_capture_choice_away, it.name) }
        AlertDialog.Builder(this)
            .setTitle(if (entry.isDaily) R.string.frostflake_capture_choose_daily else R.string.frostflake_capture_choose)
            .setSingleChoiceItems(names.toTypedArray(), notebooks.indexOfFirst { it.id == entry.notebook()?.id }) { dialog, at ->
                dialog.dismiss()
                // Another capture may have taken this one's place under the question.
                if (this.entry === entry && !closed) {
                    entry.choose(notebooks[at])
                    showNotebook()
                    if (!isEmpty()) keep()
                }
            }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    private fun showState() {
        save.isEnabled = !isEmpty()
        save.alpha = if (save.isEnabled) 1f else 0.5f
        val state = findViewById<TextView>(R.id.capture_state)
        val listening = dictating
        state.visibility = if (failed || receiving > 0 || listening != null) View.VISIBLE else View.GONE
        state.setText(when {
            failed -> R.string.frostflake_capture_not_saved
            listening != null -> if (listening.onPhone) R.string.frostflake_dictate_here else R.string.frostflake_dictate_away
            else -> R.string.frostflake_capture_receiving
        })
    }

    private fun showFiles() {
        showState()
        strip.removeAllViews()
        val files = entry.files().filter { it != recording?.file }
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

    private fun showRefused(result: FrostflakeCore.Collected?) {
        if (isDestroyed || result == null) return
        refused = result.refused
        val row = findViewById<TextView>(R.id.capture_refused)
        row.visibility = if (refused.isEmpty()) View.GONE else View.VISIBLE
        refused.firstOrNull()?.let { row.text = getString(R.string.frostflake_capture_refused, it.name) }
    }

    /** One file at a time; the next takes its place in the row. */
    private fun askAboutRefused() {
        val file = refused.firstOrNull() ?: return
        AlertDialog.Builder(this)
            .setMessage(getString(R.string.frostflake_capture_refused_why, file.name, file.problem))
            .setPositiveButton(R.string.frostflake_capture_refused_again) { _, _ ->
                CaptureEntry.work.execute {
                    val result = attempt { FrostflakeCore.retry(applicationContext, file) }
                    main.post {
                        showRefused(result)
                        val still = result == null || result.refused.any { it.id == file.id && it.file == file.file }
                        if (still) Toast.makeText(this, getString(R.string.frostflake_capture_refused_why, file.name, file.problem), Toast.LENGTH_LONG).show()
                        else say(if (result!!.waiting == 0) R.string.frostflake_capture_saved else R.string.frostflake_capture_retry)
                    }
                }
            }
            // The way out for a file no notebook will ever take.
            .setNeutralButton(R.string.frostflake_capture_refused_share) { _, _ -> share(file) }
            .setNegativeButton(R.string.frostflake_capture_discard) { _, _ ->
                AlertDialog.Builder(this)
                    .setMessage(getString(R.string.frostflake_capture_refused_discard, file.name))
                    .setNegativeButton(android.R.string.cancel, null)
                    .setPositiveButton(R.string.frostflake_capture_discard) { _, _ ->
                        CaptureEntry.work.execute {
                            attempt { FrostflakeCore.discard(applicationContext, file) }
                            val result = attempt { FrostflakeCore.collect(applicationContext) }
                            main.post { showRefused(result) }
                        }
                    }
                    .show()
            }
            .show()
    }

    private fun share(refused: FrostflakeCore.Refused) {
        val file = CaptureEntry.refusedFile(this, refused) ?: return
        val uri = CaptureEntry.uri(this, file)
        val send = Intent(Intent.ACTION_SEND)
            .setType(contentResolver.getType(uri) ?: "application/octet-stream")
            .putExtra(Intent.EXTRA_STREAM, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            .apply { clipData = ClipData.newRawUri(null, uri) }
        attempt { startActivity(Intent.createChooser(send, refused.name)) }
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
        const val ACTION_CAPTURE = "dev.frostflake.Frostflake.CAPTURE"
        const val ACTION_PHOTO = "dev.frostflake.Frostflake.CAPTURE_PHOTO"
        /** Text the app's own add sheet hands over. */
        const val EXTRA_TEXT = "text"
        /** From a widget: `daily` for today's note, and a notebook by its id. */
        const val EXTRA_PLACE = "place"
        const val EXTRA_VAULT = "vault"
        private const val KEY_ID = "id"
        private const val KEY_PHOTO = "photo"
        private const val KEY_TEXT = "text"
        private const val KEY_FAILED = "failed"
        private const val REQUEST_PHOTO = 1
        private const val REQUEST_CAMERA = 2
        private const val REQUEST_MICROPHONE = 3
        private const val REQUEST_RECORDING = 4
        private const val DICTATION = "dictation"
        /** The user was told that Android's speech service may send speech away, and agreed. */
        private const val MAY_LEAVE = "may_leave"

        /** The app has the camera permission to scan another device's code, and
         *  Android then wants it for the camera app as well. */
        fun cameraLocked(activity: Activity): Boolean =
            activity.checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED

        fun intent(context: Context, action: String): Intent = Intent(context, CaptureActivity::class.java)
            .setAction(action).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

        /** The phone's camera app, writing straight into [file]. Only once [cameraLocked] says no. */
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
