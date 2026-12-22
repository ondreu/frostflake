package cz.frostflake.desktop

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.widget.RemoteViews

/** Quick capture on the home screen: a field that opens the capture screen, and the camera next to it. */
class CaptureWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        val views = RemoteViews(context.packageName, R.layout.frostflake_capture_widget)
        views.setOnClickPendingIntent(R.id.widget_text, open(context, CaptureActivity.ACTION_CAPTURE))
        views.setOnClickPendingIntent(R.id.widget_photo, open(context, CaptureActivity.ACTION_PHOTO))
        manager.updateAppWidget(ids, views)
    }

    private fun open(context: Context, action: String): PendingIntent = PendingIntent.getActivity(
        context, action.hashCode(), CaptureActivity.intent(context, action),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
}
