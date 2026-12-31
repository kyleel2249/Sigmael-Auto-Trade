package com.sigmael.bot.domain

import org.json.JSONArray

/** The arithmetic behind the user's trading wallet: what the agents already hold and what they size against. */
object TradingWallet {
    /** Margin in USDT held by open positions and resting orders. Orders that only close a position hold none. */
    fun usedMargin(positions: JSONArray, orders: JSONArray, leverage: Int): Double =
        margin(positions, "total", "openPriceAvg", leverage) + margin(orders, "size", "price", leverage)

    /**
     * The equity the agents size against: the user's own figure if set; otherwise the wallet, never more than
     * Bitget reports for the account; null means the whole account.
     */
    fun sizingEquity(equity: Double?, wallet: Double?, assets: JSONArray): Double? {
        if (equity != null) return equity
        if (wallet == null) return null
        val account = (0 until assets.length()).mapNotNull { assets.optJSONObject(it) }
            .firstOrNull { it.optString("marginCoin").equals("USDT", true) }
            ?.let { it.optString("accountEquity").toDoubleOrNull() ?: it.optString("usdtEquity").toDoubleOrNull() }
        return if (account != null && account > 0) minOf(wallet, account) else wallet
    }

    private fun margin(rows: JSONArray, sizeKey: String, priceKey: String, leverage: Int): Double =
        (0 until rows.length()).mapNotNull { rows.optJSONObject(it) }
            .filterNot { it.optString("reduceOnly").equals("yes", true) || it.optString("tradeSide").startsWith("close", true) }
            .sumOf { row ->
                val size = row.optString(sizeKey).toDoubleOrNull() ?: 0.0
                val price = row.optString(priceKey).toDoubleOrNull() ?: 0.0
                val lever = row.optString("leverage").toDoubleOrNull()?.takeIf { it > 0 } ?: leverage.toDouble()
                size * price / lever
            }
}
