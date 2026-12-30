package com.sigmael.bot

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import com.sigmael.bot.data.PhoneDirect
import com.sigmael.bot.data.TradeException
import com.sigmael.bot.domain.PositionAlerts
import com.sigmael.bot.data.TradeApiClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject

/** Native trade notifications. A WebView cannot receive browser push, so the app reads the same feed itself. */
object TradeAlerts {
    private const val CHANNEL = "trade-alerts"
    /** Server titles the phone's own read already covers. */
    private val FROM_PHONE = listOf("Trade opened", "Trade closed", "Position size changed", "Exchange disconnected", "Exchange connection restored", "Server cannot read Bitget")
    private val lock = Mutex()

    suspend fun check(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java)
        if (!manager.areNotificationsEnabled()) return
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "Trade alerts", NotificationManager.IMPORTANCE_HIGH))
        val prefs = context.getSharedPreferences("trade-alerts", Context.MODE_PRIVATE)
        val api = TradeApiClient()
        val open = PendingIntent.getActivity(context, 0, Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)
        // The phone reads the live account itself: the server's location may be refused by Bitget.
        val phoneRead = lock.withLock { checkPhone(context, prefs) { id, title, body -> post(context, manager, open, id, "LIVE · $title", body) } }
        for (mode in listOf("demo", "live")) {
            var notes = runCatching { api.notifications(mode) }.getOrNull() ?: continue
            val newest = notes.maxOfOrNull { it.at } ?: 0L
            if (mode == "live" && phoneRead) notes = notes.filterNot { note -> FROM_PHONE.any { note.title.startsWith(it) } }
            val last = prefs.getLong(mode, -1L)
            if (last >= 0) notes.filter { it.at > last }.take(8).reversed().forEach {
                post(context, manager, open, it.id, (if (mode == "live") "LIVE · " else "Demo · ") + it.title, it.body)
            }
            prefs.edit().putLong(mode, maxOf(last, newest)).apply()
        }
    }

    private fun post(context: Context, manager: NotificationManager, open: PendingIntent, id: String, title: String, body: String) {
        manager.notify(id, 1, Notification.Builder(context, CHANNEL)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(Notification.BigTextStyle().bigText(body))
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setContentIntent(open).setAutoCancel(true).build())
    }

    /** Alerts from the phone's own Bitget read. False when there are no keys or the read failed. */
    private suspend fun checkPhone(context: Context, prefs: SharedPreferences, notify: (String, String, String) -> Unit): Boolean {
        val phone = PhoneDirect(context)
        if (!phone.hasKeys) {
            prefs.edit().remove("phonePositions").remove("phoneDown").apply()
            return false
        }
        val positions = try {
            phone.positions()
        } catch (e: TradeException) {
            // Being offline says nothing about the exchange, so only a refusal from Bitget is reported, once.
            if (e.message != "Network unavailable." && !prefs.getBoolean("phoneDown", false)) {
                notify("phone-connection", "Exchange disconnected", "This phone could not read Bitget: ${e.message}")
                prefs.edit().putBoolean("phoneDown", true).apply()
            }
            return false
        }
        if (prefs.getBoolean("phoneDown", false)) notify("phone-connection", "Exchange connection restored", "Account data is being read again.")
        val previous = prefs.getString("phonePositions", null)?.let { stored ->
            runCatching { JSONObject(stored).let { json -> json.keys().asSequence().associateWith(json::getDouble) } }.getOrNull()
        }
        PositionAlerts.diff(previous, positions).forEach { notify(it.id, it.title, it.body) }
        val next = JSONObject()
        positions.forEach { next.put(PositionAlerts.key(it), it.size) }
        prefs.edit().putString("phonePositions", next.toString()).putBoolean("phoneDown", false).apply()
        return true
    }

    /** Fallback while the auto-trade service is off. Android allows no more than one run every 15 minutes. */
    fun schedule(context: Context) {
        val scheduler = context.getSystemService(JobScheduler::class.java)
        if (scheduler.getPendingJob(52) != null) return
        scheduler.schedule(JobInfo.Builder(52, ComponentName(context, TradeAlertJob::class.java))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPeriodic(15 * 60_000L).setPersisted(true).build())
    }
}

class TradeAlertJob : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        CoroutineScope(Dispatchers.Main).launch {
            runCatching { TradeAlerts.check(applicationContext) }
            jobFinished(params, false)
        }
        return true
    }
    override fun onStopJob(params: JobParameters) = true
}
