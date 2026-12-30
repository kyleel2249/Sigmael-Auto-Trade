package com.sigmael.bot.domain

/** Open, size-change and close alerts worked out on the phone from two Bitget position reads. */
object PositionAlerts {
    data class Alert(val id: String, val title: String, val body: String)

    fun key(p: DirectPosition): String = "${p.marginCoin}:${p.symbol}:${if (p.long) "long" else "short"}"

    /** [previous] maps key to size; null is the first read, which is only a baseline. */
    fun diff(previous: Map<String, Double>?, current: List<DirectPosition>): List<Alert> {
        if (previous == null) return emptyList()
        val alerts = mutableListOf<Alert>()
        for (p in current) {
            val was = previous[key(p)]
            val text = "${p.symbol} ${if (p.long) "BUY (long)" else "SELL (short)"}, size ${p.size} at ${p.entry}. P&L ${"%.2f".format(java.util.Locale.US, p.pnl)}."
            if (was == null) alerts += Alert("open:${key(p)}", "Trade opened · ${p.symbol}", text)
            else if (was != p.size) alerts += Alert("size:${key(p)}", "Position size changed · ${p.symbol}", "$text Was $was.")
        }
        val open = current.map(::key).toSet()
        for (gone in previous.keys - open) {
            val symbol = gone.split(":").getOrElse(1) { gone }
            alerts += Alert("close:$gone", "Trade closed · $symbol", "The $symbol position is no longer open on Bitget.")
        }
        return alerts
    }
}
