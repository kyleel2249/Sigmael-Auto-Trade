package com.sigmael.bot.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.sigmael.bot.domain.AccountOverview
import com.sigmael.bot.domain.BitgetDirect
import com.sigmael.bot.domain.BitgetDirectException
import com.sigmael.bot.domain.BitgetKeys
import com.sigmael.bot.domain.DeskStyle
import com.sigmael.bot.domain.DirectOrder
import com.sigmael.bot.domain.DirectPendingOrder
import com.sigmael.bot.domain.DirectPosition
import com.sigmael.bot.domain.OrderTicket
import com.sigmael.bot.domain.ProfitGuard
import com.sigmael.bot.domain.TradeRules
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

private const val ALIAS = "sigmael_bitget_keys"
private const val MAX_AGENT_POSITIONS = 3
/** Same tolerance the Worker allows between a planned entry and the order-book mid. */
private const val MAX_ENTRY_DRIFT_PCT = 1.0

/** One cycle or order at a time across the screen and the foreground service. */
private val trading = Mutex()

/** Bitget keys and phone-direct settings. Keys are encrypted by a key that never leaves Android Keystore. */
class PhoneDirect(context: Context) {
    private val app = context.applicationContext
    private val prefs = app.getSharedPreferences("phone_direct", Context.MODE_PRIVATE)

    val hasKeys get() = prefs.contains("keys")
    var enabled: Boolean
        get() = prefs.getBoolean("enabled", false) && hasKeys
        set(value) = prefs.edit().putBoolean("enabled", value).apply()
    var agentsOn: Boolean
        get() = prefs.getBoolean("agentsOn", false)
        set(value) = prefs.edit().putBoolean("agentsOn", value).apply()
    /** True while a position or order may still need its trailing stop. */
    var watching: Boolean
        get() = prefs.getBoolean("watching", false)
        set(value) = prefs.edit().putBoolean("watching", value).apply()
    var maxDailyOrders: Int
        get() = prefs.getInt("maxAgentOrdersPerDay", 0) // 0 = no limit
        set(value) = prefs.edit().putInt("maxAgentOrdersPerDay", value).apply()
    /** Margin in USDT for each agent order; null means the engine sizes by risk. Any positive amount. */
    var tradeAmountUsd: Double?
        get() = prefs.getString("tradeAmountUsd", null)?.toDoubleOrNull()?.takeIf { it > 0 }
        set(value) = prefs.edit().putString("tradeAmountUsd", value?.toString()).apply()
    /** Capital in USDT the agents size against; null means the trading wallet, else the whole account. */
    var equityUsd: Double?
        get() = prefs.getString("equityUsd", null)?.toDoubleOrNull()?.takeIf { it > 0 }
        set(value) = prefs.edit().putString("equityUsd", value?.toString()).apply()
    /** Most margin in USDT that open and resting trades may hold before agents stop adding; null means no cap. */
    var walletUsd: Double?
        get() = prefs.getString("walletUsd", null)?.toDoubleOrNull()?.takeIf { it > 0 }
        set(value) = prefs.edit().putString("walletUsd", value?.toString()).apply()
    var maxPositions: Int
        get() = prefs.getInt("maxAgentPositions", MAX_AGENT_POSITIONS).coerceIn(1, MAX_AGENT_POSITIONS)
        set(value) = prefs.edit().putInt("maxAgentPositions", value.coerceIn(1, MAX_AGENT_POSITIONS)).apply()
    val needsService get() = enabled && (agentsOn || watching)

