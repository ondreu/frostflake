package dev.frostflake.Frostflake

import android.app.Activity
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.wifi.WifiManager
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.Process
import android.text.format.DateUtils
import android.util.Log
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.LifecycleOwner
import java.util.concurrent.Executors
import kotlin.concurrent.thread

/**
 * Keeps the user's devices in sync while the app is closed, when the user
 * switched that on. What is synced, and when it is the app's turn instead, is
 * the Rust core's (background_sync.rs); this keeps the process, wakes it
 * every quarter of an hour, tells it how the phone is, and shows the
 * notification. It has a process of its own: the app's ends with its window.
 *
 * The kind of service and what Android allows it: docs/background-sync.md.
 */
class SyncService : Service() {
    private val main = Handler(Looper.getMainLooper())
    private val visits = Executors.newSingleThreadExecutor()
    /** Apart from the visits: a pause ends one that runs. */
    private val orders = Executors.newSingleThreadExecutor()
    private lateinit var awake: PowerManager.WakeLock
    private lateinit var hears: WifiManager.MulticastLock

    private var network = false
    private var wifi = false
    private var charging = false
    private var state = ""
    private var text = ""
    private var ready = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        awake = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "frostflake:sync").apply { setReferenceCounted(false) }
        hears = applicationContext.getSystemService(WifiManager::class.java).createMulticastLock("frostflake:sync").apply { setReferenceCounted(false) }
        text = getString(R.string.frostflake_sync_starting)
        running = this
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Android ends the app when this does not come at once.
        if (!comeForward()) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (!FrostflakeCore.syncWanted(this)) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (!ready) begin()
        getSystemService(NotificationManager::class.java).cancel(STOPPED)
        when (intent?.action) {
            PAUSE, RESUME -> orders.execute { FrostflakeCore.syncPause(this, intent.action == PAUSE) }
            SETTINGS -> orders.execute { FrostflakeCore.syncSettings() }
        }
        return START_STICKY
    }

    private fun comeForward(): Boolean = try {
        if (Build.VERSION.SDK_INT >= 29) startForeground(NOTICE, notice(), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
        else startForeground(NOTICE, notice())
        // Android shows this one a little later, over a newer one of `show`.
        main.postDelayed({ if (running === this) getSystemService(NotificationManager::class.java).notify(NOTICE, notice()) }, 1_000)
        true
    } catch (error: RuntimeException) {
        // Android refuses it when it starts this again by itself, with the app
        // long out of sight. An alarm may, when the user allows those.
        refused(this, error)
        alarm(this, System.currentTimeMillis() + 60_000)
        false
    }

    private fun begin() {
        look()
        ready = FrostflakeCore.syncStart(this, network, wifi, charging)
        if (!ready) {
            Log.e("Frostflake", "background sync did not start")
            return
        }
        getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(way, main)
        registerReceiver(power, IntentFilter().apply {
            addAction(Intent.ACTION_POWER_CONNECTED)
            addAction(Intent.ACTION_POWER_DISCONNECTED)
        })
        thread(name = "sync-notice") { follow() }
        next(this)
    }

    private val way = object : ConnectivityManager.NetworkCallback() {
        override fun onCapabilitiesChanged(now: Network, can: NetworkCapabilities) = changed(true, isWifi(can), charging)
        override fun onLost(gone: Network) = changed(false, false, charging)
    }

    private val power = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = changed(network, wifi, intent.action == Intent.ACTION_POWER_CONNECTED)
    }

    /** How the phone is when this starts; later it says so itself. */
    private fun look() {
        val networks = getSystemService(ConnectivityManager::class.java)
        val can = networks.getNetworkCapabilities(networks.activeNetwork)
        network = can != null
        wifi = can != null && isWifi(can)
        val battery = registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        charging = (battery?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) ?: 0) != 0
    }

    /** A cable counts, too. Over a VPN Android names both. */
    private fun isWifi(can: NetworkCapabilities) =
        can.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || can.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)

    /** The strength of the signal comes here, too: only what matters goes on. */
    private fun changed(network: Boolean, wifi: Boolean, charging: Boolean) {
        if (network == this.network && wifi == this.wifi && charging == this.charging) return
        this.network = network
        this.wifi = wifi
        this.charging = charging
        orders.execute { if (FrostflakeCore.syncPhone(network, wifi, charging)) main.post(::visitSoon) }
    }

    /** A new network is rarely ready at once, and often followed by the next. */
    private fun visitSoon() {
        main.removeCallbacks(visiting)
        main.postDelayed(visiting, 3000)
    }

    private val visiting = Runnable { visit() }

    /** Meets the other devices once. The phone stays awake until that is over. */
    fun visit() {
        if (!ready) return
        awake.acquire(MOST)
        visits.execute {
            FrostflakeCore.syncVisit()
            main.post(::rest)
        }
    }

    private fun rest() {
        if (state == WORKING) return
        if (awake.isHeld) awake.release()
        if (hears.isHeld) hears.release()
    }

    /** Shows each new state; sleeps in between. */
    private fun follow() {
        var seen = 0L
        while (running === this) {
            val news = FrostflakeCore.syncNews(seen) ?: return
            seen = news.version
            main.post { show(news) }
        }
    }

    private fun show(news: Shown) {
        if (running !== this) return
        // For a look with adb: no name and no place, only the state.
        if (news.state != state) Log.i("Frostflake", "background sync: ${news.state}")
        state = news.state
        if (state == WORKING) {
            // Another device called, or a visit began. Without this the phone
            // may fall asleep in the middle; many also hear no calls to all
            // devices of the network.
            awake.acquire(MOST)
            hears.acquire()
        } else {
            rest()
        }
        val now = said(news)
        if (now == text) return
        text = now
        getSystemService(NotificationManager::class.java).notify(NOTICE, notice())
    }

    private fun said(news: Shown): String {
        val state = when (news.state) {
            "app" -> getString(R.string.frostflake_sync_app)
            "paused" -> getString(R.string.frostflake_sync_paused)
            "wifi" -> getString(R.string.frostflake_sync_wifi)
            "charger" -> getString(R.string.frostflake_sync_charger)
            "offline" -> getString(R.string.frostflake_sync_offline)
            "nothing" -> if (news.failed > 0) "" else getString(R.string.frostflake_sync_nothing)
            WORKING -> getString(R.string.frostflake_sync_working)
            else -> if (news.last == null) getString(R.string.frostflake_sync_alone) else getString(
                R.string.frostflake_sync_last,
                DateUtils.formatSameDayTime(news.last * 1000, System.currentTimeMillis(), java.text.DateFormat.MEDIUM, java.text.DateFormat.SHORT),
            )
        }
        return if (news.failed == 0) state else "$state ${getString(R.string.frostflake_sync_failed)}".trim()
    }

    private fun notice(): Notification {
        channel(this)
        val paused = state == "paused"
        val button = PendingIntent.getForegroundService(
            this, 0, Intent(this, SyncService::class.java).setAction(if (paused) RESUME else PAUSE),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.frostflake_ic_sync)
            .setContentTitle(getString(R.string.frostflake_sync))
            .setContentText(text)
            .setStyle(Notification.BigTextStyle().bigText(text))
            .setCategory(Notification.CATEGORY_SERVICE)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setOngoing(true)
            .setContentIntent(open(this))
            .addAction(Notification.Action.Builder(null, getString(if (paused) R.string.frostflake_sync_resume else R.string.frostflake_sync_pause), button).build())
            // Android would hold it back at first: who just switched it on should see what came of it.
            .apply { if (Build.VERSION.SDK_INT >= 31) setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE) }
            .build()
    }

    override fun onDestroy() {
        running = null
        // Ended by Android, it is to come back; switched off, it is not.
        if (!FrostflakeCore.syncWanted(this)) getSystemService(AlarmManager::class.java).cancel(wake(this))
        state = ""
        rest()
        if (ready) {
            getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(way)
            unregisterReceiver(power)
            // The process is there for this alone.
            FrostflakeCore.syncEnd()
            thread {
                FrostflakeCore.syncStop()
                // Unless it was switched on again meanwhile.
                main.post { if (running == null) Process.killProcess(Process.myPid()) }
            }
        }
        super.onDestroy()
    }

    /** What the core says (`keeper::Shown`). [last] is in seconds since 1970. */
    class Shown(val version: Long, val state: String, val last: Long?, val failed: Int)

    companion object {
        private const val CHANNEL = "sync"
        private const val NOTICE = 1
        private const val STOPPED = 2
        private const val WORKING = "working"
        private const val PAUSE = "dev.frostflake.Frostflake.SYNC_PAUSE"
        private const val RESUME = "dev.frostflake.Frostflake.SYNC_RESUME"
        private const val SETTINGS = "dev.frostflake.Frostflake.SYNC_SETTINGS"
        /** `keeper::EVERY`. */
        private const val EVERY = 15 * 60_000L
        private const val MOST = 10 * 60_000L

        /** In this service's process only. */
        internal var running: SyncService? = null

        /** Starts the service, tells it what was chosen, or ends it. */
        fun update(context: Context) {
            val service = Intent(context, SyncService::class.java).setAction(SETTINGS)
            val wanted = FrostflakeCore.syncWanted(context)
            // While it is off, no alarm and no restart of the phone starts a process.
            context.packageManager.setComponentEnabledSetting(
                ComponentName(context, SyncReceiver::class.java),
                if (wanted) PackageManager.COMPONENT_ENABLED_STATE_ENABLED else PackageManager.COMPONENT_ENABLED_STATE_DEFAULT,
                PackageManager.DONT_KILL_APP,
            )
            if (wanted) return start(context, service)
            context.stopService(service)
            context.getSystemService(NotificationManager::class.java).cancel(STOPPED)
        }

        internal fun start(context: Context, service: Intent = Intent(context, SyncService::class.java)) {
            try {
                context.startForegroundService(service)
            } catch (error: IllegalStateException) {
                refused(context, error)
            }
        }

        /** Android lets it start only when the app is opened. Said aloud: the user counts on it. */
        private fun refused(context: Context, error: RuntimeException) {
            Log.w("Frostflake", "background sync waits: ${error.javaClass.simpleName}")
            channel(context)
            val text = context.getString(R.string.frostflake_sync_stopped)
            context.getSystemService(NotificationManager::class.java).notify(
                STOPPED,
                Notification.Builder(context, CHANNEL)
                    .setSmallIcon(R.drawable.frostflake_ic_sync)
                    .setContentTitle(context.getString(R.string.frostflake_sync))
                    .setContentText(text)
                    .setStyle(Notification.BigTextStyle().bigText(text))
                    .setOnlyAlertOnce(true)
                    .setAutoCancel(true)
                    .setContentIntent(open(context))
                    .build(),
            )
        }

        private fun channel(context: Context) = context.getSystemService(NotificationManager::class.java).createNotificationChannel(
            // Low: no sound, and no icon that jumps into view.
            NotificationChannel(CHANNEL, context.getString(R.string.frostflake_sync), NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) },
        )

        private fun open(context: Context): PendingIntent? = context.packageManager.getLaunchIntentForPackage(context.packageName)
            ?.let { PendingIntent.getActivity(context, 0, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE) }

        /** The app and the service take turns; the app says when it is in sight. */
        fun watch(activity: Activity) {
            (activity as? LifecycleOwner)?.lifecycle?.addObserver(LifecycleEventObserver { _, event ->
                if (event == Lifecycle.Event.ON_START) FrostflakeCore.inSight(true)
                if (event == Lifecycle.Event.ON_STOP) FrostflakeCore.inSight(false)
            })
            update(activity)
        }

        /** Every phone wakes at the same minutes: two that sleep meet then. */
        internal fun next(context: Context) = alarm(context, (System.currentTimeMillis() / EVERY + 1) * EVERY)

        private fun alarm(context: Context, at: Long) {
            val alarms = context.getSystemService(AlarmManager::class.java)
            if (Reminders.exact(context)) alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, wake(context))
            else alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, wake(context))
        }

        private fun wake(context: Context): PendingIntent = PendingIntent.getBroadcast(
            context, 0, Intent(context, SyncReceiver::class.java).setAction(SyncReceiver.VISIT),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }
}

/** The quarter of an hour is over, or the phone or the app was started anew. */
class SyncReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (!FrostflakeCore.syncWanted(context)) return
        // First, so that it is tried again when Android refuses it now.
        SyncService.next(context)
        val service = SyncService.running
        if (service == null) SyncService.start(context) else if (intent.action == VISIT) service.visit()
    }

    companion object {
        const val VISIT = "dev.frostflake.Frostflake.SYNC_VISIT"
    }
}
