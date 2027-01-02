package dev.frostflake.Frostflake

import android.content.Context
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.Executors

/**
 * One capture on disk, from its first character until the Rust core has it in
 * the Inbox. The folder layout is described in captures.rs, which reads it.
 */
class CaptureEntry private constructor(
    private val context: Context,
    val id: String,
    private val created: String,
    /** The notebook named on the screen; null when there was none. */
    @Volatile private var vault: String?,
    /** The user picked it. */
    @Volatile private var chosen: Boolean,
    /** `daily` for the note of its day, else the Inbox. */
    @Volatile private var place: String,
) {
    private val folder = File(root(context), id)
    private val files = File(folder, "files")
    private val camera = File(folder, "camera")
    private val incoming = File(folder, "incoming")

    @Volatile private var live = false

    val exists: Boolean get() = File(folder, ENTRY).isFile
    /** Whether a shared file is still being copied, or was cut short. */
    val incomplete: Boolean get() = !incoming.list().isNullOrEmpty()
    /** Anything besides words that must reach the Inbox. */
    val holdsFiles: Boolean get() = incomplete || files().isNotEmpty() || camera.listFiles().orEmpty().any { it.length() > 0 }

    /** Before the first byte: what is not marked as on screen, the app may save at any moment. */
    private fun mark() {
        if (live) return
        FrostflakeCore.setLive(id, true)
        live = true
    }

    /** Off the screen: from now on the entry can be saved. */
    fun release() {
        FrostflakeCore.setLive(id, false)
        live = false
    }

    /**
     * Replaces the text, or throws and leaves what was there. Without [durable] the bytes survive the app being
     * killed; with it they also survive the phone losing power.
     */
    fun write(text: String, ready: Boolean, durable: Boolean) {
        mark()
        if (!folder.isDirectory && !folder.mkdirs() && !folder.isDirectory) throw IOException("no folder for the capture")
        val json = JSONObject().put("text", text).put("created", created).put("ready", ready).put("vault", vault ?: "").put("chosen", chosen).put("place", place).toString()
        val temporary = File(folder, ".$ENTRY.tmp")
        FileOutputStream(temporary).use { stream ->
            stream.write(json.toByteArray(Charsets.UTF_8))
            if (durable) stream.fd.sync()
        }
        if (!temporary.renameTo(File(folder, ENTRY))) throw IOException("the capture was not written")
    }

    fun text(): String = try {
        JSONObject(File(folder, ENTRY).readText()).optString("text")
    } catch (error: Exception) {
        ""
    }

    /** Photos and shared files, in the order they came. */
    fun files(): List<File> = files.listFiles()?.sortedBy { it.name } ?: emptyList()

    /** An empty file for the camera app to fill. */
    fun newPhoto(): File {
        mark()
        camera.mkdirs()
        val stamp = SimpleDateFormat("yyyy-MM-dd HH.mm.ss", Locale.US).format(Date())
        return File(camera, numbered("Photo $stamp.jpg")).apply { createNewFile() }
    }

    fun photo(name: String) = File(camera, name)

    /**
     * An empty file for a recording. It stands among the finished files from the
     * start: cut off by a crash it still plays, and goes to the Inbox as it is.
     */
    fun newRecording(): File {
        mark()
        files.mkdirs()
        val stamp = SimpleDateFormat("yyyyMMddHHmmss", Locale.US).format(Date())
        return File(files, numbered("Recording $stamp.${Recording.extension}")).apply { createNewFile() }
    }

    /** The camera is done: true when it left a photo, which now belongs to the capture. */
    fun keepPhoto(photo: File): Boolean {
        if (photo.length() == 0L) {
            photo.delete()
            return false
        }
        FileInputStream(photo).use { it.fd.sync() }
        files.mkdirs()
        return photo.renameTo(File(files, photo.name))
    }

    /** A place for each file about to come, so one that never does is missed and named. */
    fun expect(count: Int): List<File> {
        mark()
        incoming.mkdirs()
        files.mkdirs()
        return List(count) {
            File(incoming, numbered("Shared file")).apply { if (!createNewFile()) throw IOException("no place for a shared file") }
        }
    }

    /**
     * Copies one shared stream into its [place]; returns what the user should
     * know when it could not be taken. Then the place stays until [forget]:
     * should the words never reach the text, the note still names the file.
     */
    fun receive(place: File, shared: Shared): String? {
        val copy = File(incoming, place.name.substringBefore(' ') + " " + shared.name)
        val named = place.renameTo(copy)
        val source = shared.source
        if (!named || source == null) {
            source?.close()
            return context.getString(R.string.frostflake_capture_file_failed, shared.name)
        }
        var total = 0L
        try {
            source.use {
                FileInputStream(it.fileDescriptor).use { input ->
                    FileOutputStream(copy).use { output ->
                        val buffer = ByteArray(64 * 1024)
                        while (total <= MAX_FILE) {
                            val read = input.read(buffer)
                            if (read < 0) break
                            total += read
                            output.write(buffer, 0, read)
                        }
                        output.fd.sync()
                    }
                }
            }
            if (total <= MAX_FILE && copy.renameTo(File(files, copy.name))) return null
        } catch (error: IOException) {
            // Said below; the original is still in the app it came from.
        }
        // Half a file is of no use and takes the room other captures need.
        try { FileOutputStream(copy).close() } catch (error: IOException) { }
        val words = if (total > MAX_FILE) R.string.frostflake_capture_file_large else R.string.frostflake_capture_file_failed
        return context.getString(words, shared.name)
    }

    /** The text now says what became of the files in these places. */
    fun forget(places: List<File>) {
        val numbers = places.map { it.name.substringBefore(' ') }
        incoming.listFiles()?.filter { it.name.substringBefore(' ') in numbers }?.forEach { it.delete() }
    }

    fun removeFile(file: File) {
        if (file.parentFile == files) file.delete()
    }

    /** The notebook this capture goes to, as captures.rs chooses it. */
    fun notebook(): Notebook? = notebooks(context).firstOrNull { it.id == vault } ?: opened(context)

    /** Another notebook for this capture only; the next write puts it on disk. The app keeps the one it has open. */
    fun choose(notebook: Notebook) {
        vault = notebook.id
        chosen = true
    }

    val isDaily: Boolean get() = place == "daily"

    /** Where a widget sends this capture: to today's note or the Inbox, of its own notebook if it has one. False when that is gone. */
    fun aim(place: String, vault: String): Boolean {
        this.place = if (place == "daily") "daily" else "inbox"
        if (vault.isEmpty()) return true
        choose(notebooks(context).firstOrNull { it.id == vault } ?: return false)
        return true
    }

    /** Goes where [other] was to go: a new entry for the words of one that is saved already. */
    fun follow(other: CaptureEntry): CaptureEntry = apply {
        place = other.place
        vault = other.vault
        chosen = other.chosen
    }

    /** What to tell the user after a pass over the queue: about this capture, not about others still waiting. */
    fun outcome(result: FrostflakeCore.Collected?): String {
        val refused = result?.refused?.firstOrNull { it.id == id }
        return when {
            refused != null -> context.getString(if (isDaily) R.string.frostflake_capture_saved_daily_without else R.string.frostflake_capture_saved_without, refused.name)
            result != null && !exists && isDaily -> context.getString(if (result.noDay) R.string.frostflake_capture_no_day else R.string.frostflake_capture_saved_daily)
            result != null && !exists -> notebook()?.takeIf { chosen }
                ?.let { context.getString(R.string.frostflake_capture_saved_in, it.name) } ?: context.getString(R.string.frostflake_capture_saved)
            result?.problem?.startsWith("no_vault") == true -> context.getString(R.string.frostflake_capture_waiting)
            result?.problem?.startsWith("vault_") == true -> context.getString(R.string.frostflake_capture_away)
            else -> context.getString(R.string.frostflake_capture_retry)
        }
    }

    /** Only for a capture the user threw away or that never held anything. */
    fun discard() {
        folder.deleteRecursively()
    }

    private fun numbered(name: String): String {
        val used = (files.list()?.toList() ?: emptyList()) + (camera.list() ?: emptyArray()) + (incoming.list() ?: emptyArray())
        val last = used.mapNotNull { it.substringBefore(' ').toIntOrNull() }.maxOrNull() ?: 0
        return String.format(Locale.US, "%02d %s", last + 1, name)
    }

    /** A shared stream, opened while Android still lets us read it. */
    class Shared(val name: String, val source: ParcelFileDescriptor?)

    companion object {
        private const val ENTRY = "capture.json"
        /** The largest shared file; captures.rs has the same. */
        private const val MAX_FILE = 2L * 1024 * 1024 * 1024
        /** The text is written here, in order, and never waits behind a long copy. */
        val words = Executors.newSingleThreadExecutor { task -> Thread(task, "capture words") }
        /** Copies files and moves entries, in order. */
        val work = Executors.newSingleThreadExecutor { task -> Thread(task, "captures") }

        fun root(context: Context) = File(context.filesDir, "captures")

        fun create(context: Context): CaptureEntry =
            CaptureEntry(context.applicationContext, UUID.randomUUID().toString().replace("-", ""), now(), opened(context)?.id, false, "inbox")

        /** An entry from before, or null when it is no longer waiting. */
        fun open(context: Context, id: String): CaptureEntry? = try {
            val json = JSONObject(File(File(root(context), id), ENTRY).readText())
            CaptureEntry(context.applicationContext, id, json.optString("created").ifEmpty { now() }, json.optString("vault"), json.optBoolean("chosen"), json.optString("place"))
        } catch (error: Exception) {
            null
        }

        fun uri(context: Context, file: File): Uri =
            FileProvider.getUriForFile(context, context.packageName + ".capture", file)

        /** A file from an entry whose note is saved. */
        fun refusedFile(context: Context, refused: FrostflakeCore.Refused): File? = listOf("files", "camera")
            .map { File(File(File(root(context), refused.id), it), refused.file) }.firstOrNull { it.isFile }

        fun openShared(context: Context, uri: Uri): Shared {
            var name: String? = null
            var source: ParcelFileDescriptor? = null
            // Another app may only hand over what it owns, never a path or our own files.
            val foreign = uri.scheme == "content" && uri.authority?.substringAfterLast('@')?.startsWith(context.packageName) != true
            if (foreign) {
                try {
                    context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
                        if (it.moveToFirst() && !it.isNull(0)) name = it.getString(0)
                    }
                    source = context.contentResolver.openFileDescriptor(uri, "r")
                } catch (error: Exception) {
                    // Reported by receive().
                }
            }
            return Shared(plainName(name ?: uri.lastPathSegment ?: "", context, uri), source)
        }

        /** One portable file name: the vault refuses separators and reserved characters. */
        private fun plainName(name: String, context: Context, uri: Uri): String {
            val clean = name.substringAfterLast('/').substringAfterLast('\\')
                .replace(Regex("[\\\\/:*?\"<>|#^\\[\\]\\p{Cntrl}]"), "-").trim(' ', '.')
            val base = clean.ifEmpty { "Shared file" }
            val extension = base.substringAfterLast('.', "")
            if (extension.isNotEmpty() && extension.length <= 8) {
                return base.dropLast(extension.length + 1).take(60).trimEnd() + "." + extension
            }
            val type = try { context.contentResolver.getType(uri) } catch (error: Exception) { null }
            val known = android.webkit.MimeTypeMap.getSingleton().getExtensionFromMimeType(type)
            return base.take(60).trimEnd() + if (known == null) "" else ".$known"
        }

        /** RFC 3339 with the offset and, when it has a plain name, the zone: what the core writes itself. */
        private fun now(): String {
            val zone = TimeZone.getDefault().id
            val time = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSXXX", Locale.US).format(Date())
            return if (Regex("[A-Za-z_]+(/[A-Za-z_+\\-]+)+").matches(zone)) "$time[$zone]" else time
        }

        /** The known notebooks, the one opened last first. */
        fun notebooks(context: Context): List<Notebook> = try {
            val vaults = org.json.JSONArray(File(context.dataDir, "vaults.json").readText())
            (0 until vaults.length()).map { vaults.getJSONObject(it) }.sortedByDescending { it.optLong("last_opened") }
                .map { Notebook(it.optString("id"), it.optString("name"), it.optBoolean("writable"), File(it.optString("location")).isDirectory) }
        } catch (error: Exception) {
            emptyList()
        }

        /** [here] is false while its folder cannot be reached: a capture for it waits on the phone. */
        class Notebook(val id: String, val name: String, val writable: Boolean, val here: Boolean)

        /** The notebook a new capture goes to: the writable one opened last. */
        private fun opened(context: Context): Notebook? = notebooks(context).firstOrNull { it.writable && it.here }
    }
}
