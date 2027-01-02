package dev.frostflake.Frostflake

import android.content.Context
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.os.Build
import android.util.TypedValue
import android.widget.RemoteViews
import androidx.core.graphics.PathParser
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap

/**
 * The colours and sizes of one widget. "System" leaves the colours to the
 * layouts, which the home screen reads for light or dark itself; the others are
 * put over them.
 */
class WidgetLook(private val context: Context, private val settings: WidgetSettings) {
    enum class Role(val own: Int, val you: Int) {
        SURFACE(R.color.frostflake_surface, R.color.frostflake_you_surface),
        TEXT(R.color.frostflake_text, R.color.frostflake_you_text),
        MUTED(R.color.frostflake_text_muted, R.color.frostflake_you_text_muted),
        ACCENT(R.color.frostflake_accent_ink, R.color.frostflake_you_accent_ink),
        DANGER(R.color.frostflake_danger, R.color.frostflake_you_danger),
    }

    val text get() = settings.text
    /** For what stands beside the words: dates, groups, messages. */
    val small get() = settings.text - 2
    private val you = settings.theme == "you" && canBeYou
    private val system = !you && settings.theme != "light" && settings.theme != "dark"
    private val night: Boolean get() = when (settings.theme) {
        "light" -> false
        "dark" -> true
        else -> isNight(context)
    }

    fun back(views: RemoteViews) {
        if (!system) tint(views, R.id.widget_back, Role.SURFACE)
        if (settings.opacity < 100) views.setInt(R.id.widget_back, "setImageAlpha", settings.opacity * 255 / 100)
    }

    /** The words of a text view; [layout] is the colour its layout gives it. */
    fun words(views: RemoteViews, id: Int, size: Int, role: Role, layout: Role = role) {
        views.setTextViewTextSize(id, TypedValue.COMPLEX_UNIT_SP, size.toFloat())
        if (!system || role != layout) color(views, id, "setTextColor", role)
    }

    /** A picture of one colour that its file has already. */
    fun picture(views: RemoteViews, id: Int, role: Role) {
        if (!system) tint(views, id, role)
    }

    fun tint(views: RemoteViews, id: Int, role: Role) = color(views, id, "setColorFilter", role)

    /** A box; the ticked one has two colours, so in other themes its tick is cut out instead. */
    fun box(views: RemoteViews, id: Int, done: Boolean) {
        views.setImageViewResource(id, if (!done) R.drawable.frostflake_ic_task else if (system) R.drawable.frostflake_ic_task_done else R.drawable.frostflake_ic_task_ticked)
        picture(views, id, if (done) Role.ACCENT else Role.MUTED)
    }

    /** The icon of a note, in the colour of its type. */
    fun icon(views: RemoteViews, id: Int, name: String, color: String) {
        views.setImageViewBitmap(id, icon(context, name))
        val (light, dark) = TYPE_COLORS[color] ?: return tint(views, id, Role.MUTED)
        if (Build.VERSION.SDK_INT >= 31 && (system || you)) views.setColorInt(id, "setColorFilter", light, dark)
        else views.setInt(id, "setColorFilter", if (night) dark else light)
    }

    private fun color(views: RemoteViews, id: Int, method: String, role: Role) {
        if (Build.VERSION.SDK_INT >= 31 && (system || you)) views.setColor(id, method, if (you) role.you else role.own)
        else views.setInt(id, method, fixed(role.own))
    }

    private fun fixed(color: Int): Int {
        val as_ = Configuration(context.resources.configuration)
        as_.uiMode = as_.uiMode and Configuration.UI_MODE_NIGHT_MASK.inv() or if (night) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
        return context.createConfigurationContext(as_).getColor(color)
    }

    companion object {
        /** The colours of the wallpaper, since Android 12. */
        val canBeYou = Build.VERSION.SDK_INT >= 31

        fun isNight(context: Context) =
            context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES

        /** The colours of types on light and on dark (workspace.css), held to it by packages/ui/tests/widget-words.test.ts. */
        private val TYPE_COLORS = mapOf(
            "blue" to ("#2A7F9E" to "#6CC8E0"), "orange" to ("#C2622D" to "#EE9A6A"), "green" to ("#4E8A3C" to "#93CC7E"),
            "violet" to ("#8259B5" to "#BC9BEA"), "rose" to ("#BE4468" to "#F08AA6"), "amber" to ("#9A7414" to "#DDBB5C"),
            "teal" to ("#23897B" to "#62CDBB"), "gray" to ("#6B8292" to "#8AA2B2"),
        ).mapValues { (_, pair) -> Color.parseColor(pair.first) to Color.parseColor(pair.second) }

        fun typeColor(context: Context, color: String): Int? = TYPE_COLORS[color]?.let { if (isNight(context)) it.second else it.first }

        private var paths: JSONObject? = null
        private val icons = ConcurrentHashMap<String, Bitmap>()

        /** An icon of the app (icons.tsx, by scripts/android_icons.mjs), white, to be coloured. */
        fun icon(context: Context, name: String): Bitmap = icons.getOrPut(name) {
            val all = paths ?: JSONObject(context.resources.openRawResource(R.raw.frostflake_icons).use { it.readBytes() }.decodeToString()).also { paths = it }
            val edge = Math.round(24 * context.resources.displayMetrics.density)
            val bitmap = Bitmap.createBitmap(edge, edge, Bitmap.Config.ARGB_8888)
            val path = PathParser.createPathFromPathData(all.optString(name).ifEmpty { all.getString("file") })
            val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = Color.WHITE
                style = Paint.Style.STROKE
                strokeWidth = 1.7f
                strokeCap = Paint.Cap.ROUND
                strokeJoin = Paint.Join.ROUND
            }
            Canvas(bitmap).apply { scale(edge / 24f, edge / 24f) }.drawPath(path, paint)
            bitmap
        }
    }
}
