package dev.frostflake.Frostflake

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.os.Bundle
import android.widget.RemoteViews

/**
 * Quick capture on the home screen, one cell wide and two high: writing above,
 * the camera under it. Made wider, it is a field with the camera next to it.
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
        manager.updateAppWidget(id, views)
    }

    private fun open(context: Context, action: String): PendingIntent = PendingIntent.getActivity(
        context, action.hashCode(), CaptureActivity.intent(context, action),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    private companion object {
        /** From here on there is room for words; one cell is narrower on every launcher. */
        const val WIDE_DP = 120
    }
}
