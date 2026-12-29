package com.sigmael.bot.domain

/** Pure rules for phone order entry. The Worker independently enforces the same portfolio allowlist. */
enum class DeskMode(val wire: String) { DEMO("demo"), LIVE("live") }

enum class DeskStyle(val wire: String, val interval: String, val label: String) {
    SCALPING("scalping", "1m", "Scalping 1m"),
    DAY_TRADING("day_trading", "15m", "Day trading 15m")
}

data class OrderTicket(
    val symbol: String,
    val mode: DeskMode,
    val buy: Boolean,
    val limit: Boolean,
    val quantity: Double?,
    val limitPrice: Double?,
    val takeProfit: Double?,
    /** Which of the portfolio's two agents the order belongs to. Either one may buy or sell. */
    val style: DeskStyle = DeskStyle.DAY_TRADING
) {
    val side: String get() = if (buy) "buy" else "sell"
    val type: String get() = if (limit) "limit" else "market"

    fun summary(): String = buildString {
        append(if (mode == DeskMode.DEMO) "PAPER" else "LIVE").append(' ').append(side.uppercase()).append(' ').append(quantity).append(' ').append(symbol).append(' ').append(type).append(" · ").append(style.label)
        if (limit) append(" @ ").append(limitPrice)
        if (mode == DeskMode.LIVE || buy) {
            append(" · TPSL automatic")
            takeProfit?.let { append(" · TP ").append(it) }
        }
    }
}

data class TradingPortfolioAssignment(
    val symbol: String,
    val label: String,
    val strategy: String,
    val dayTraderAgentId: String,
    val scalperAgentId: String
)

object TradeRules {
    /** Single native source of truth for the three portfolio/strategy/agent assignments. */
    val PORTFOLIOS = listOf(
        TradingPortfolioAssignment("XAUUSDT", "Gold", "intraday", "gold_day_long", "gold_scalper_short"),
        TradingPortfolioAssignment("GBPUSDUSDT", "GBP", "swing", "gbp_day_long", "gbp_scalper_short"),
        TradingPortfolioAssignment("EURUSDUSDT", "EUR", "position", "eur_day_long", "eur_scalper_short")
    )
    val PORTFOLIO_SYMBOLS = PORTFOLIOS.map { it.symbol }
    val FOREX_PERPETUALS = listOf("EURUSDUSDT", "GBPUSDUSDT")
    val COMMODITY_PERPETUALS = listOf("XAUUSDT" to "Gold")

    fun portfolioFor(symbol: String): TradingPortfolioAssignment? =
        PORTFOLIOS.firstOrNull { it.symbol == symbol.trim().uppercase() }

    fun strategyFor(symbol: String): String? = portfolioFor(symbol)?.strategy

    /** The style picks the agent; direction never does. Agent ids keep their historical suffixes. */
    fun agentFor(symbol: String, style: DeskStyle): String? = portfolioFor(symbol)?.let {
        if (style == DeskStyle.SCALPING) it.scalperAgentId else it.dayTraderAgentId
    }

    private val aliases = mapOf(
        "XAU" to "XAUUSDT", "XAUUSD" to "XAUUSDT", "GOLD" to "XAUUSDT",
        "GBPUSD" to "GBPUSDUSDT", "EURUSD" to "EURUSDUSDT"
    )

    fun isAllowedPortfolioSymbol(symbol: String): Boolean = symbol.trim().uppercase() in PORTFOLIO_SYMBOLS
    fun isForex(symbol: String): Boolean = symbol in FOREX_PERPETUALS

    /** Normalizes only the three enabled portfolios; all other instruments are refused. */
    fun normalizePair(input: String): String? {
        val cleaned = input.uppercase().filterNot { it == '/' || it == '-' || it == '_' || it.isWhitespace() }
        val symbol = aliases[cleaned] ?: cleaned
        return symbol.takeIf(::isAllowedPortfolioSymbol)
    }

    fun positive(text: String): Double? = text.trim().toDoubleOrNull()?.takeIf { it.isFinite() && it > 0.0 }

    /**
     * Base-asset quantity bought with [amountUsdt] of margin at [leverage], rounded down to 6 decimals so it never
     * costs more than asked. Null when any input is not positive or the result rounds to nothing.
     */
    fun quantityForAmount(amountUsdt: Double?, leverage: Int, price: Double?): Double? {
        if (amountUsdt == null || price == null || leverage < 1) return null
        if (!(amountUsdt > 0.0 && amountUsdt.isFinite() && price > 0.0 && price.isFinite())) return null
        val quantity = kotlin.math.floor(amountUsdt * leverage / price * 1_000_000.0) / 1_000_000.0
        return quantity.takeIf { it > 0.0 && it.isFinite() }
    }

    /** First reason the ticket must not be sent, or null. */
    fun problem(ticket: OrderTicket, marketPrice: Double? = null): String? {
        if (!isAllowedPortfolioSymbol(ticket.symbol)) return "Only Gold, GBP and EUR portfolios are enabled."
        if (ticket.quantity == null) return "Enter a quantity."
        if (ticket.limit && ticket.limitPrice == null) return "Enter a limit price."
        // TPSL (trailing profit stop) is applied by the server. No stop loss is sent; a take profit is optional.
        val target = ticket.takeProfit
        if (ticket.mode == DeskMode.LIVE && target != null && marketPrice != null) {
            if (ticket.buy && target <= marketPrice) return "Take profit must be above the market price."
            if (!ticket.buy && target >= marketPrice) return "Take profit must be below the market price."
        }
        return null
    }

    /** "eti" + hex, the format the Worker accepts for both paper and live order IDs. */
    fun clientOrderId(random: ByteArray): String {
        require(random.size in 4..16) { "need 4 to 16 random bytes" }
        return "eti" + random.joinToString("") { "%02x".format(it.toInt() and 0xff) }
    }
}
