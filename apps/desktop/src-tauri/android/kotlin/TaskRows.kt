package dev.frostflake.Frostflake

import java.util.Calendar
import java.util.Locale

// What the tasks widget has room for, and its days. Plain Kotlin, tested by
// scripts/android_kotlin_test.sh; TaskWidget.kt draws it.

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

/** When a task was due, for the end of its row: nothing for today. */
sealed class Due {
    object Today : Due()
    object Yesterday : Due()
    class Before(val label: String) : Due()
}

fun dueOn(day: String, today: String): Due {
    if (day >= today) return Due.Today
    val (year, month, date) = day.split("-").map { it.toIntOrNull() ?: return Due.Before(day) }.takeIf { it.size == 3 } ?: return Due.Before(day)
    val yesterday = Calendar.getInstance().apply {
        val (y, m, d) = today.split("-").map { it.toInt() }
        clear()
        set(y, m - 1, d)
        add(Calendar.DAY_OF_MONTH, -1)
    }
    if (day == dayOf(yesterday)) return Due.Yesterday
    val name = MONTHS.getOrNull(month - 1) ?: return Due.Before(day)
    return Due.Before(if (year == today.take(4).toIntOrNull()) "$name $date" else "$name $date, $year")
}

private val MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ")

/** How many of the [listed] rows are drawn, and how many tasks the last line then counts. */
class Fit(val rows: Int, val more: Int)

/**
 * What fits in [height] dp: the bar with the title, a line for a [message],
 * the rows, and a line for the rest when not everything has room. [total] can
 * be more than is listed. A widget too low for anything still shows one row.
 */
fun fit(height: Int, listed: Int, total: Int, message: Boolean): Fit {
    val room = maxOf(1, (height - BAR_DP - EDGE_DP) / ROW_DP - if (message) 1 else 0)
    if (total <= room && listed == total) return Fit(total, 0)
    val rows = minOf(listed, maxOf(1, room - 1))
    return Fit(rows, total - rows)
}

/** The heights in res/layout/frostflake_tasks_widget*.xml. */
const val BAR_DP = 48
const val ROW_DP = 48
const val EDGE_DP = 8
