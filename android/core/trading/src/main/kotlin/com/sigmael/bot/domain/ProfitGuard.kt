package com.sigmael.bot.domain

import java.io.IOException
import java.math.BigDecimal
import org.json.JSONArray
import org.json.JSONObject

/**
 * Closes are limit immediate-or-cancel orders at breakeven plus charges, funding and minimum profit, or better,
 * so a close cannot fill at a price that loses money. Also removes any stop loss found on an open position.
 */
class ProfitGuard(
    private val keys: BitgetKeys,
    private val api: BitgetDirect,
    private val transport: BitgetTransport = HttpsTransport,
    private val uta: Boolean = true
) {
    private val product = "USDT-FUTURES"
    private val base = "https://api.bitget.com"

    private fun parse(reply: HttpReply, write: Boolean): Any? {
        val json = runCatching { JSONObject(reply.body) }.getOrNull()
            ?: throw BitgetDirectException("Bitget sent an unreadable reply (HTTP ${reply.code}).", definite = !write)
        val code = json.optString("code")
        if (code != "00000") throw BitgetDirectException("Bitget $code: " + json.optString("msg").take(200), definite = !write || code != "40010", code = code)
        return json.opt("data")
    }

    private fun signed(method: String, path: String, query: String = "", body: JSONObject? = null): Any? {
        val write = method == "POST"
        val full = if (query.isEmpty()) path else "$path?$query"
        val text = body?.toString()
        return try {
            val time = parse(transport.send("GET", "$base/api/v2/public/time", emptyMap(), null), false) as? JSONObject
            val stamp = time?.optString("serverTime")?.takeIf { it.isNotBlank() } ?: throw BitgetDirectException("Bitget time unavailable.")
            val headers = mapOf(
                "ACCESS-KEY" to keys.key, "ACCESS-SIGN" to BitgetDirect.sign(keys.secret, stamp, method, full, text.orEmpty()),
                "ACCESS-TIMESTAMP" to stamp, "ACCESS-PASSPHRASE" to keys.passphrase,
                "Content-Type" to "application/json", "locale" to "en-US"
            )
            parse(transport.send(method, base + full, headers, text), write)
        } catch (e: IOException) {
            throw BitgetDirectException(if (write) "No reply from Bitget. Check Bitget before retrying." else "Network unavailable.", definite = !write)
        }
    }

    private fun objects(array: JSONArray) = (0 until array.length()).mapNotNull { array.optJSONObject(it) }

    private fun rows(data: Any?): JSONArray = when (data) {
        is JSONArray -> data
        is JSONObject -> data.optJSONArray("entrustedList") ?: data.optJSONArray("list") ?: JSONArray()
        else -> JSONArray()
    }

    /** Closes [fraction] of a position (1.0 = all), only at a net-profit price. Returns the order's limit price. */
    fun close(position: DirectPosition, fraction: Double, clientOid: String): String {
        if (!(fraction > 0.0 && fraction <= 1.0)) throw BitgetDirectException("Choose a part between 0 and 100%.")
        val side = if (position.long) "long" else "short"
        val row = objects(api.rawPositions()).firstOrNull {
            it.optString("symbol") == position.symbol && it.optString("holdSide").equals(side, true)
        } ?: throw BitgetDirectException("${position.symbol} is no longer open.")
        val entry = row.optString("openPriceAvg").toDoubleOrNull()?.takeIf { it > 0 }
        val total = row.optString("total").toDoubleOrNull()?.takeIf { it > 0 }
        if (entry == null || total == null) throw BitgetDirectException("Position data incomplete; not closed.")
        // Funding is added whatever its sign, so the floor is never understated.
        val funding = row.optString("totalFundingFee", row.optString("totalFee")).toDoubleOrNull()?.let { kotlin.math.abs(it) } ?: 0.0
        val direction = if (position.long) 1 else -1
        val rules = api.rules(position.symbol)
        val limit = rules.price(Tpsl.floor(entry, position.long) + direction * funding / total, up = position.long)
        if ((api.lastPrice(position.symbol) - limit.toDouble()) * direction < 0) {
            throw BitgetDirectException("${position.symbol} held: not yet in net profit. Closes at ${limit.toPlainString()} or better.")
        }
        val size = if (fraction >= 1.0) BigDecimal.valueOf(total).stripTrailingZeros() else rules.size(total * fraction)
        if (size.signum() <= 0 || (fraction < 1.0 && size < rules.minSize)) {
            throw BitgetDirectException("That part is below Bitget's minimum. Choose a larger part or close all.")
        }
        val closeSide = if (position.long) "sell" else "buy"
        val body = JSONObject().put("symbol", position.symbol).put("orderType", "limit").put("price", limit.toPlainString())
            .put("marginMode", position.marginMode).put("clientOid", clientOid)
        if (uta) {
            body.put("category", product).put("qty", size.toPlainString()).put("side", closeSide).put("timeInForce", "ioc")
            if (position.hedge) body.put("posSide", side) else body.put("reduceOnly", "yes")
            signed("POST", "/api/v3/trade/place-order", body = body)
        } else {
            body.put("productType", product).put("marginCoin", position.marginCoin).put("size", size.toPlainString()).put("force", "ioc")
            if (position.hedge) body.put("side", if (position.long) "buy" else "sell").put("tradeSide", "close")
            else body.put("side", closeSide).put("reduceOnly", "YES")
            signed("POST", "/api/v2/mix/order/place-order", body = body)
        }
        return limit.toPlainString()
    }

    private fun restoreTakeProfit(order: JSONObject, position: DirectPosition): String {
        val target = order.optString("takeProfit").takeIf { (it.toDoubleOrNull() ?: 0.0) > 0 } ?: return ""
        val side = if (position.long) "long" else "short"
        val body = JSONObject().put("category", product).put("symbol", position.symbol).put("type", "tpsl")
            .put("tpslMode", order.optString("tpslMode").ifBlank { "full" }).put("posSide", side)
            .put("marginMode", position.marginMode).put("takeProfit", target)
            .put("clientOid", "etitp" + java.util.UUID.randomUUID().toString().replace("-", "").take(20))
        order.optString("qty").takeIf { body.getString("tpslMode") == "partial" && it.isNotBlank() }?.let { body.put("qty", it) }
        order.optString("tpTriggerBy").takeIf { it.isNotBlank() }?.let { body.put("tpTriggerBy", it) }
        order.optString("tpOrderType").takeIf { it == "market" }?.let { body.put("tpOrderType", it) }
        return try {
            signed("POST", "/api/v3/trade/place-strategy-order", body = body)
            "; take profit at $target kept"
        } catch (e: BitgetDirectException) {
            "; take profit at $target NOT restored: ${e.message}"
        }
    }

    /** Cancels every stop that sits on the losing side of the profit floor. Profit stops and take profits stay. */
    fun removeStopLosses(): List<String> {
        val held = api.positions().filter { it.entry > 0 }
        if (held.isEmpty()) return emptyList()
        val orders = objects(rows(
            if (uta) signed("GET", "/api/v3/trade/unfilled-strategy-orders", "category=$product&type=tpsl")
            else signed("GET", "/api/v2/mix/order/orders-plan-pending", "planType=profit_loss&productType=$product")
        ))
        return orders.mapNotNull { o ->
            val symbol = o.optString("symbol")
            val posSide = o.optString("posSide")
            val p = held.firstOrNull { it.symbol == symbol && (posSide in setOf("", "net") || posSide == if (it.long) "long" else "short") }
                ?: return@mapNotNull null
            val losing = if (uta) {
                val stop = o.optString("stopLoss").toDoubleOrNull()
                stop != null && stop > 0 && !Tpsl.beyondFloor(stop, p.entry, p.long)
            } else o.optString("planType") in setOf("loss_plan", "pos_loss")
            if (!losing) return@mapNotNull null
            try {
                if (uta) {
                    signed("POST", "/api/v3/trade/cancel-strategy-order", body = JSONObject().put("orderId", o.getString("orderId")))
                } else {
                    signed(
                        "POST", "/api/v2/mix/order/cancel-plan-order",
                        body = JSONObject().put("symbol", symbol).put("productType", "usdt-futures").put("marginCoin", p.marginCoin)
                            .put("planType", o.getString("planType"))
                            .put("orderIdList", JSONArray().put(JSONObject().put("orderId", o.getString("orderId"))))
                    )
                }
                // A combined order carries the take profit too: put that part back.
                "Stop loss removed on $symbol" + if (uta) restoreTakeProfit(o, p) else ""
            } catch (e: BitgetDirectException) {
                "Stop loss NOT removed on $symbol: ${e.message}"
            }
        }
    }
}
