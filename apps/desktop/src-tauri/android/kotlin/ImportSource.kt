package dev.frostflake.Frostflake

import android.content.Context
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.provider.OpenableColumns
import java.io.File
import java.io.IOException
import org.json.JSONArray
import org.json.JSONObject

/**
 * Notes to import, copied from where the user keeps them into the app's cache:
 * the import (imports.rs) reads files, and Android gives only a document for
 * them. The original is only read. The copy goes with the import.
 */
object ImportSource {
    /** Left free for the phone, and for the notebook the import makes. */
    private const val SPARE = 200L * 1024 * 1024
    private const val DEEPEST = 60
    private val LEFT = setOf(".git", ".trash", ".obsidian/plugins", ".obsidian/themes")

    @Volatile private var stopped = false

    private class Stopped : Exception()
    private class Full : Exception()

    fun stop() {
        stopped = true
    }

    fun clear(context: Context) {
        place(context).deleteRecursively()
    }

    private fun place(context: Context) = File(context.cacheDir, "frostflake-import")

    /**
     * Copies the folder or ZIP and says where: `{"path", "name", "unread": […]}`,
     * `{"problem"}`, or `{}` when it was stopped. [told] hears how many files came.
     */
    fun copy(context: Context, from: Uri, folder: Boolean, told: (Int) -> Unit): JSONObject {
        stopped = false
        clear(context)
        val unread = JSONArray()
        return try {
            val name = clean(name(context, from, folder).ifEmpty { "Notes" }).removeSuffix(".zip")
            // The import knows a ZIP by its name.
            val to = File(place(context), if (folder) name else "$name.zip")
            if (!place(context).mkdirs()) throw IOException()
            if (folder) {
                if (!to.mkdir()) throw IOException()
                var files = 0
                walk(context, from, DocumentsContract.getTreeDocumentId(from), to, "", 0, unread) { told(++files) }
            } else if (!file(context, from, to, 0)) {
                throw IOException()
            }
            JSONObject().put("path", to.path).put("name", name).put("unread", unread)
        } catch (_: Stopped) {
            clear(context)
            JSONObject()
        } catch (_: Full) {
            clear(context)
            JSONObject().put("problem", "full")
        } catch (_: Exception) {
            // The folder is gone, on a card that was taken out, or its app does not answer.
            clear(context)
            JSONObject().put("problem", "unreadable")
        }
    }

    private class Entry(val id: String, val name: String, val folder: Boolean, val changed: Long)

    private fun walk(context: Context, tree: Uri, id: String, to: File, at: String, depth: Int, unread: JSONArray, copied: () -> Unit) {
        val columns = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE, Document.COLUMN_LAST_MODIFIED)
        val entries = ArrayList<Entry>()
        val inside = DocumentsContract.buildChildDocumentsUriUsingTree(tree, id)
        (context.contentResolver.query(inside, columns, null, null, null) ?: throw IOException()).use {
            while (it.moveToNext()) {
                entries.add(Entry(it.getString(0), it.getString(1) ?: "", it.getString(2) == Document.MIME_TYPE_DIR, it.getLong(3)))
            }
        }
        for (entry in entries) {
            if (stopped) throw Stopped()
            val target = free(to, clean(entry.name))
            val path = at + target.name
            // Of no use to the import, and often most of the files.
            if (entry.folder && path in LEFT) continue
            if (entry.folder) {
                if (depth == DEEPEST || !target.mkdir()) {
                    unread.put(path)
                    continue
                }
                try {
                    walk(context, tree, entry.id, target, "$path/", depth + 1, unread, copied)
                } catch (error: Exception) {
                    if (error is Stopped || error is Full) throw error
                    unread.put(path)
                }
            } else if (file(context, DocumentsContract.buildDocumentUriUsingTree(tree, entry.id), target, entry.changed)) {
                copied()
            } else {
                unread.put(path)
            }
        }
    }

    /** False when it could not be read; nothing of it is left then. */
    private fun file(context: Context, from: Uri, to: File, changed: Long): Boolean {
        try {
            (context.contentResolver.openInputStream(from) ?: return false).use { input ->
                to.outputStream().use { output ->
                    val part = ByteArray(256 * 1024)
                    while (true) {
                        val read = try {
                            input.read(part)
                        } catch (_: IOException) {
                            to.delete()
                            return false
                        }
                        if (read < 0) break
                        if (stopped) throw Stopped()
                        if (to.parentFile!!.usableSpace < SPARE) throw Full()
                        output.write(part, 0, read)
                    }
                }
            }
        } catch (error: Exception) {
            to.delete()
            if (error is Stopped || error is Full) throw error
            return false
        }
        if (changed > 0) to.setLastModified(changed)
        return true
    }

    private fun name(context: Context, from: Uri, folder: Boolean): String {
        val at = if (folder) DocumentsContract.buildDocumentUriUsingTree(from, DocumentsContract.getTreeDocumentId(from)) else from
        return context.contentResolver.query(at, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
            ?.use { if (it.moveToFirst()) it.getString(0) else null } ?: ""
    }

    /** A name never leads out of its folder. */
    internal fun clean(name: String): String {
        val plain = name.map { if (it == '/' || it == '\u0000') '_' else it }.joinToString("")
        return if (plain.isEmpty() || plain == "." || plain == "..") "_" else plain
    }

    /** Some places keep two files of one name in one folder. */
    private fun free(folder: File, name: String): File {
        val stem = name.substringBeforeLast('.', name)
        val end = name.substring(stem.length)
        return generateSequence(1) { it + 1 }
            .map { File(folder, if (it == 1) name else "$stem ($it)$end") }
            .first { !it.exists() }
    }
}
