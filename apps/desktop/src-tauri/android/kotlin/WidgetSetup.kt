package dev.frostflake.Frostflake

import android.app.Activity
import android.app.AlertDialog
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.drawable.BitmapDrawable
import android.net.Uri
import android.os.Bundle
import android.text.Editable
import android.text.TextUtils
import android.text.TextWatcher
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.BaseAdapter
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.ScrollView
import android.widget.SeekBar
import android.widget.Switch
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONArray

/**
 * Sets one widget up, when it is placed and again later. The home screen opens
 * it, and a widget that lacks something. What is chosen shows in the preview,
 * drawn as on the home screen; nothing is kept before Save.
 */
class WidgetSetup : Activity() {
    private var id = AppWidgetManager.INVALID_APPWIDGET_ID
    private lateinit var kind: WidgetKind
    private lateinit var settings: WidgetSettings
    /** What the widget would show with the choices so far; null until the core has answered. */
    private var list: WidgetList? = null
    /** The choices the newest question to the core was for. */
    private var asked: String? = null
    /** What the one chosen note is called. */
    private var note: WidgetSettings.Chosen? = null
    private lateinit var preview: FrameLayout
    private lateinit var choices: LinearLayout
    private lateinit var save: TextView

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        // Closed without Save, a widget that is being placed is not placed.
        setResult(RESULT_CANCELED, answer())
        kind = WidgetKind.of(this, id) ?: run { finish(); return }
        settings = state?.getString(KEY_SETTINGS)?.let { WidgetSettings.of(it) } ?: WidgetSettings.read(this, id) ?: WidgetSettings.start(kind)
        note = settings.paths.firstOrNull { it.path == settings.path && kind == WidgetKind.NOTE }
        WindowCompat.setDecorFitsSystemWindows(window, false)
        setContentView(screen())
        show()
    }

    override fun onSaveInstanceState(state: Bundle) {
        super.onSaveInstanceState(state)
        if (::settings.isInitialized) state.putString(KEY_SETTINGS, settings.text())
    }

    private fun answer() = Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)

    private fun screen(): View {
        val page = column()
        ViewCompat.setOnApplyWindowInsetsListener(page) { view, insets ->
            val safe = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
            insets
        }
        val bar = LinearLayout(this).apply { gravity = Gravity.CENTER_VERTICAL }
        bar.addView(button("x", getString(R.string.frostflake_setup_cancel)) { finish() })
        bar.addView(words(getString(kind.label), 17, R.color.frostflake_text).apply {
            setTypeface(typeface, android.graphics.Typeface.BOLD)
            ViewCompat.setAccessibilityHeading(this, true)
        }, LinearLayout.LayoutParams(0, WRAP, 1f).apply { marginStart = px(8) })
        save = words(getString(R.string.frostflake_setup_save), 15, R.color.frostflake_on_accent).apply {
            setBackgroundResource(R.drawable.frostflake_pill)
            gravity = Gravity.CENTER
            setPadding(px(24), 0, px(24), 0)
            asButton(this)
            setOnClickListener { save() }
        }
        bar.addView(save, LinearLayout.LayoutParams(WRAP, px(48)).apply { setMargins(px(8), px(4), px(16), px(4)) })
        page.addView(bar)
        // Nothing in the preview can be tapped: a tick there would be a real one.
        preview = object : FrameLayout(this) {
            override fun onInterceptTouchEvent(event: MotionEvent) = true
        }
        preview.setBackgroundResource(R.drawable.frostflake_setup_wall)
        preview.contentDescription = getString(R.string.frostflake_setup_preview)
        page.addView(preview, LinearLayout.LayoutParams(MATCH, px(PREVIEW_DP)).apply { setMargins(px(16), px(4), px(16), px(8)) })
        choices = column().apply { setPadding(0, 0, 0, px(24)) }
        page.addView(ScrollView(this).apply { addView(choices) }, LinearLayout.LayoutParams(MATCH, 0, 1f))
        return page
    }

    private fun change(next: WidgetSettings) {
        settings = next
        show()
    }

    private val complete get() = when (kind) {
        WidgetKind.NOTE -> settings.path.isNotEmpty()
        WidgetKind.NOTES -> settings.paths.isNotEmpty()
        WidgetKind.TASKS -> settings.show !in setOf("tag", "folder") || settings.of.isNotEmpty()
        else -> true
    }

    private fun show() {
        save.isEnabled = complete
        save.alpha = if (complete) 1f else 0.5f
        val at = (choices.parent as View).scrollY
        choices.removeAllViews()
        heading(R.string.frostflake_setup_shown)
        notebook()
        when (kind) {
            WidgetKind.CAPTURE -> pick(R.string.frostflake_setup_place, PLACES, settings.place) { change(settings.copy(place = it)) }
            WidgetKind.TASKS -> tasks()
            WidgetKind.DAILY -> ticked()
            WidgetKind.NOTE -> {
                row(getString(R.string.frostflake_setup_note), note?.name ?: settings.path.substringAfterLast('/').removeSuffix(".md").ifEmpty { getString(R.string.frostflake_setup_choose_note) }) {
                    chooseNote { change(settings.copy(path = it.path, paths = listOf(it)).also { _ -> note = it }) }
                }
                ticked()
            }
            WidgetKind.NOTES -> notes()
        }
        if (kind != WidgetKind.CAPTURE) hint(getString(R.string.frostflake_setup_seen))
        heading(R.string.frostflake_setup_look)
        pick(R.string.frostflake_theme, THEMES.filter { it.first != "you" || WidgetLook.canBeYou }, settings.theme) { change(settings.copy(theme = it)) }
        opacity()
        pick(getString(R.string.frostflake_setup_text), WidgetSettings.TEXTS.map { it.toString() to it.toString() }, settings.text.toString()) { change(settings.copy(text = it.toInt())) }
        choices.post { (choices.parent as View).scrollTo(0, at) }
        ask()
        draw()
    }

    private fun notebook() {
        val all = CaptureEntry.notebooks(this).filter { it.writable || kind != WidgetKind.CAPTURE }
        val last = all.firstOrNull { it.writable && it.here }?.name
        val first = "" to if (last == null) getString(R.string.frostflake_setup_last) else getString(R.string.frostflake_setup_last_named, last)
        val known = all.map { it.id to if (it.here) it.name else getString(R.string.frostflake_setup_away, it.name) }
        val gone = if (settings.vault.isEmpty() || known.any { it.first == settings.vault }) emptyList() else listOf(settings.vault to getString(R.string.frostflake_setup_gone))
        pick(getString(R.string.frostflake_setup_notebook), listOf(first) + known + gone, settings.vault) {
            // Another notebook has other notes, tags and folders.
            if (it != settings.vault) change(settings.copy(vault = it, path = "", paths = emptyList(), of = "").also { note = null })
        }
    }

    private fun tasks() {
        val shown = SHOWS.map { (value, label) -> value to getString(label) }
        row(getString(R.string.frostflake_setup_tasks), shown.first { it.first == settings.show }.second + if (settings.show == "week") ": ${getString(R.string.frostflake_setup_week_hint)}" else "") {
            choose(getString(R.string.frostflake_setup_tasks), shown, settings.show) { change(settings.copy(show = it, of = if (it == settings.show) settings.of else "")) }
        }
        if (settings.show == "tag") place(R.string.frostflake_show_tag, "tags", R.string.frostflake_setup_no_tags)
        if (settings.show == "folder") place(R.string.frostflake_show_folder, "folders", R.string.frostflake_setup_no_folders)
        pick(R.string.frostflake_by, GROUPS, settings.group) { change(settings.copy(group = it)) }
        switch(getString(R.string.frostflake_setup_done), getString(R.string.frostflake_setup_done_hint), settings.done) { change(settings.copy(done = it)) }
    }

    private fun ticked() =
        switch(getString(R.string.frostflake_setup_ticked), getString(R.string.frostflake_setup_ticked_hint), settings.done) { change(settings.copy(done = it)) }

    /** The tag or the folder, of those that tasks are in. */
    private fun place(label: Int, what: String, none: Int) {
        row(getString(label), settings.of.ifEmpty { "…" }) {
            val vault = settings.vault
            inCore({ FrostflakeCore.choices(applicationContext, vault, "places", "") }) { found ->
                val names = found?.optJSONArray(what).strings()
                val title = getString(label)
                if (names.isEmpty()) AlertDialog.Builder(this).setMessage(none).setPositiveButton(android.R.string.ok, null).show()
                else choose(title, names.map { it to it }, settings.of) { change(settings.copy(of = it)) }
            }
        }
    }

    private fun notes() {
        for ((at, note) in settings.paths.withIndex()) {
            val line = LinearLayout(this).apply { gravity = Gravity.CENTER_VERTICAL; minimumHeight = px(56); setPadding(px(16), 0, px(8), 0) }
            line.addView(icon(note.icon, note.color))
            line.addView(words(note.name, 15, R.color.frostflake_text), LinearLayout.LayoutParams(0, WRAP, 1f).apply { marginStart = px(12) })
            val paths = settings.paths
            if (at > 0) line.addView(button("arrowUp", getString(R.string.frostflake_setup_up, note.name)) {
                change(settings.copy(paths = paths.take(at - 1) + note + paths[at - 1] + paths.drop(at + 1)))
            })
            line.addView(button("x", getString(R.string.frostflake_setup_remove, note.name)) { change(settings.copy(paths = paths - note)) })
            choices.addView(line)
        }
        if (settings.paths.size < MOST) row(getString(R.string.frostflake_setup_add_note), "") {
            chooseNote { if (settings.paths.none { own -> own.path == it.path }) change(settings.copy(paths = settings.paths + it)) }
        }
    }

    /** Finds a note by words: the pinned ones come first. */
    private fun chooseNote(chosen: (WidgetSettings.Chosen) -> Unit) {
        val vault = settings.vault
        var found = emptyList<Pair<WidgetSettings.Chosen, String>>()
        val field = EditText(this).apply {
            hint = getString(R.string.frostflake_setup_find)
            isSingleLine = true
            textSize = 15f
        }
        val none = words(getString(R.string.frostflake_setup_nothing), 13, R.color.frostflake_text_muted).apply { setPadding(0, px(16), 0, px(16)); visibility = View.GONE }
        val adapter = object : BaseAdapter() {
            override fun getCount() = found.size
            override fun getItem(at: Int) = found[at]
            override fun getItemId(at: Int) = at.toLong()
            override fun getView(at: Int, old: View?, parent: ViewGroup): View {
                val (note, folder) = found[at]
                return LinearLayout(this@WidgetSetup).apply {
                    gravity = Gravity.CENTER_VERTICAL
                    minimumHeight = px(56)
                    addView(icon(note.icon, note.color))
                    addView(column().apply {
                        addView(words(note.name, 15, R.color.frostflake_text))
                        if (folder.isNotEmpty()) addView(words(folder, 13, R.color.frostflake_text_muted))
                    }, LinearLayout.LayoutParams(0, WRAP, 1f).apply { marginStart = px(12) })
                }
            }
        }
        val rows = ListView(this).apply { this.adapter = adapter; divider = null }
        val body = column().apply {
            setPadding(px(24), px(16), px(24), 0)
            addView(field)
            addView(none)
            addView(rows, LinearLayout.LayoutParams(MATCH, px(320)))
        }
        val dialog = AlertDialog.Builder(this).setTitle(R.string.frostflake_setup_choose_note).setView(body).setNegativeButton(android.R.string.cancel, null).create()
        fun find() {
            val typed = field.text.toString()
            inCore({ FrostflakeCore.choices(applicationContext, vault, "notes", typed) }) { answer ->
                // An answer to what was typed before the last letter.
                if (typed != field.text.toString()) return@inCore
                val notes = answer?.optJSONArray("notes") ?: JSONArray()
                found = (0 until notes.length()).map { notes.getJSONObject(it) }
                    .map { WidgetSettings.Chosen(it.getString("path"), it.getString("name"), it.getString("icon"), it.getString("color")) to it.getString("folder") }
                none.visibility = if (found.isEmpty()) View.VISIBLE else View.GONE
                adapter.notifyDataSetChanged()
            }
        }
        field.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(text: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(text: CharSequence?, start: Int, before: Int, count: Int) = Unit
            override fun afterTextChanged(text: Editable?) = find()
        })
        rows.setOnItemClickListener { _, _, at, _ ->
            dialog.dismiss()
            chosen(found[at].first)
        }
        find()
        dialog.show()
    }

    private fun opacity() {
        val title = getString(R.string.frostflake_setup_opacity)
        val value = words(getString(R.string.frostflake_setup_percent, settings.opacity), 13, R.color.frostflake_text_muted)
        val line = column().apply { setPadding(px(16), px(8), px(16), px(8)) }
        line.addView(words(title, 15, R.color.frostflake_text))
        line.addView(value)
        line.addView(SeekBar(this).apply {
            max = 20
            progress = settings.opacity / 5
            contentDescription = title
            minimumHeight = px(48)
            setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(bar: SeekBar, at: Int, user: Boolean) {
                    if (!user) return
                    settings = settings.copy(opacity = at * 5)
                    value.text = getString(R.string.frostflake_setup_percent, settings.opacity)
                    draw()
                }
                override fun onStartTrackingTouch(bar: SeekBar) = Unit
                override fun onStopTrackingTouch(bar: SeekBar) = Unit
            })
        })
        choices.addView(line)
    }

    /** Asks the core what the widget would show, when that is not known for these choices. */
    private fun ask() {
        if (kind == WidgetKind.CAPTURE) return
        val wish = settings.wish(kind)
        if (wish.toString() == asked) return
        asked = wish.toString()
        inCore({ FrostflakeCore.preview(applicationContext, ListWidget.today(), wish) }) {
            if (asked == wish.toString()) {
                list = it
                draw()
            }
        }
    }

    private fun draw() {
        val options = getSystemService(AppWidgetManager::class.java).getAppWidgetOptions(id)
        val most = resources.configuration.screenWidthDp - 64
        val room = PREVIEW_DP - 24
        // As big as it is on the home screen, or as it will be at first.
        val width = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH).takeIf { it > 0 } ?: if (kind == WidgetKind.CAPTURE) 64 else 300
        val height = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT).takeIf { it > 0 } ?: if (kind == WidgetKind.NOTES) 88 else room
        val (wide, high) = minOf(width, most) to minOf(height, room)
        preview.removeAllViews()
        if (list == null && kind != WidgetKind.CAPTURE) return
        val view = WidgetDraw(this, id, "", kind, settings).draw(list, wide, high, height < 2 * PREVIEW_DP).apply(this, preview)
        view.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        preview.addView(view, FrameLayout.LayoutParams(px(wide), px(high), Gravity.CENTER))
    }

    private fun save() {
        if (!complete) return
        val (app, next) = applicationContext to settings
        save.isEnabled = false
        next.save(app, id)
        // Drawn before the home screen shows it, so that it never looks as it was.
        inCore({ if (kind == WidgetKind.CAPTURE) CaptureWidget.draw(app, app.getSystemService(AppWidgetManager::class.java), id) else ListWidget.refresh(app) }) {
            if (kind != WidgetKind.CAPTURE) TaskWidgetJob.begin(app)
            setResult(RESULT_OK, answer())
            finish()
        }
    }

    /** Does [work] behind the ticks and lists under way, and [then] here. */
    private fun <T> inCore(work: () -> T, then: (T?) -> Unit) = ListWidget.work.execute {
        val found = try {
            work()
        } catch (error: Exception) {
            android.util.Log.e("Frostflake", "widget setup: ${error.javaClass.simpleName}")
            null
        }
        runOnUiThread { if (!isDestroyed) then(found) }
    }

    // The parts of the page.

    private fun column() = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }

    private fun words(text: String, size: Int, color: Int) = TextView(this).apply {
        this.text = text
        textSize = size.toFloat()
        setTextColor(getColor(color))
    }

    private fun icon(name: String, color: String) = ImageView(this).apply {
        setImageDrawable(BitmapDrawable(resources, WidgetLook.icon(this@WidgetSetup, name)))
        imageTintList = ColorStateList.valueOf(WidgetLook.typeColor(this@WidgetSetup, color) ?: getColor(R.color.frostflake_text_muted))
        layoutParams = LinearLayout.LayoutParams(px(24), px(24))
    }

    private fun button(name: String, label: String, tapped: () -> Unit) = icon(name, "").apply {
        contentDescription = label
        scaleType = ImageView.ScaleType.CENTER
        layoutParams = LinearLayout.LayoutParams(px(48), px(48))
        asButton(this)
        setBackgroundResource(ripple(true))
        setOnClickListener { tapped() }
    }

    private fun heading(text: Int) = choices.addView(words(getString(text), 13, R.color.frostflake_text_muted).apply {
        setTypeface(typeface, android.graphics.Typeface.BOLD)
        setPadding(px(16), px(16), px(16), px(4))
        ViewCompat.setAccessibilityHeading(this, true)
    })

    private fun hint(text: String) = choices.addView(words(text, 13, R.color.frostflake_text_muted).apply { setPadding(px(16), px(4), px(16), px(4)) })

    private fun row(label: String, value: String, tapped: () -> Unit) {
        choices.addView(column().apply {
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = px(56)
            setPadding(px(16), px(8), px(16), px(8))
            addView(words(label, 15, if (value.isEmpty()) R.color.frostflake_accent_ink else R.color.frostflake_text))
            if (value.isNotEmpty()) addView(words(value, 13, R.color.frostflake_text_muted).apply { maxLines = 2; ellipsize = TextUtils.TruncateAt.END })
            asButton(this)
            setBackgroundResource(ripple(false))
            setOnClickListener { tapped() }
        })
    }

    private fun pick(label: Int, options: List<Pair<String, Int>>, value: String, chosen: (String) -> Unit) =
        pick(getString(label), options.map { it.first to getString(it.second) }, value, chosen)

    private fun pick(label: String, options: List<Pair<String, String>>, value: String, chosen: (String) -> Unit) =
        row(label, options.firstOrNull { it.first == value }?.second ?: value) { choose(label, options, value, chosen) }

    private fun choose(title: String, options: List<Pair<String, String>>, value: String, chosen: (String) -> Unit) {
        AlertDialog.Builder(this).setTitle(title)
            .setSingleChoiceItems(options.map { it.second }.toTypedArray(), options.indexOfFirst { it.first == value }) { dialog, at ->
                dialog.dismiss()
                chosen(options[at].first)
            }
            .setNegativeButton(android.R.string.cancel, null).show()
    }

    private fun switch(label: String, more: String, on: Boolean, changed: (Boolean) -> Unit) {
        @Suppress("UseSwitchCompatOrMaterialCode")
        choices.addView(Switch(this).apply {
            text = android.text.SpannableStringBuilder(label).append("\n").append(more).apply {
                setSpan(android.text.style.RelativeSizeSpan(13f / 15f), label.length, length, 0)
                setSpan(android.text.style.ForegroundColorSpan(getColor(R.color.frostflake_text_muted)), label.length, length, 0)
            }
            textSize = 15f
            setTextColor(getColor(R.color.frostflake_text))
            minimumHeight = px(56)
            setPadding(px(16), px(8), px(16), px(8))
            isChecked = on
            setOnCheckedChangeListener { _, now -> changed(now) }
        })
    }

    private fun asButton(view: View) {
        view.isClickable = true
        view.isFocusable = true
        ViewCompat.setAccessibilityDelegate(view, object : androidx.core.view.AccessibilityDelegateCompat() {
            override fun onInitializeAccessibilityNodeInfo(host: View, info: androidx.core.view.accessibility.AccessibilityNodeInfoCompat) {
                super.onInitializeAccessibilityNodeInfo(host, info)
                info.className = "android.widget.Button"
            }
        })
    }

    private fun ripple(round: Boolean): Int {
        val found = android.util.TypedValue()
        theme.resolveAttribute(if (round) android.R.attr.selectableItemBackgroundBorderless else android.R.attr.selectableItemBackground, found, true)
        return found.resourceId
    }

    private fun px(dp: Int) = Math.round(dp * resources.displayMetrics.density)

    private fun JSONArray?.strings() = if (this == null) emptyList() else (0 until length()).map { getString(it) }

    companion object {
        private const val KEY_SETTINGS = "settings"
        private const val PREVIEW_DP = 224
        private const val MOST = 12
        private const val MATCH = ViewGroup.LayoutParams.MATCH_PARENT
        private const val WRAP = ViewGroup.LayoutParams.WRAP_CONTENT
        private val PLACES = listOf("inbox" to R.string.frostflake_setup_inbox, "daily" to R.string.frostflake_setup_daily)
        private val SHOWS = listOf(
            "open" to R.string.frostflake_show_open, "today" to R.string.frostflake_show_today, "week" to R.string.frostflake_show_week,
            "tag" to R.string.frostflake_show_tag, "folder" to R.string.frostflake_show_folder,
        )
        private val GROUPS = listOf(
            "due" to R.string.frostflake_by_due, "priority" to R.string.frostflake_by_priority, "status" to R.string.frostflake_by_status,
            "tag" to R.string.frostflake_by_tag, "note" to R.string.frostflake_by_note, "folder" to R.string.frostflake_by_folder,
            "none" to R.string.frostflake_by_none,
        )
        private val THEMES = listOf(
            "system" to R.string.frostflake_theme_system, "light" to R.string.frostflake_theme_light, "dark" to R.string.frostflake_theme_dark,
            "you" to R.string.frostflake_theme_you,
        )

        fun intent(context: Context, id: Int): Intent = Intent(context, WidgetSetup::class.java)
            .setData(Uri.parse("frostflake-widget:$id")).putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

        fun pending(context: Context, id: Int): PendingIntent =
            PendingIntent.getActivity(context, 0, intent(context, id), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }
}
