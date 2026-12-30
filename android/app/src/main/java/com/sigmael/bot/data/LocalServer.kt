package com.sigmael.bot.data

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import kotlin.concurrent.thread

private const val PORT = 38517
private const val MAX_HEAD = 32_768
private const val MAX_BODY = 4_000_000

/**
 * Serves the app's screens to its own WebViews over the phone's loopback interface. Other apps can reach loopback,
 * so every request must carry a random token that only this app's WebViews are given.
 */
object LocalServer {
    private val token = ByteArray(32).also(SecureRandom()::nextBytes).joinToString("") { "%02x".format(it) }
    private val workers = Executors.newFixedThreadPool(12)
    private val jar = ConcurrentHashMap<String, String>()
    private val socket: ServerSocket by lazy { listen().also(::accept) }

    val baseUrl: String get() = "http://127.0.0.1:${socket.localPort}"
    val accessCookie: String get() = "sgm=$token; Path=/; HttpOnly; SameSite=Strict"
    val sessionCookie: String get() = jar.entries.joinToString("; ") { it.key + "=" + it.value }

    private fun listen(): ServerSocket {
        val loopback = InetAddress.getByName("127.0.0.1")
        // The same port keeps page storage between launches; any free one will do if it is taken.
        return runCatching { ServerSocket(PORT, 50, loopback) }.getOrElse { ServerSocket(0, 50, loopback) }
    }

    private fun accept(server: ServerSocket) {
        thread(isDaemon = true, name = "sigmael-local") {
            while (!server.isClosed) {
                val client = runCatching { server.accept() }.getOrNull() ?: continue
                workers.execute { runCatching { client.use(::serve) } }
            }
        }
    }

    private fun line(input: InputStream, budget: IntArray): String {
        val out = ByteArrayOutputStream()
        while (true) {
            val b = input.read()
            require(b >= 0 && --budget[0] >= 0) { "Bad request" }
            if (b == '\n'.code) break
            if (b != '\r'.code) out.write(b)
        }
        return out.toString("UTF-8")
    }

    private fun serve(client: Socket) {
        client.soTimeout = 30_000
        val input = BufferedInputStream(client.getInputStream())
        val budget = intArrayOf(MAX_HEAD)
        val start = line(input, budget).split(' ')
        if (start.size < 3) return
        val method = start[0]
        val path = start[1]
        val headers = LinkedHashMap<String, String>()
        while (true) {
            val text = line(input, budget)
            if (text.isEmpty()) break
            val colon = text.indexOf(':')
            if (colon > 0) headers[text.substring(0, colon).trim().lowercase()] = text.substring(colon + 1).trim()
        }
        val host = "127.0.0.1:${socket.localPort}"
        val allowed = headers["host"] == host && headers["cookie"].orEmpty().split(';').any { it.trim() == "sgm=$token" }
        if (!allowed || !path.startsWith("/")) return send(client, 403, listOf("content-type" to "text/plain"), "Forbidden".toByteArray())
        if (path.substringBefore('?') == "/vendor/lightweight-charts.js") {
            val bytes = LocalEngine.context.assets.open("lightweight-charts.js").use { it.readBytes() }
            return send(client, 200, listOf("content-type" to "application/javascript; charset=utf-8"), bytes)
        }
        // No service worker: the screens are already on the phone and must not be cached across app updates.
        if (path.substringBefore('?') == "/sw.js") return send(client, 404, listOf("content-type" to "text/plain"), ByteArray(0))

        val length = headers["content-length"]?.toIntOrNull() ?: 0
        if (length !in 0..MAX_BODY) return send(client, 413, listOf("content-type" to "text/plain"), "Too large".toByteArray())
        val body = ByteArray(length)
        var read = 0
        while (read < length) {
            val n = input.read(body, read, length - read)
            require(n > 0) { "Short body" }
            read += n
        }

        val forwarded = LinkedHashMap(headers)
        listOf("host", "cookie", "content-length", "connection", "accept-encoding").forEach(forwarded::remove)
        // Pages from this server are the application's own origin.
        forwarded["origin"]?.let { if (it == "http://$host") forwarded["origin"] = LocalEngine.ORIGIN }
        forwarded["referer"]?.let { forwarded["referer"] = it.replace("http://$host", LocalEngine.ORIGIN) }
        if (sessionCookie.isNotEmpty()) forwarded["cookie"] = sessionCookie

        val reply = runCatching { LocalEngine.handle(method, path, forwarded, if (length > 0) body.toString(Charsets.UTF_8) else null) }
            .getOrElse { return send(client, 503, listOf("content-type" to "text/plain"), (it.message ?: "Unavailable").toByteArray()) }
        reply.headers("set-cookie").forEach(::remember)
        send(client, reply.status, reply.headers.filterNot { it.first.equals("set-cookie", true) }, reply.body)
    }

    private fun remember(cookie: String) {
        val pair = cookie.substringBefore(';')
        val name = pair.substringBefore('=').trim()
        val value = pair.substringAfter('=', "")
        if (value.isEmpty() || cookie.contains("Max-Age=0", true)) jar.remove(name) else jar[name] = value
    }

    private fun send(client: Socket, status: Int, headers: List<Pair<String, String>>, body: ByteArray) {
        val head = StringBuilder("HTTP/1.1 $status OK\r\n")
        headers.forEach { (name, value) ->
            if (!name.equals("content-length", true) && !name.equals("connection", true)) {
                head.append(name).append(": ").append(value.replace('\r', ' ').replace('\n', ' ')).append("\r\n")
            }
        }
        head.append("Content-Length: ").append(body.size).append("\r\nConnection: close\r\n\r\n")
        client.getOutputStream().apply {
            write(head.toString().toByteArray(Charsets.ISO_8859_1))
            write(body)
            flush()
        }
    }
}
