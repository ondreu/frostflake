package dev.frostflake.Frostflake

/** The path behind a folder [id] of the system's dialog; [own] is the phone's shared storage. Null for a folder of another app or a cloud. */
fun pathOf(authority: String?, id: String, own: String): String? {
    if (authority == "com.android.providers.downloads.documents") return id.removePrefix("raw:").takeIf { id.startsWith("raw:/") }
    if (authority != "com.android.externalstorage.documents" || ':' !in id) return null
    val inside = id.substringAfter(':').trim('/')
    val place = when (val volume = id.substringBefore(':')) {
        "primary" -> own
        "home" -> "$own/Documents"
        else -> "/storage/$volume"
    }
    return if (inside.isEmpty()) place else "$place/$inside"
}
