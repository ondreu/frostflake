package dev.frostflake.Frostflake

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.os.Bundle
import android.widget.RemoteViews

/**
 * Quick capture on the home screen, one cell wide and two high: writing above,
 * the microphone and the camera under it. Made wider, it is a field with both next to it.
 */
class CaptureWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        for (id in ids) draw(context, manager, id, manager.getAppWidgetOptions(id))
    }

    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) =
        draw(context, manager, id, options)

    private fun draw(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) {
        val wide = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH) >= WIDE_DP
        val views = RemoteViews(context.packageName, if (wide) R.layout.frostflake_capture_widget_wide else R.layout.frostflake_capture_widget)
        views.setOnClickPendingIntent(R.id.widget_text, open(context, CaptureActivity.ACTION_CAPTURE))
        views.setOnClickPendingIntent(R.id.widget_photo, open(context, CaptureActivity.ACTION_PHOTO))
        views.setOnClickPendingIntent(R.id.widget_voice, open(context, CaptureActivity.ACTION_VOICE))
        val records = records(context)
        views.setImageViewResource(R.id.widget_voice, if (records) R.drawable.frostflake_ic_record else R.drawable.frostflake_ic_dictate)
        views.setContentDescription(R.id.widget_voice, context.getString(if (records) R.string.frostflake_record else R.string.frostflake_dictate))
        manager.updateAppWidget(id, views)
    }

    private fun open(context: Context, action: String): PendingIntent = PendingIntent.getActivity(
        context, action.hashCode(), CaptureActivity.intent(context, action),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    companion object {
        /** From here on there is room for words; one cell is narrower on every launcher. */
        private const val WIDE_DP = 120
        private const val WIDGET = "capture_widget"
        private const val RECORDS = "records"

        /** Whether the widget's microphone records sound; otherwise it turns speech into text. */
        fun records(context: Context): Boolean =
            context.getSharedPreferences(WIDGET, Context.MODE_PRIVATE).getBoolean(RECORDS, false)

        /** Keeps the choice and draws it on every widget that is out. */
        fun setRecords(context: Context, records: Boolean) {
            context.getSharedPreferences(WIDGET, Context.MODE_PRIVATE).edit().putBoolean(RECORDS, records).apply()
            val manager = AppWidgetManager.getInstance(context)
            val ids = manager.getAppWidgetIds(ComponentName(context, CaptureWidget::class.java))
            if (ids.isNotEmpty()) CaptureWidget().onUpdate(context, manager, ids)
        }
    }
}
