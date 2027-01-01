package com.sigmael.bot.ui

import com.sigmael.bot.data.APP_USER_AGENT
import android.annotation.SuppressLint
import android.os.Build
import android.os.Environment
import android.webkit.CookieManager
import android.webkit.URLUtil
import android.widget.Toast
import android.net.Uri
import android.view.ViewGroup
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import com.sigmael.bot.data.LocalEngine
import com.sigmael.bot.data.LocalServer
import android.content.ContentValues
import android.content.Context
import android.provider.MediaStore
import kotlin.concurrent.thread

/** The command centre, served by the engine on this phone: positions, orders, agents and PnL. */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun CommandCentre(
    modifier: Modifier = Modifier,
    path: String = "/terminal?view=command",
    tab: String? = null,
    onTab: (String) -> Unit = {},
    onSymbol: (String) -> Unit = {},
    onCounts: (mode: String, counts: List<Int>) -> Unit = { _, _ -> },
) {
    // With a tab, the app draws the tab bar and the page hides its own.
    val base = LocalServer.baseUrl
    val url = base + path + (tab?.let { "&app=1&tab=$it" } ?: "")
    val currentOnTab by rememberUpdatedState(onTab)
    val currentOnCounts by rememberUpdatedState(onCounts)
    val currentOnSymbol by rememberUpdatedState(onSymbol)
    AndroidView(
        modifier = modifier,
        factory = { context ->
            WebView(context).apply {
                layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
                settings.javaScriptEnabled = true
                settings.domStorageEnabled = true
                settings.userAgentString = settings.userAgentString + " " + APP_USER_AGENT
                // Without a chrome client, window.confirm() returns false and Close/Stop would do nothing.
                webChromeClient = WebChromeClient()
                webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                        request.url.toString().startsWith("$base/").not()

                    // A tap on a tab while the page was still loading is applied here.
                    override fun onPageFinished(view: WebView, url: String) = showTab(view)

                    // The page can switch tabs itself (for example to pending orders); keep the app's bar in step.
                    override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
                        val address = Uri.parse(url).takeIf { it.isHierarchical } ?: return
                        // The terminal keeps the market it is showing in its address.
                        address.getQueryParameter("symbol")?.let { currentOnSymbol(it) }
                        val counts = address.getQueryParameter("n")?.split(",")?.mapNotNull { it.toIntOrNull() }
                        if (counts?.size == 4) currentOnCounts(address.getQueryParameter("m") ?: "demo", counts)
                        val shown = address.getQueryParameter("tab") ?: return
                        if (view.tag != null && shown != view.tag) {
                            view.tag = shown
                            currentOnTab(shown)
                        }
                    }
                }
                // A WebView ignores downloads unless the app saves them itself.
                setDownloadListener { link, _, disposition, mime, _ ->
                    if (link.startsWith("$base/")) save(context, link.removePrefix(base), URLUtil.guessFileName(link, disposition, mime), mime)
                }
                tag = tab
                CookieManager.getInstance().setCookie(base, LocalServer.accessCookie)
                loadUrl(url)
            }
        },
        update = { view ->
            if (tab != null && view.tag != tab) {
                view.tag = tab
                showTab(view)
            }
        },
        onRelease = { it.destroy() },
    )
}

/** Writes one of the engine's files to the phone's Downloads. */
private fun save(context: Context, path: String, name: String, mime: String?) {
    val app = context.applicationContext
    thread {
        val saved = runCatching {
            val headers = mapOf("cookie" to LocalServer.sessionCookie, "user-agent" to APP_USER_AGENT, "origin" to LocalEngine.ORIGIN)
            val reply = LocalEngine.handle("GET", path, headers, null)
            check(reply.status in 200..299) { "HTTP ${reply.status}" }
            if (Build.VERSION.SDK_INT >= 29) {
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, name)
                    put(MediaStore.Downloads.MIME_TYPE, mime ?: "application/octet-stream")
                }
                val uri = checkNotNull(app.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values))
                checkNotNull(app.contentResolver.openOutputStream(uri)).use { it.write(reply.body) }
            } else {
                java.io.File(app.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), java.io.File(name).name).writeBytes(reply.body)
            }
        }
        android.os.Handler(android.os.Looper.getMainLooper()).post {
            Toast.makeText(app, if (saved.isSuccess) "Saved $name" else "Could not save $name", Toast.LENGTH_SHORT).show()
        }
    }
}

private fun showTab(view: WebView) {
    val tab = view.tag as? String ?: return
    if (tab.all { it.isLetter() }) view.evaluateJavascript("window.etiTradeTab&&window.etiTradeTab('$tab')", null)
}

/** The Trade tab counts (positions, pending orders, active agents, failures in 24 hours), read while no page is on screen. Null when unread. */
fun readTradeCounts(mode: String): List<Int>? = runCatching {
    val headers = mapOf("cookie" to LocalServer.sessionCookie, "user-agent" to APP_USER_AGENT, "origin" to LocalEngine.ORIGIN)
    val reply = LocalEngine.handle("GET", "/api/command?mode=$mode", headers, null)
    check(reply.status in 200..299)
    val root = org.json.JSONObject(String(reply.body, Charsets.UTF_8))
    val book = root.getJSONObject("book")
    check(!book.optBoolean("locked"))
    fun items(parent: org.json.JSONObject?, key: String): List<org.json.JSONObject> =
        parent?.optJSONArray(key)?.let { a -> (0 until a.length()).mapNotNull { a.optJSONObject(it) } }.orEmpty()
    val dayAgo = System.currentTimeMillis() - 86_400_000
    listOf(
        items(book, "positions").size,
        items(book.optJSONObject("pending"), "orders").size,
        items(root.optJSONObject("team"), "agents").count { it.optString("status") != "Idle" },
        items(root.optJSONObject("timeline"), "events").count { it.optString("kind") == "Execution failure" && it.optLong("at") > dayAgo },
    )
}.getOrNull()
