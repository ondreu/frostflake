package dev.frostflake.Frostflake

// What dictation does with the words it hears and with what goes wrong. Plain
// Kotlin, tested by scripts/android_kotlin_test.sh; Dictating.kt talks to Android.

/**
 * The place in the text that dictation writes to. The recognizer sends the
 * same sentence again and again, each time a little longer or corrected, so
 * every answer replaces the one before; [settle] starts the next sentence.
 */
class Dictated(private var start: Int) {
    private var end = start

    /** Replace this range of the text with [words]. */
    class Edit(val start: Int, val end: Int, val words: String) {
        /** Where the cursor goes. */
        val after get() = start + words.length
    }

    /** What to change for the words [heard]; null for nothing, which never takes back words already there. */
    fun hear(text: CharSequence, heard: String): Edit? {
        val words = heard.trim()
        if (words.isEmpty() || end > text.length) return null
        val before = text.subSequence(0, start)
        val gap = if (before.isEmpty() || before.last().isWhitespace() || before.last() in "([„“\"") "" else " "
        val next = text.getOrNull(end)
        val space = if (next != null && next.isLetterOrDigit()) " " else ""
        val edit = Edit(start, end, gap + (if (opensSentence(before)) words.replaceFirstChar { it.titlecase() } else words) + space)
        end = edit.after
        return edit
    }

    /** The sentence is final: the next one goes behind it. */
    fun settle() {
        start = end
    }

    private fun opensSentence(before: CharSequence): Boolean {
        val last = before.trimEnd(' ', '\t').lastOrNull()
        return last == null || last in ".!?…\n"
    }
}

/** What to do when the recognizer stops with an error. */
enum class DictationEnd { QUIET, NOTHING_HEARD, OFFLINE, OTHER_SERVICE, LOCKED, FAILED }

/**
 * [code] is an `ERROR_` number of Android's SpeechRecognizer. [heard]: words
 * have arrived already, so silence is simply the end.
 */
fun dictationEnd(code: Int, onDevice: Boolean, heard: Boolean): DictationEnd = when (code) {
    // ERROR_SPEECH_TIMEOUT, ERROR_NO_MATCH
    6, 7 -> if (heard) DictationEnd.QUIET else DictationEnd.NOTHING_HEARD
    // ERROR_NETWORK_TIMEOUT, ERROR_NETWORK, ERROR_SERVER, ERROR_SERVER_DISCONNECTED
    1, 2, 4, 11 -> DictationEnd.OFFLINE
    // ERROR_INSUFFICIENT_PERMISSIONS
    9 -> DictationEnd.LOCKED
    // ERROR_LANGUAGE_NOT_SUPPORTED, ERROR_LANGUAGE_UNAVAILABLE: this phone alone cannot do it, its speech service may.
    12, 13 -> if (onDevice) DictationEnd.OTHER_SERVICE else DictationEnd.FAILED
    else -> DictationEnd.FAILED
}

/** Which recognizer to use, and whether to ask first. */
enum class DictationWay { ON_PHONE, SERVICE, ASK, NONE }

/**
 * Speech stays on the phone whenever Android can do that. Its speech service
 * may send it away, so that one is used only once the user [agreed].
 * [phoneCannot]: the phone's own recognizer does not know the language.
 */
fun dictationWay(onPhone: Boolean, phoneCannot: Boolean, service: Boolean, agreed: Boolean): DictationWay = when {
    onPhone && !phoneCannot -> DictationWay.ON_PHONE
    !service -> DictationWay.NONE
    agreed -> DictationWay.SERVICE
    else -> DictationWay.ASK
}
