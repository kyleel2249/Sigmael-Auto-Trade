package com.scalper.bot.trading

import com.scalper.bot.data.OrderBook
import kotlin.math.abs
import kotlin.math.min

/** Spread, size-aware slippage and imbalance from the top ten valid levels. Null means it could not be measured. */
data class ForexExecutionMeasure(val spreadBps: Double?, val slippageBps: Double?, val imbalancePct: Double?) {
    val complete: Boolean get() = spreadBps != null && slippageBps != null && imbalancePct != null
}

object ForexExecutionQuality {
    private const val LEVELS = 10

    fun measure(book: OrderBook?, side: String, notionalUsd: Double): ForexExecutionMeasure {
        val none = ForexExecutionMeasure(null, null, null)
        if (book == null) return none
        val bids = book.bids.filter { it.price > 0.0 && it.qty > 0.0 }.sortedByDescending { it.price }.take(LEVELS)
        val asks = book.asks.filter { it.price > 0.0 && it.qty > 0.0 }.sortedBy { it.price }.take(LEVELS)
        val bid = bids.firstOrNull()?.price ?: return none
        val ask = asks.firstOrNull()?.price ?: return none
        if (ask <= bid) return none
        val mid = (bid + ask) / 2.0
        val bidUsd = bids.sumOf { it.price * it.qty }
        val askUsd = asks.sumOf { it.price * it.qty }
        var remaining = notionalUsd.coerceAtLeast(0.0)
        var qty = 0.0
        var quote = 0.0
        for (level in if (side.equals("LONG", true)) asks else bids) {
            val used = min(remaining, level.price * level.qty)
            quote += used
            qty += used / level.price
            remaining -= used
            if (remaining <= 1e-8) break
        }
        val slippage = if (remaining <= 1e-8 && qty > 0.0) abs(quote / qty - mid) / mid * 10_000.0 else null
        return ForexExecutionMeasure((ask - bid) / mid * 10_000.0, slippage, (bidUsd - askUsd) / (bidUsd + askUsd) * 100.0)
    }

    /** Why the order must not be sent now, or null. The limits are the session limits the app already applies. */
    fun refusal(m: ForexExecutionMeasure, session: String): String? {
        val spread = m.spreadBps ?: return "no usable two-sided Bitget order book"
        val slippage = m.slippageBps ?: return "order-book depth cannot fill the order size"
        val asia = session.equals("ASIA", true)
        val maxSpread = if (asia) 10.0 else 12.0
        val maxSlippage = if (asia) 6.0 else 8.0
        if (spread > maxSpread) return "spread ${"%.1f".format(spread)} bps is above ${"%.0f".format(maxSpread)} bps"
        if (slippage > maxSlippage) return "expected slippage ${"%.1f".format(slippage)} bps is above ${"%.0f".format(maxSlippage)} bps"
        return null
    }
}
