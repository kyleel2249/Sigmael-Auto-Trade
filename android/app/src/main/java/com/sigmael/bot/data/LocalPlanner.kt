package com.sigmael.bot.data

import android.annotation.SuppressLint
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.webkit.WebViewClient
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.json.JSONObject

/** Runs the bundled agent engine on this phone. Call off the main thread. */
object LocalPlanner {
    private val main = Handler(Looper.getMainLooper())
    private var web: WebView? = null
    @Volatile private var ready = CountDownLatch(1)
    @Volatile private var finished = CountDownLatch(1)
    @Volatile private var result: Pair<Int, String>? = null

    private class Bridge {
        @JavascriptInterface
        fun get(url: String): String {
            val target = URL(url)
            require(target.protocol == "https" && (target.host == "api.bitget.com" || target.host == "capi.bitget.com"))
            val connection = target.openConnection() as HttpURLConnection
            return try {
                connection.connectTimeout = 10_000
                connection.readTimeout = 10_000
                connection.instanceFollowRedirects = false
                val status = connection.responseCode
                val stream = if (status < 400) connection.inputStream else connection.errorStream
                JSONObject().put("status", status).put("body", stream?.bufferedReader()?.use { it.readText() }.orEmpty()).toString()
            } catch (e: java.io.IOException) {
                JSONObject().put("status", 503).put("body", "{}").toString()
            } finally {
                connection.disconnect()
            }
        }

        @JavascriptInterface
        fun done(status: Int, body: String) {
            result = status to body
            finished.countDown()
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun start(context: Context) {
        if (web != null) return
        val source = context.assets.open("engine.js").bufferedReader().use { it.readText() }
        ready = CountDownLatch(1)
        web = WebView(context).apply {
            settings.javaScriptEnabled = true
            settings.blockNetworkLoads = true
            addJavascriptInterface(Bridge(), "SigmaelNative")
            webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView, url: String) {
                    view.evaluateJavascript(source) { ready.countDown() }
                }
            }
            loadDataWithBaseURL("https://phone.local/", "<html></html>", "text/html", "utf-8", null)
        }
    }

    private fun reset() = main.post {
        web?.destroy()
        web = null
    }

    @Synchronized
    fun plan(context: Context, request: JSONObject): JSONObject {
        val app = context.applicationContext
        main.post { start(app) }
        var waited = 0
        while (web == null && waited++ < 100) Thread.sleep(50)
        if (!ready.await(30, TimeUnit.SECONDS)) {
            reset()
            throw TradeException("The on-phone agent engine did not start.")
        }
        finished = CountDownLatch(1)
        result = null
        val script = "sigmaelPlan(${JSONObject.quote(request.toString())})"
        main.post { web?.evaluateJavascript(script, null) }
        if (!finished.await(90, TimeUnit.SECONDS)) {
            reset()
            throw TradeException("The on-phone agent engine timed out.")
        }
        val (status, body) = result ?: throw TradeException("The on-phone agent engine returned nothing.")
        val json = JSONObject(body)
        if (status != 200) throw TradeException(json.optString("message").ifBlank { json.optString("error", "Agent engine error $status") })
        return json
    }
}
