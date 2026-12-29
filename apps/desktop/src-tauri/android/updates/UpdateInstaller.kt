package __PACKAGE__

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.FileProvider
import java.io.File

/**
 * Hands a downloaded version of the app to the system's installer, which asks
 * the person. updates.rs has checked the file's signature; this checks what
 * the installer would refuse with a message that explains nothing. Added only
 * by scripts/android_updates.sh: a build for a store has no such class.
 */
object UpdateInstaller {
    @JvmStatic
    fun install(context: Context, path: String): String {
        val packages = context.packageManager
        val new = read { packages.getPackageArchiveInfo(path, it) } ?: return "unreadable"
        val own = read { packages.getPackageInfo(context.packageName, it) } ?: return "unknown"
        if (new.packageName != own.packageName) return "signature"
        if (code(new) <= code(own)) return "older"
        val signers = signers(new)
        // Where Android does not say who signed a file, its installer still compares.
        if (signers.isNotEmpty() && signers != signers(own)) return "signature"
        return try {
            val file = FileProvider.getUriForFile(context, context.packageName + ".open", File(path))
            context.startActivity(
                Intent(Intent.ACTION_VIEW)
                    .setDataAndType(file, "application/vnd.android.package-archive")
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            )
            "ok"
        } catch (error: ActivityNotFoundException) {
            "no installer"
        }
    }

    /** Some Android versions name the signers of a file only when asked in the old way. */
    @Suppress("DEPRECATION")
    private fun read(info: (Int) -> PackageInfo?): PackageInfo? {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            info(PackageManager.GET_SIGNING_CERTIFICATES)?.takeIf { it.signingInfo != null }?.let { return it }
        }
        return info(PackageManager.GET_SIGNATURES)
    }

    @Suppress("DEPRECATION")
    private fun signers(info: PackageInfo): Set<String> {
        val all = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && info.signingInfo != null)
            info.signingInfo!!.apkContentsSigners else info.signatures
        return all.orEmpty().map { it.toCharsString() }.toSet()
    }

    @Suppress("DEPRECATION")
    private fun code(info: PackageInfo): Long =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.longVersionCode else info.versionCode.toLong()
}
