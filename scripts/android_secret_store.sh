#!/usr/bin/env bash
# Adds the Android Keystore-backed secret store to a generated Tauri Android
# project. The Rust app calls FrostflakeSecretStore.get/set/delete through JNI;
# the helper keeps one non-exportable AES-256-GCM key in AndroidKeyStore and
# writes only IV + ciphertext under the app's private data directory.
#
# Run after `tauri android init`, before the Gradle build. It is idempotent.
# The class package is the app identifier package used by MainActivity.kt.
set -euo pipefail
root="${1:-apps/desktop/src-tauri/gen/android}"
manifest="$root/app/src/main/AndroidManifest.xml"
activity="$(find "$root/app/src/main" -name MainActivity.kt -print -quit)"
[[ -f "$manifest" && -n "$activity" ]] || { echo "Run tauri android init first (missing $manifest or MainActivity.kt)." >&2; exit 1; }
activity_dir="$(dirname "$activity")"

package="$(python3 - "$activity" <<'PY'
import re
import sys
from pathlib import Path
source = Path(sys.argv[1]).read_text()
match = re.search(r"^package\s+([\w.]+)", source, re.MULTILINE)
if not match:
    raise SystemExit("MainActivity.kt has no package line")
print(match.group(1))
PY
)"

cat > "$activity_dir/FrostflakeSecretStore.kt" <<'KT'
package __PACKAGE__

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Server credentials for the Android app. The AES-256-GCM key is created in
 * AndroidKeyStore and cannot be exported; only the version, IV, and ciphertext
 * are written under Context.getDataDir()/secrets. A missing file means the
 * key is absent; every platform failure is reported as a plain error to Rust.
 */
object FrostflakeSecretStore {
    private const val ALIAS = "frostflake-secrets"
    private const val FOLDER = "secrets"
    private const val VERSION: Byte = 1

    @JvmStatic
    fun get(context: Context, name: String): String? {
        val file = file(context, name)
        if (!file.isFile) return null
        return try {
            val bytes = file.readBytes()
            if (bytes.size < 3 || bytes[0] != VERSION) throw IllegalStateException("secret store unavailable")
            val ivLength = bytes[1].toInt() and 0xff
            if (ivLength < 12 || bytes.size < 2 + ivLength + 16) throw IllegalStateException("secret store unavailable")
            val iv = bytes.copyOfRange(2, 2 + ivLength)
            val sealed = bytes.copyOfRange(2 + ivLength, bytes.size)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv))
            String(cipher.doFinal(sealed), StandardCharsets.UTF_8)
        } catch (error: Exception) {
            throw IllegalStateException("secret store unavailable", error)
        }
    }

    @JvmStatic
    fun set(context: Context, name: String, value: String) {
        try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, key())
            val iv = cipher.iv
            if (iv.size > 255) throw IllegalStateException("secret store unavailable")
            val sealed = cipher.doFinal(value.toByteArray(StandardCharsets.UTF_8))
            val bytes = ByteArrayOutputStream()
            bytes.write(VERSION.toInt())
            bytes.write(iv.size)
            bytes.write(iv)
            bytes.write(sealed)
            writeAtomically(file(context, name), bytes.toByteArray())
        } catch (error: Exception) {
            throw IllegalStateException("secret store unavailable", error)
        }
    }

    @JvmStatic
    fun delete(context: Context, name: String) {
        try {
            val file = file(context, name)
            if (file.exists() && !file.delete()) throw IllegalStateException("secret store unavailable")
        } catch (error: Exception) {
            throw IllegalStateException("secret store unavailable", error)
        }
    }

    private fun file(context: Context, name: String): File {
        val folder = File(context.dataDir, FOLDER)
        val safe = name.map { character ->
            if (character.isLetterOrDigit() || character == '-' || character == ':') character else '_'
        }.joinToString("")
        return File(folder, safe)
    }

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore")
        store.load(null)
        (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return generator.generateKey()
    }

    private fun writeAtomically(target: File, bytes: ByteArray) {
        val folder = target.parentFile
        if (folder == null || (!folder.isDirectory && !folder.mkdirs())) throw IllegalStateException("secret store unavailable")
        val temporary = File(folder, ".${target.name}.${System.nanoTime()}.tmp")
        FileOutputStream(temporary).use { stream ->
            stream.write(bytes)
            stream.fd.sync()
        }
        if (!temporary.renameTo(target)) {
            temporary.delete()
            throw IllegalStateException("secret store unavailable")
        }
    }
}
KT

sed -i "s/__PACKAGE__/$package/" "$activity_dir/FrostflakeSecretStore.kt"

# Rust reaches this class only by name through the app class loader, so R8
# sees no compiled reference: the release APK otherwise contains an empty
# class and every JNI call fails with the typed unavailable error. Keep the
# whole class (including its @JvmStatic forwarders) in release builds.
python3 - "$root/app/proguard-rules.pro" "$package" <<'PY'
import sys
from pathlib import Path

path = Path(sys.argv[1])
keep = f"-keep class {sys.argv[2]}.FrostflakeSecretStore {{ *; }}"
text = path.read_text() if path.is_file() else ""
if keep not in [line.strip() for line in text.splitlines()]:
    if text and not text.endswith("\n"):
        text += "\n"
    path.write_text(text + keep + "\n")
PY

python3 - "$manifest" <<'PY'
import re
import sys
from pathlib import Path

path = Path(sys.argv[1])
text = path.read_text()
if re.search(r'android:allowBackup="[^"]*"', text):
    text = re.sub(r'android:allowBackup="[^"]*"', 'android:allowBackup="false"', text, count=1)
else:
    if "<application" not in text:
        raise SystemExit("<application> not found in AndroidManifest.xml")
    text = text.replace("<application", '<application android:allowBackup="false"', 1)
path.write_text(text)
PY
echo "secret store ready: $activity_dir/FrostflakeSecretStore.kt"
