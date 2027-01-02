package dev.frostflake.Frostflake

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.os.Bundle

/**
 * Quick capture on the home screen, one cell wide and two high: writing above,
 * the camera under it. Made wider, it is a field with the camera next to it.
 */
class CaptureWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        for (id in ids) draw(context, manager, id)
    }

    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) =
        draw(context, manager, id)

    override fun onDeleted(context: Context, ids: IntArray) = WidgetSettings.forget(context, ids)

    companion object {
        fun draw(context: Context, manager: AppWidgetManager, id: Int) =
            WidgetDraw(context, id, "", WidgetKind.CAPTURE, WidgetSettings.read(context, id) ?: WidgetSettings()).update(manager, null)
    }
}