    private fun secretKey(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build()
        )
        return generator.generateKey()
    }

    fun saveKeys(keys: BitgetKeys) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, secretKey()) }
        val plain = JSONObject().put("k", keys.key).put("s", keys.secret).put("p", keys.passphrase).toString().toByteArray()
        prefs.edit().putString("keys", Base64.encodeToString(cipher.iv + cipher.doFinal(plain), Base64.NO_WRAP)).apply()
    }

    fun forgetKeys() {
        prefs.edit().remove("keys").putBoolean("enabled", false).putBoolean("agentsOn", false).putBoolean("watching", false).apply()
    }

    /** The saved keys, or null when there are none. Throws when they exist but cannot be read. */
    fun savedKeys(): BitgetKeys? = if (hasKeys) readKeys() else null

    /** Fingerprint of the keys last copied between this store and the API vault. */
    var mirrored: String?
        get() = prefs.getString("mirrored", null)
        set(value) = prefs.edit().putString("mirrored", value).apply()

    private fun client(): BitgetDirect = BitgetDirect(readKeys())

    private fun guardian(api: BitgetDirect) = ProfitGuard(readKeys(), api)

    private fun newId() = TradeRules.clientOrderId(ByteArray(12).also(SecureRandom()::nextBytes))

    private fun readKeys(): BitgetKeys {
        val stored = prefs.getString("keys", null) ?: throw TradeException("Add your Bitget API keys first.")
        val keys = runCatching {
            val bytes = Base64.decode(stored, Base64.NO_WRAP)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(128, bytes, 0, 12)) }
            val json = JSONObject(String(cipher.doFinal(bytes, 12, bytes.size - 12)))
            BitgetKeys(json.getString("k"), json.getString("s"), json.getString("p"))
        }.getOrElse { throw TradeException("Saved keys cannot be read. Enter them again.") }
        return keys
    }

    private suspend fun <T> io(block: (BitgetDirect) -> T): T = withContext(Dispatchers.IO) {
        try {
            block(client())
        } catch (e: BitgetDirectException) {
            throw TradeException(e.message ?: "Bitget refused the request.")
        } catch (e: java.io.IOException) {
            throw TradeException("Network unavailable.")
        }
    }

    suspend fun test(): String = io { api ->
        val usdt = api.assets().optJSONObject(0)?.optString("accountEquity").orEmpty()
        "Connected from this phone. USDT futures equity: ${usdt.ifBlank { "0" }}"
    }

    suspend fun positions(): List<DirectPosition> = io { it.positions() }

    /** Balances, holdings, open and closed positions for the Assets page. Read-only. */
    suspend fun overview(): AccountOverview = io { it.overview() }

    private fun protect(api: BitgetDirect): String {
        val removed = runCatching { guardian(api).removeStopLosses() }.getOrElse { listOf("Stop-loss check failed: ${it.message}") }
        val placed = runCatching { api.enforceTpsl() }.getOrElse { listOf("TPSL check failed: ${it.message}") }
        return (removed + placed).joinToString("\n")
    }

    suspend fun place(ticket: OrderTicket, leverage: Int, marginMode: String): String = trading.withLock {
        io { api ->
            val id = newId()
            val order = DirectOrder(
                ticket.symbol, ticket.buy, if (ticket.limit) ticket.limitPrice else null,
                ticket.quantity ?: throw TradeException("Enter a quantity."), ticket.takeProfit, leverage, marginMode, id
            )
            watching = true // set first: a lost reply may still have opened a position
            val orderId = api.place(order)
            ("Bitget accepted the order from this phone (ID $orderId).\n" + protect(api)).trim()
        }
    }

    suspend fun openOrders(): List<DirectPendingOrder> = io { it.openOrders() }

    /** Cancels one resting order. Not queued behind an agent cycle, so it acts at once. */
    suspend fun cancelOrder(order: DirectPendingOrder): String = io { api ->
        api.cancel(order.symbol, order.orderId)
        "Cancel accepted for ${order.symbol} order ${order.orderId}."
    }

    suspend fun close(position: DirectPosition): String = trading.withLock {
        io { api -> closeNote(position.symbol, guardian(api).close(position, 1.0, newId())) }
    }

    suspend fun closePart(position: DirectPosition, fraction: Double): String = trading.withLock {
        io { api ->
            closeNote("${(fraction * 100).toInt()}% of ${position.symbol}", guardian(api).close(position, fraction, newId()))
        }
    }

    private fun closeNote(what: String, limit: String) =
        "Close sent for $what at $limit or better. Anything that does not fill at that price stays open."

    /** Stops the phone agents, cancels pending orders and closes every Gold, GBP and EUR position that is in net profit. */
    suspend fun closeAll(): String = trading.withLock {
        agentsOn = false
        io { api ->
            val failures = mutableListOf<String>()
            val pending = api.pendingOrders()
            for (i in 0 until pending.length()) {
                val o = pending.getJSONObject(i)
                if (TradeRules.isAllowedPortfolioSymbol(o.optString("symbol"))) {
                    runCatching { api.cancel(o.getString("symbol"), o.getString("orderId")) }.onFailure { failures += "${o.optString("symbol")}: ${it.message}" }
                }
            }
            val guard = guardian(api)
            api.positions().filter { TradeRules.isAllowedPortfolioSymbol(it.symbol) }.forEach { p ->
                runCatching { guard.close(p, 1.0, newId()) }.onFailure { failures += "${p.symbol}: ${it.message}" }
            }
            if (failures.isEmpty()) "Agents stopped, orders cancelled and profit-only closes sent. A close that does not fill leaves the position open: check the list."
            else "Agents stopped. Still open or unconfirmed:\n" + failures.joinToString("\n")
        }
    }

    /** Keeps trailing stops in place and clears the watch flag once nothing is open. */
    suspend fun guard(): String = trading.withLock {
        io { api ->
            val note = protect(api)
            if (api.positions().isEmpty() && api.pendingOrders().length() == 0) watching = false
            note
        }
    }

    private fun today() = (System.currentTimeMillis() / 86_400_000L).toString()
    private fun ordersToday() = if (prefs.getString("day", "") == today()) prefs.getInt("dayCount", 0) else 0
    private fun countOrder() = prefs.edit().putString("day", today()).putInt("dayCount", ordersToday() + 1).commit()

    /** One agent cycle, decided, signed and sent on this phone. No server is contacted. */
    @Suppress("UNUSED_PARAMETER")
    suspend fun runCycle(server: TradeApiClient, style: DeskStyle, leverage: Int, marginMode: String, once: Boolean = false): String = trading.withLock {
        io { api ->
            val assets = api.assets()
            val positions = api.rawPositions()
            val orders = api.pendingOrders()
            val responses = JSONObject()
            var plan: JSONObject? = null
            val ledger = runCatching { JSONArray(prefs.getString("signals", "[]")) }.getOrDefault(JSONArray())
            val amount = tradeAmountUsd
            val wallet = walletUsd
            val equity = equityUsd ?: wallet
            for (round in 0 until 8) {
                val reply = LocalPlanner.plan(
                    app,
                    JSONObject().put("tradeAmountUsd", amount ?: 0.0).put("equityUsd", equity ?: 0.0).put("leverage", leverage).put("style", style.wire).put("assets", assets).put("positions", positions).put("orders", orders).put("responses", responses).put("ledger", ledger)
                )
                if (reply.optBoolean("complete")) { plan = reply; break }
                val needs = reply.optJSONArray("needs") ?: JSONArray()
                if (needs.length() == 0) break
                for (i in 0 until needs.length()) needs.getString(i).let { responses.put(it, api.publicRead(it)) }
            }
            val done = plan ?: throw TradeException("The agents did not finish their analysis.")
            if ((amount != null && done.optDouble("tradeAmountUsd", 0.0) != amount) || (equity != null && done.optDouble("equityUsd", 0.0) != equity))
                throw TradeException("The engine did not apply your trade amount or equity, so no agent order was sent.")
            done.optJSONArray("ledger")?.let { prefs.edit().putString("signals", it.toString()).apply() }
            val open = openSymbols(positions, orders)
            var used = margin(positions, "total", "openPriceAvg", leverage) + margin(orders, "size", "price", leverage)
            val lines = mutableListOf<String>()
            val intents = done.optJSONArray("intents") ?: JSONArray()
            for (i in 0 until intents.length()) {
                val intent = intents.getJSONObject(i)
                val symbol = intent.getString("symbol")
                val price = intent.getDouble("price")
                val quantity = intent.getDouble("quantity") // your trade amount, or risk-based
                val needed = price * quantity / leverage
                val refusal = when {
                    !once && !agentsOn -> "agents were stopped"
                    symbol in open -> "already has a position or order"
                    open.size >= maxPositions -> "position limit reached"
                    maxDailyOrders > 0 && ordersToday() >= maxDailyOrders -> "daily order limit reached"
                    wallet != null && used + needed > wallet * 1.001 -> "trading wallet limit reached"
                    else -> null
                }
                if (refusal != null) { lines += "$symbol skipped: $refusal"; continue }
                val order = DirectOrder(
                    symbol, intent.getString("side") == "buy", price, quantity,
                    intent.optDouble("takeProfit").takeIf { it.isFinite() && it > 0 }, leverage, marginMode, intent.getString("clientOrderId")
                )
                try {
                    watching = true
                    countOrder()
                    used += needed // counted first: a lost reply may still have opened the trade
                    api.place(order, MAX_ENTRY_DRIFT_PCT)
                    open += symbol
                    lines += "$symbol ${intent.getString("side")} order sent"
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    lines += "$symbol not placed: ${e.message}"
                }
            }
            if (lines.isEmpty()) {
                val outcomes = done.optJSONArray("outcomes") ?: JSONArray()
                lines += done.optString("skipped").takeIf { it.isNotBlank() && it != "null" }?.let { listOf(it) }
                    ?: (0 until outcomes.length()).map { outcomes.getJSONObject(it) }.map { "${it.optString("symbol")}: ${it.optString("reason").ifBlank { it.optString("status") }}" }
            }
            done.optJSONObject("measured")?.let {
                lines += "Score threshold %.1f (%d of %d outcomes measured)".format(it.optDouble("threshold"), it.optInt("resolved"), it.optInt("minResolved"))
            }
            style.label + "\n" + lines.joinToString("\n")
        }
    }

    /** Margin held by the rows, at each row's own leverage when Bitget reports it. */
    private fun margin(rows: JSONArray, sizeKey: String, priceKey: String, leverage: Int): Double =
        (0 until rows.length()).mapNotNull { rows.optJSONObject(it) }.sumOf { row ->
            val size = row.optString(sizeKey).toDoubleOrNull() ?: 0.0
            val price = row.optString(priceKey).toDoubleOrNull() ?: 0.0
            val lever = row.optString("leverage").toDoubleOrNull()?.takeIf { it > 0 } ?: leverage.toDouble()
            size * price / lever
        }

    private fun openSymbols(positions: JSONArray, orders: JSONArray): MutableSet<String> {
        val open = mutableSetOf<String>()
        for (i in 0 until positions.length()) positions.optJSONObject(i)?.let { if ((it.optString("total").toDoubleOrNull() ?: 0.0) > 0) open += it.optString("symbol") }
        for (i in 0 until orders.length()) orders.optJSONObject(i)?.let { open += it.optString("symbol") }
        return open
    }
}
