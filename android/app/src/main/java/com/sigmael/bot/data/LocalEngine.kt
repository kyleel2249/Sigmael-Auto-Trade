package com.sigmael.bot.data

import android.annotation.SuppressLint
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebView
import android.webkit.WebViewClient
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicInteger
import org.json.JSONArray
import org.json.JSONObject

class EngineResponse(val status: Int, val headers: List<Pair<String, String>>, val body: ByteArray) {
    fun header(name: String): String? = headers.firstOrNull { it.first.equals(name, true) }?.second
    fun headers(name: String): List<String> = headers.filter { it.first.equals(name, true) }.map { it.second }
    fun text(): String = body.toString(Charsets.UTF_8)
}

/** The application server, running inside the app. Its only network access is signed or public reads from Bitget. */
object LocalEngine {
    const val ORIGIN = "https://sigmael.device"
    private val main = Handler(Looper.getMainLooper())
    private val network = Executors.newFixedThreadPool(8)
    private val sequence = AtomicInteger()
    private val waiting = ConcurrentHashMap<Int, CompletableFuture<EngineResponse>>()
    private lateinit var app: Context
    private lateinit var sql: LocalSql
    private var web: WebView? = null
    private var ready: CompletableFuture<WebView>? = null

    fun init(context: Context) {
        if (::app.isInitialized) return
        app = context.applicationContext
        sql = LocalSql(app)
    }

    val context: Context get() = app

    private class Bridge {
        @JavascriptInterface
        fun sql(name: String, request: String): String = sql.run(name, request)

        /** The owner's own keys, for reading this account. Orders are never signed here. */
        @JavascriptInterface
        fun secrets(): String {
            val keys = runCatching { PhoneDirect(app).savedKeys() }.getOrNull() ?: return "{}"
            return JSONObject().put("BITGET_API_KEY", keys.key).put("BITGET_API_SECRET", keys.secret)
                .put("BITGET_API_PASSPHRASE", keys.passphrase).toString()
        }

        @JavascriptInterface
        fun fetch(id: Int, url: String, headers: String) {
            network.execute {
                val reply = read(url, headers).toString()
                main.post { web?.evaluateJavascript("__fetched($id, ${JSONObject.quote(reply)})", null) }
            }
        }

        @JavascriptInterface
        fun reply(id: Int, message: String) {
            val future = waiting.remove(id) ?: return
            runCatching {
                val json = JSONObject(message)
                val headers = json.getJSONArray("headers")
                EngineResponse(
                    json.getInt("status"),
                    (0 until headers.length()).map { headers.getJSONArray(it) }.map { it.getString(0) to it.getString(1) },
                    Base64.decode(json.getString("body"), Base64.DEFAULT)
                )
            }.onSuccess { future.complete(it) }.onFailure { future.completeExceptionally(it) }
        }
    }

    /** A GET from Bitget. Status 0 means it could not be reached. */
    private fun read(url: String, headers: String): JSONObject {
        var connection: HttpURLConnection? = null
        return try {
            val target = URL(url)
            require(target.protocol == "https" && (target.host == "api.bitget.com" || target.host == "capi.bitget.com"))
            connection = target.openConnection() as HttpURLConnection
            connection.requestMethod = "GET"
            connection.connectTimeout = 10_000
            connection.readTimeout = 15_000
            connection.instanceFollowRedirects = false
            val sent = JSONObject(headers)
            sent.keys().forEach { connection.setRequestProperty(it, sent.getString(it)) }
            val status = connection.responseCode
            val stream = if (status < 400) connection.inputStream else connection.errorStream
            JSONObject().put("status", status).put("body", stream?.bufferedReader()?.use { it.readText() }.orEmpty())
        } catch (e: Exception) {
            JSONObject().put("status", 0).put("body", "")
        } finally {
            connection?.disconnect()
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun create(started: CompletableFuture<WebView>) {
        try {
            val source = app.assets.open("server.js").bufferedReader().use { it.readText() }
            web = WebView(app).apply {
                settings.javaScriptEnabled = true
                settings.blockNetworkLoads = true
                addJavascriptInterface(Bridge(), "SigmaelNative")
                webViewClient = object : WebViewClient() {
                    override fun onPageFinished(view: WebView, url: String) {
                        view.evaluateJavascript(source) { started.complete(view) }
                    }

                    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                        discard()
                        return true
                    }
                }
                loadDataWithBaseURL("$ORIGIN/", "<html></html>", "text/html", "utf-8", null)
            }
        } catch (e: Exception) {
            started.completeExceptionally(e)
        }
    }

    /** Drops a stopped engine so the next request starts a fresh one. Main thread only. */
    private fun discard() {
        web?.destroy()
        web = null
        synchronized(this) { ready = null }
        waiting.values.forEach { it.completeExceptionally(IOException("The on-phone engine restarted.")) }
        waiting.clear()
    }

    private fun engine(): CompletableFuture<WebView> = synchronized(this) {
        ready ?: CompletableFuture<WebView>().also { started ->
            ready = started
            main.post { create(started) }
        }
    }

    private fun call(timeoutMs: Long, script: (Int) -> String): EngineResponse {
        check(Looper.myLooper() != Looper.getMainLooper()) { "Call the engine off the main thread." }
        val id = sequence.incrementAndGet()
        val future = CompletableFuture<EngineResponse>()
        try {
            val view = engine().get(30, TimeUnit.SECONDS)
            waiting[id] = future
            val code = script(id)
            main.post { view.evaluateJavascript(code, null) }
            return future.get(timeoutMs, TimeUnit.MILLISECONDS)
        } catch (e: TimeoutException) {
            throw IOException("The on-phone engine did not answer in time.")
        } catch (e: ExecutionException) {
            throw IOException(e.cause?.message ?: "The on-phone engine failed.")
        } finally {
            waiting.remove(id)
        }
    }

    fun handle(method: String, path: String, headers: Map<String, String>, body: String?, timeoutMs: Long = 90_000): EngineResponse {
        require(path.startsWith("/")) { "A path is required." }
        val pairs = JSONArray()
        headers.forEach { (name, value) -> pairs.put(JSONArray().put(name).put(value)) }
        val message = JSONObject().put("method", method).put("path", path).put("headers", pairs).put("body", body ?: JSONObject.NULL).toString()
        return call(timeoutMs) { "sigmaelHandle($it, ${JSONObject.quote(message)})" }
    }

    /** The scheduled work: monitors, records, alerts and Demo exits. */
    fun tick(cron: String) {
        call(120_000) { "sigmaelTick($it, ${JSONObject.quote(cron)})" }
    }
}
