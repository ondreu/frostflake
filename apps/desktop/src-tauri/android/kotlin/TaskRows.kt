package dev.frostflake.Frostflake

import java.util.Calendar
import java.util.Locale

// What the widgets have room for, and their days. Plain Kotlin, tested by
// scripts/android_kotlin_test.sh; WidgetDraw.kt draws it.

/** The phone's own day, as the core takes it. */
fun dayOf(calendar: Calendar): String =
    String.format(Locale.ROOT, "%04d-%02d-%02d", calendar[Calendar.YEAR], calendar[Calendar.MONTH] + 1, calendar[Calendar.DAY_OF_MONTH])

/** The phone's own day and time, as the core takes them: `2026-12-31 08:00`. */
fun nowOf(calendar: Calendar): String =
    dayOf(calendar) + String.format(Locale.ROOT, " %02d:%02d", calendar[Calendar.HOUR_OF_DAY], calendar[Calendar.MINUTE])

/** That as the phone's clock counts; null for anything else. */
fun momentOf(text: String): Long? {
    val parts = text.split("-", " ", ":").map { it.toIntOrNull() ?: return null }
    if (parts.size != 5) return null
    return Calendar.getInstance().apply {
        clear()
        set(parts[0], parts[1] - 1, parts[2], parts[3], parts[4])
    }.timeInMillis
}

/** How long until the next day has begun, by the wall clock. */
fun untilTomorrow(now: Calendar): Long {
    val next = now.clone() as Calendar
    next.add(Calendar.DAY_OF_MONTH, 1)
    for (field in intArrayOf(Calendar.HOUR_OF_DAY, Calendar.SECOND, Calendar.MILLISECOND)) next[field] = 0
    next[Calendar.MINUTE] = 1
    return next.timeInMillis - now.timeInMillis
}

/** When a task is due, for the end of its row; the same labels as in the app (`dateLabel`). */
sealed class Due {
    object None : Due()
    object Today : Due()
    object Yesterday : Due()
    object Tomorrow : Due()
    /** [late] when the day is over. */
    class Day(val label: String, val late: Boolean) : Due()
}

fun dueOn(day: String, today: String): Due {
    if (day.isEmpty()) return Due.None
    val date = dateOf(day) ?: return Due.Day(day, day < today)
    val now = dateOf(today) ?: return Due.Day(day, day < today)
    return when (val days = Math.round((date.timeInMillis - now.timeInMillis) / 86_400_000.0).toInt()) {
        0 -> Due.Today
        -1 -> Due.Yesterday
        1 -> Due.Tomorrow
        in 2..6 -> Due.Day("${WEEKDAYS[date[Calendar.DAY_OF_WEEK] - 1].take(3)} ${date[Calendar.DAY_OF_MONTH]}", false)
        else -> Due.Day(shortDate(date, now), days < 0)
    }
}

/** The day a daily note is for: `Friday, Dec 25`. */
fun dayTitle(day: String): String {
    val date = dateOf(day) ?: return day
    return "${WEEKDAYS[date[Calendar.DAY_OF_WEEK] - 1]}, ${shortDate(date, date)}"
}

private fun shortDate(date: Calendar, now: Calendar): String {
    val words = "${MONTHS[date[Calendar.MONTH]]} ${date[Calendar.DAY_OF_MONTH]}"
    return if (date[Calendar.YEAR] == now[Calendar.YEAR]) words else "$words, ${date[Calendar.YEAR]}"
}

private fun dateOf(day: String): Calendar? {
    val parts = day.split("-").map { it.toIntOrNull() ?: return null }
    if (parts.size != 3) return null
    // At noon, so that a change of the clock does not move the day.
    val date = Calendar.getInstance().apply { clear(); set(parts[0], parts[1] - 1, parts[2], 12, 0) }
    return date.takeIf { dayOf(it) == day }
}

private val MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ")
private val WEEKDAYS = "Sunday Monday Tuesday Wednesday Thursday Friday Saturday".split(" ")

/** The height of a row in dp, and whether it is one of those the last line counts (a group's title is not). */
class RowSize(val height: Int, val counts: Boolean = true)

/** How many rows are drawn, and how many the last line then counts. */
class Fit(val rows: Int, val more: Int)

/**
 * What fits in [room] dp: the rows, and a line of [line] dp for the rest when
 * not everything has room. [total] can be more than is listed. One row is
 * shown however little room there is, and no group's title without a row of it.
 */
fun fit(room: Int, rows: List<RowSize>, total: Int, line: Int): Fit {
    fun within(room: Int): Int {
        var used = 0
        return rows.takeWhile { used += it.height; used <= room }.size
    }
    val counted = rows.count { it.counts }
    if (total <= counted && within(room) == rows.size) return Fit(rows.size, 0)
    var shown = within(room - line)
    while (shown > 0 && !rows[shown - 1].counts) shown--
    if (shown == 0) shown = rows.indexOfFirst { it.counts } + 1
    return Fit(shown, total - rows.take(shown).count { it.counts })
}

/** A widget without room for its bar, one row and the line for the rest draws one row, with room around it. */
fun isLow(height: Int): Boolean = height in 1 until BAR_DP + 2 * ROW_DP + EDGE_DP

/** With less than this under the bar, titles of groups and long words would push out the line that counts the rest. */
fun isShort(room: Int): Boolean = room < GROUP_DP + 2 * ROW_DP

/** The space above and below a bar of [BAR_MAX_DP] in a widget of this height. */
fun around(height: Int): Int = maxOf(4, (height - BAR_MAX_DP + 1) / 2)

/** Whether a task may take two lines at [size] sp on a phone with this [scale] of text. */
fun linesInRow(size: Int, scale: Float): Int = if (2 * size * scale * 1.25f <= ROW_DP) 2 else 1

/** Quick capture one row high: from here on it has two, by Android's own measure of cells. */
fun isCaptureLow(height: Int, upright: Boolean): Boolean = height in 1 until if (upright) 140 else 80

/** How many shortcuts stand next to each other, at least one. */
fun tiles(width: Int): Int = maxOf(1, width / TILE_DP)

/** The heights in res/layout/frostflake_tasks_widget*.xml. */
const val BAR_DP = 48
const val ROW_DP = 48
const val EDGE_DP = 8
const val GROUP_DP = 32
const val BAR_MAX_DP = 56
const val TILE_DP = 72
/** From here on shortcuts stand in two columns. */
const val COLUMNS_DP = 320
