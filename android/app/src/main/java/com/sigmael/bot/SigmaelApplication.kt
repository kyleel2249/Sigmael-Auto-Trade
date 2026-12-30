package com.sigmael.bot

import android.app.Application
import com.sigmael.bot.data.LocalEngine
import com.sigmael.bot.data.PhoneDirect
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Starts the on-phone engine and runs its scheduled work for as long as the app's process lives. */
class SigmaelApplication : Application() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun onCreate() {
        super.onCreate()
        LocalEngine.init(this)
        scope.launch {
            var minute = 0L
            while (true) {
                delay(if (minute == 0L) 10_000L else 60_000L)
                attempt { LocalEngine.tick("* * * * *") }
                if (minute % 15 == 0L) attempt { LocalEngine.tick("*/15 * * * *") }
                // The agent service guards open trades while it runs; otherwise the same guard runs here.
                val phone = PhoneDirect(this@SigmaelApplication)
                if (phone.enabled && !phone.needsService) attempt { phone.guard() }
                minute++
            }
        }
    }

    private suspend fun attempt(work: suspend () -> Unit) {
        try {
            work()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            android.util.Log.w("Sigmael", "Scheduled work failed: ${e.message}")
        }
    }
}
