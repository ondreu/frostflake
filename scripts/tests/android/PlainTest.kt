package dev.frostflake.Frostflake

import java.util.Calendar
import java.util.GregorianCalendar

// Run by scripts/android_kotlin_test.sh, without Android and without a test library.

private var failed = 0

private fun test(name: String, body: () -> Unit) = try {
    body()
    println("ok   $name")
} catch (error: Throwable) {
    failed += 1
    println("FAIL $name: ${error.message ?: error}")
}

private fun <T> same(found: T, wanted: T) {
    if (found != wanted) throw AssertionError("found <$found>, wanted <$wanted>")
}

/** A text field that dictation writes to, as CaptureActivity does it. */
private class Field(var text: String, cursor: Int = text.length) {
    private val dictated = Dictated(cursor)
    var cursor = cursor
    fun hear(words: String, final: Boolean = false): Field {
        dictated.hear(text, words)?.let {
            text = text.replaceRange(it.start, it.end, it.words)
            this.cursor = it.after
        }
        if (final) dictated.settle()
        return this
    }
}

private fun day(year: Int, month: Int, date: Int, hour: Int = 12, minute: Int = 0) = GregorianCalendar(year, month - 1, date, hour, minute)

fun main() {
    test("a longer guess replaces the one before it") {
        same(Field("").hear("by").hear("buy milk").hear("buy milk and bread", true).text, "Buy milk and bread")
    }
    test("the next sentence goes behind the last one") {
        same(Field("").hear("buy milk", true).hear("call").hear("call Eva", true).text, "Buy milk call Eva")
        same(Field("").hear("buy milk.", true).hear("call Eva", true).text, "Buy milk. Call Eva")
    }
    test("silence never takes back words") {
        same(Field("").hear("buy milk").hear("", true).text, "Buy milk")
        same(Field("Kept").hear(" ", true).text, "Kept")
    }
    test("words go to the cursor and leave what is around them") {
        val field = Field("Buy and bread", 3).hear("mil").hear("milk", true)
        same(field.text, "Buy milk and bread")
        same(field.cursor, 8)
        same(Field("one\n").hear("two", true).text, "one\nTwo")
        same(Field("before after", 7).hear("in between", true).text, "before in between after")
    }
    test("a text that got shorter behind its back is left alone") {
        same(Dictated(10).hear("short", "words"), null)
    }
    test("speech stays on the phone when it can") {
        same(dictationWay(onPhone = true, phoneCannot = false, service = true, agreed = false), DictationWay.ON_PHONE)
        same(dictationWay(onPhone = true, phoneCannot = false, service = true, agreed = true), DictationWay.ON_PHONE)
    }
    test("nothing is sent before the user agreed") {
        for (onPhone in listOf(true, false)) {
            same(dictationWay(onPhone, phoneCannot = true, service = true, agreed = false), DictationWay.ASK)
            same(dictationWay(onPhone, phoneCannot = true, service = true, agreed = true), DictationWay.SERVICE)
            same(dictationWay(onPhone, phoneCannot = true, service = false, agreed = true), DictationWay.NONE)
        }
    }
    test("the phone's own recognizer without the language leads to the service, which does not lead back") {
        for (code in listOf(12, 13)) {
            same(dictationEnd(code, onDevice = true, heard = false), DictationEnd.OTHER_SERVICE)
            same(dictationEnd(code, onDevice = false, heard = false), DictationEnd.FAILED)
        }
    }
    test("silence after words is the end, not an error") {
        same(dictationEnd(7, onDevice = false, heard = true), DictationEnd.QUIET)
        same(dictationEnd(6, onDevice = true, heard = false), DictationEnd.NOTHING_HEARD)
        same(dictationEnd(2, onDevice = false, heard = false), DictationEnd.OFFLINE)
        same(dictationEnd(9, onDevice = false, heard = false), DictationEnd.LOCKED)
        same(dictationEnd(8, onDevice = false, heard = true), DictationEnd.FAILED)
    }

    test("the phone's day") {
        same(dayOf(day(2026, 1, 5)), "2026-01-05")
        // Arabic and others have digits of their own, which the core cannot read.
        java.util.Locale.setDefault(java.util.Locale.forLanguageTag("ar-EG"))
        same(dayOf(day(2026, 12, 25)), "2026-12-25")
    }
    test("the next day comes just after midnight") {
        same(untilTomorrow(day(2026, 12, 31, 23, 59)), 2 * 60_000L)
        same(untilTomorrow(day(2026, 12, 25, 0, 1)), 24 * 3_600_000L)
    }
    test("a reminder's time there and back") {
        same(nowOf(day(2026, 12, 31, 8, 5)), "2026-12-31 08:05")
        same(momentOf("2026-12-31 08:05"), day(2026, 12, 31, 8, 5).timeInMillis)
        same(momentOf("tomorrow"), null)
    }
    test("how a task's day reads") {
        same(dueOn("2026-12-25", "2026-12-25"), Due.Today)
        same(dueOn("2026-12-31", "2027-01-01"), Due.Yesterday)
        same((dueOn("2026-12-05", "2026-12-25") as Due.Before).label, "Dec 5")
        same((dueOn("2025-12-05", "2026-12-25") as Due.Before).label, "Dec 5, 2025")
        same((dueOn("", "2026-12-25") as Due.Before).label, "")
    }
    test("the widget shows what has room and counts the rest") {
        fun of(height: Int, listed: Int, total: Int, message: Boolean = false) = fit(height, listed, total, message).let { it.rows to it.more }
        same(of(200, 3, 3), 3 to 0)
        same(of(200, 4, 4), 2 to 2)
        same(of(200, 3, 3, message = true), 1 to 2)
        same(of(900, 50, 57), 16 to 41)
        same(of(5000, 50, 57), 50 to 7)
        // Launchers that do not say how high it is.
        same(of(0, 1, 1), 1 to 0)
        same(of(0, 5, 5), 1 to 4)
    }
    test("a chosen folder has a path only on the phone itself") {
        val files = "com.android.externalstorage.documents"
        val own = "/storage/emulated/0"
        same(pathOf(files, "primary:Documents/My notes", own), "$own/Documents/My notes")
        same(pathOf(files, "primary:", own), own)
        same(pathOf(files, "home:Notes", own), "$own/Documents/Notes")
        same(pathOf(files, "1A2B-3C4D:Notes", own), "/storage/1A2B-3C4D/Notes")
        same(pathOf("com.android.providers.downloads.documents", "raw:$own/Download/Notes", own), "$own/Download/Notes")
        same(pathOf("com.android.providers.downloads.documents", "msd:12", own), null)
        same(pathOf("com.google.android.apps.docs.storage", "primary:Notes", own), null)
        same(pathOf(files, "Notes", own), null)
    }
    if (failed > 0) {
        println("$failed failed")
        kotlin.system.exitProcess(1)
    }
}
