package com.scalper.bot.trading

import com.scalper.bot.strategy.Indicators
import com.scalper.bot.strategy.Series

/** How the closed M15 candles stand against an H4/H1 breakout. */
enum class M15State(val scoreDelta: Int) {
    ALIGNED(5),
    /** Momentum is fading: confidence is reduced, the setup is not rejected. */
    WEAKENING(-10),
    /** A temporary retracement: wait for it to resolve. Never a reason to reverse. */
    PULLBACK(0),
    /** Structure broke back through the H4 level: the setup has failed. */
    REVERSAL(0),
    INSUFFICIENT(0)
}

data class M15Assessment(val state: M15State, val scoreDelta: Int, val reasons: List<String>)

/**
 * M15 breakout quality: momentum, structure, liquidity and continuation. It has no order authority. The 15-minute
 * break-and-retest engine ([FxBreakoutRetest]) and the candle intelligence are read here as observations only.
 */
object M15BreakoutQuality {
    const val MIN_BARS = 30
    /** Both of the last two closes must be this many M15 ATRs back through the level to call it a reversal. */
    private const val REVERSAL_ATR = 0.25

    fun assess(m15: Series, h1: Series, zone: Double, dir: Int): M15Assessment {
        val n = m15.size
        if (n < MIN_BARS || dir == 0 || !zone.isFinite())
            return M15Assessment(M15State.INSUFFICIENT, 0, listOf("M15 needs $MIN_BARS closed candles; has $n"))
        val last = n - 1
        val atr = Indicators.atr(m15.h, m15.l, m15.c, 14)[last]
        if (!atr.isFinite() || atr <= 0.0) return M15Assessment(M15State.INSUFFICIENT, 0, listOf("M15 ATR unavailable"))
        val fast = Indicators.ema(m15.c, 9)
        val slow = Indicators.ema(m15.c, 21)
        fun beyond(i: Int) = (m15.c[i] - zone) * dir
        val trendAgainst = (fast[last] - slow[last]) * dir < 0.0 && (m15.c[last] - slow[last]) * dir < 0.0
        val spread = (fast[last] - slow[last]) * dir
        val fading = spread < (fast[last - 3] - slow[last - 3]) * dir && (m15.c[last] - m15.c[last - 4]) * dir <= 0.0
        val strongCounterBar = (m15.c[last] - m15.o[last]) * dir < -0.75 * atr

        val (state, why) = when {
            beyond(last) < -REVERSAL_ATR * atr && beyond(last - 1) < -REVERSAL_ATR * atr ->
                M15State.REVERSAL to "two M15 closes back through the H4 level: structural reversal"
            beyond(last) < 0.0 -> M15State.PULLBACK to "latest M15 close is back inside the H4 level: waiting for it to resolve"
            trendAgainst -> M15State.PULLBACK to "M15 EMA9/21 is temporarily against the breakout: waiting for it to resolve"
            fading || strongCounterBar -> M15State.WEAKENING to "M15 momentum is weakening: confidence reduced"
            else -> M15State.ALIGNED to "M15 structure holds beyond the level with momentum intact"
        }

        var delta = state.scoreDelta
        val reasons = mutableListOf("M15 $why")
        val candles = (0 until n).map { MarketCandle(m15.t[it], m15.o[it], m15.h[it], m15.l[it], m15.c[it], m15.v[it]) }
        val intel = InstitutionalCandleIntelligence.analyze(candles)
        reasons += "M15 liquidity/structure observation: ${intel.direction} ${intel.score}/100, " +
            "sweep=${if (dir > 0) intel.bullishSweep else intel.bearishSweep}, " +
            "break of structure=${if (dir > 0) intel.bullishBreakOfStructure else intel.bearishBreakOfStructure}"
        val observed = FxBreakoutRetest.evaluate(m15, h1)
        val signal = observed.signal
        reasons += "M15 break/retest engine (observation only): " +
            (signal?.let { "${it.side} confirmed" } ?: "${observed.phase.lowercase()} ${observed.note.replace('_', ' ')}")
        if (signal != null && state != M15State.REVERSAL) delta += if (signal.direction == dir) 5 else -10
        return M15Assessment(state, delta, reasons)
    }
}
