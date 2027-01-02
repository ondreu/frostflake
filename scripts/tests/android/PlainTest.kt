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
    java.util.TimeZone.setDefault(java.util.TimeZone.getTimeZone("Europe/Prague"))
    test("how a task's day reads") {
        same(dueOn("2026-12-25", "2026-12-25"), Due.Today)
        same(dueOn("2026-12-31", "2027-01-01"), Due.Yesterday)
        same(dueOn("2027-01-02", "2027-01-01"), Due.Tomorrow)
        same(dueOn("", "2026-12-25"), Due.None)
        fun of(day: String) = (dueOn(day, "2026-12-25") as Due.Day).let { it.label to it.late }
        same(of("2026-12-05"), "Dec 5" to true)
        same(of("2025-12-05"), "Dec 5, 2025" to true)
        same(of("2026-12-27"), "Sun 27" to false)
        same(of("2026-12-31"), "Thu 31" to false)
        same(of("2027-01-01"), "Jan 1, 2027" to false)
        same(of("soon"), "soon" to false)
        // The clocks change in between.
        same(dueOn("2026-03-29", "2026-03-28"), Due.Tomorrow)
        same(dueOn("2026-10-24", "2026-10-25"), Due.Yesterday)
        same(dayTitle("2026-12-25"), "Friday, Dec 25")
        same(dayTitle("2026-13-45"), "2026-13-45")
    }
    test("a widget shows what has room and counts the rest") {
        fun tasks(count: Int) = List(count) { RowSize(ROW_DP) }
        fun of(height: Int, rows: List<RowSize>, total: Int) = fit(height - BAR_DP - EDGE_DP, rows, total, ROW_DP).let { it.rows to it.more }
        same(of(200, tasks(3), 3), 3 to 0)
        same(of(200, tasks(4), 4), 2 to 2)
        same(of(200 - ROW_DP, tasks(3), 3), 1 to 2)
        same(of(900, tasks(50), 57), 16 to 41)
        same(of(5000, tasks(50), 57), 50 to 7)
        same(of(20, tasks(1), 1), 1 to 0)
        same(of(20, tasks(5), 5), 1 to 4)
    }
    test("a group's title never stands without a row of it") {
        val group = RowSize(GROUP_DP, false)
        val row = RowSize(ROW_DP)
        fun of(room: Int, vararg rows: RowSize) = fit(room, rows.toList(), rows.count { it.counts }, ROW_DP).let { it.rows to it.more }
        same(of(160, group, row, group, row), 4 to 0)
        // The second title alone would fit above the last line.
        same(of(159, group, row, group, row), 2 to 1)
        same(of(10, group, row, group, row), 2 to 1)
        // Words of a note are as high as they are.
        same(of(150, RowSize(100), RowSize(40), RowSize(40)), 1 to 2)
    }
    test("a widget one row high is a bar with room around it") {
        same(isLow(0) to isLow(60), false to true)
        same(isLow(104) to isLow(152), true to false)
        // From there on a row and the line for the rest always have room, whatever comes first.
        for (height in 152..400) {
            val room = height - BAR_DP - EDGE_DP
            val rows = listOf(RowSize(GROUP_DP, false), RowSize(ROW_DP), RowSize(ROW_DP), RowSize(ROW_DP), RowSize(ROW_DP), RowSize(ROW_DP), RowSize(ROW_DP)).filter { it.counts || !isShort(room) }
            val fit = fit(room, rows, 6, ROW_DP)
            same(rows.take(fit.rows).sumOf { it.height } + (if (fit.more > 0) ROW_DP else 0) <= room, true)
        }
        same(around(102), 23)
        same(around(58), 4)
        same(isCaptureLow(102, true) to isCaptureLow(220, true), true to false)
        same(isCaptureLow(58, false) to isCaptureLow(130, false), true to false)
        same(isCaptureLow(0, true), false)
    }
    test("large letters take one line") {
        same(linesInRow(15, 1f), 2)
        same(linesInRow(20, 1f), 1)
        same(linesInRow(15, 1.5f), 1)
        same(listOf(40, 72, 300).map { tiles(it) }, listOf(1, 1, 4))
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
