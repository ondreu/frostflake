package cz.frostflake.desktop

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
class CaptureEntry private constructor(private val context: Context, val id: String, private val created: String) {
    private val folder = File(root(context), id)
    private val files = File(folder, "files")
    private val camera = File(folder, "camera")
    private val incoming = File(folder, "incoming")

    val exists: Boolean get() = File(folder, ENTRY).isFile

    /**
     * Replaces the text. Without [durable] the bytes survive the app being
     * killed; with it they also survive the phone losing power.
     */
    fun write(text: String, ready: Boolean, durable: Boolean) {
        if (!folder.isDirectory && !folder.mkdirs() && !folder.isDirectory) throw IOException("no folder for the capture")
        val json = JSONObject().put("text", text).put("created", created).put("ready", ready).toString()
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
    fun files(): List<File> = files.listFiles { file -> file.length() > 0 }?.sortedBy { it.name } ?: emptyList()

    /** An empty file for the camera app to fill. */
    fun newPhoto(): File {
        camera.mkdirs()
        val stamp = SimpleDateFormat("yyyy-MM-dd HH.mm.ss", Locale.US).format(Date())
        return File(camera, numbered("Photo $stamp.jpg")).apply { createNewFile() }
    }

    fun photo(name: String) = File(camera, name)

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

    /** Copies one shared stream; returns what the user should know when it could not be taken. */
    fun receive(shared: Shared): String? {
        val source = shared.source ?: return context.getString(R.string.frostflake_capture_file_failed, shared.name)
        incoming.mkdirs()
        files.mkdirs()
        val copy = File(incoming, numbered(shared.name))
        try {
            var total = 0L
            source.use {
                FileInputStream(it.fileDescriptor).use { input ->
                    FileOutputStream(copy).use { output ->
                        val buffer = ByteArray(64 * 1024)
                        while (true) {
                            val read = input.read(buffer)
                            if (read < 0) break
                            total += read
                            if (total > MAX_FILE) break
                            output.write(buffer, 0, read)
                        }
                        output.fd.sync()
                    }
                }
            }
            if (total > MAX_FILE) {
                copy.delete()
                return context.getString(R.string.frostflake_capture_file_large, shared.name)
            }
            if (copy.renameTo(File(files, copy.name))) return null
        } catch (error: IOException) {
            // Said below; the original is still in the app it came from.
        }
        copy.delete()
        return context.getString(R.string.frostflake_capture_file_failed, shared.name)
    }

    fun removeFile(file: File) {
        if (file.parentFile == files) file.delete()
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
        /** The import cap every other attachment path uses. */
        private const val MAX_FILE = 64L * 1024 * 1024
        /** Everything that writes entries or moves them runs here, in order. */
        val work = Executors.newSingleThreadExecutor { task -> Thread(task, "captures") }

        fun root(context: Context) = File(context.filesDir, "captures")

        fun create(context: Context): CaptureEntry =
            CaptureEntry(context.applicationContext, UUID.randomUUID().toString().replace("-", ""), now())

        /** An entry from before, or null when it is no longer waiting. */
        fun open(context: Context, id: String): CaptureEntry? = try {
            val json = JSONObject(File(File(root(context), id), ENTRY).readText())
            CaptureEntry(context.applicationContext, id, json.optString("created").ifEmpty { now() })
        } catch (error: Exception) {
            null
        }

        fun uri(context: Context, file: File): Uri =
            FileProvider.getUriForFile(context, context.packageName + ".capture", file)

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
                return base.dropLast(extension.length + 1).take(80).trimEnd() + "." + extension
            }
            val type = try { context.contentResolver.getType(uri) } catch (error: Exception) { null }
            val known = android.webkit.MimeTypeMap.getSingleton().getExtensionFromMimeType(type)
            return base.take(80).trimEnd() + if (known == null) "" else ".$known"
        }

        /** RFC 3339 with the offset and, when it has a plain name, the zone: what the core writes itself. */
        private fun now(): String {
            val zone = TimeZone.getDefault().id
            val time = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSXXX", Locale.US).format(Date())
            return if (Regex("[A-Za-z_]+(/[A-Za-z_+\\-]+)+").matches(zone)) "$time[$zone]" else time
        }

        /** The notebook captures go to: the writable one opened last, as captures.rs chooses it. */
        fun notebook(context: Context): String? = try {
            val vaults = org.json.JSONArray(File(context.dataDir, "vaults.json").readText())
            (0 until vaults.length()).map { vaults.getJSONObject(it) }
                .filter { it.optBoolean("writable") && File(it.optString("location")).isDirectory }
                .maxByOrNull { it.optLong("last_opened") }?.optString("name")
        } catch (error: Exception) {
            null
        }
    }
}
