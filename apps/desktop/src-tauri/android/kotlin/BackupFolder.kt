package dev.frostflake.Frostflake

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.provider.OpenableColumns
import org.json.JSONArray
import org.json.JSONObject

/**
 * The folder the user chose for daily backups, for `backups.rs`. It is outside
 * the app, so the backups stay when the app is removed. Everything here says
 * what went wrong by an empty answer; the caller knows what that means.
 */
object BackupFolder {
    /** Keeps the user's word past a restart. */
    @JvmStatic
    fun keep(context: Context, folder: Uri) = context.contentResolver.takePersistableUriPermission(
        folder, Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)

    /** What to call the folder on the screen. */
    @JvmStatic
    fun name(context: Context, folder: String): String = quietly {
        val tree = Uri.parse(folder)
        val at = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
        context.contentResolver.query(at, arrayOf(Document.COLUMN_DISPLAY_NAME), null, null, null)
            ?.use { if (it.moveToFirst()) it.getString(0) else null }
    }

    /** What the file the user chose is called. */
    @JvmStatic
    fun fileName(context: Context, file: String): String = quietly {
        context.contentResolver.query(Uri.parse(file), arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
            ?.use { if (it.moveToFirst()) it.getString(0) else null }
    }

    /** The files in it: `[{"name", "size", "source"}]`. */
    @JvmStatic
    fun list(context: Context, folder: String): String = quietly {
        val tree = Uri.parse(folder)
        val inside = DocumentsContract.buildChildDocumentsUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
        val columns = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_SIZE, Document.COLUMN_MIME_TYPE)
        context.contentResolver.query(inside, columns, null, null, null)?.use {
            val files = JSONArray()
            while (it.moveToNext()) {
                if (it.getString(3) == Document.MIME_TYPE_DIR) continue
                files.put(JSONObject().put("name", it.getString(1)).put("size", it.getLong(2))
                    .put("source", DocumentsContract.buildDocumentUriUsingTree(tree, it.getString(0)).toString()))
            }
            files.toString()
        }
    }

    /** A new, empty file in it. */
    @JvmStatic
    fun create(context: Context, folder: String, name: String): String = quietly {
        val tree = Uri.parse(folder)
        val at = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
        DocumentsContract.createDocument(context.contentResolver, at, "application/zip", name)?.toString()
    }

    /** Its address after that. The folder may give it another name; `fileName` tells which. */
    @JvmStatic
    fun rename(context: Context, file: String, name: String): String = quietly {
        val at = Uri.parse(file)
        (DocumentsContract.renameDocument(context.contentResolver, at, name) ?: at).toString()
    }

    @JvmStatic
    fun delete(context: Context, file: String): String = quietly {
        if (DocumentsContract.deleteDocument(context.contentResolver, Uri.parse(file))) "ok" else null
    }

    private fun quietly(work: () -> String?): String = try {
        work() ?: ""
    } catch (_: Exception) {
        // The folder is gone, on a card that was taken out, or the permission was taken back.
        ""
    }
}
