package com.scalper.bot.trading

import com.scalper.bot.strategy.Series

/** Why a scan did or did not produce an entry. Missing evidence is kept apart from a genuine setup failure. */
enum class UnifiedOutcome { ENTER, WAIT, REJECTED, INSUFFICIENT_EVIDENCE, NO_SETUP }

data class UnifiedVerdict(val outcome: UnifiedOutcome, val reason: String, val decision: DeptDecision, val m15: M15Assessment? = null)

/**
 * The single entry decision for GBPUSDUSDT: H4 direction, H1 closed breakout, M15 quality, M5 retest and rejection.
 * [ForexMultiTimeframeBreakRetest] stays the only source of a signal; M15 and H1 can only defer, reject or re-score it.
 * Pure: it reads closed candles and never sends an order.
 */
object UnifiedBreakoutRetest {
    fun signalId(signal: DeptSignal, setup: MtfEvidence): String =
        "${TradingUniverse.ONLY_SYMBOL}:${signal.side}:${setup.breakoutOpenMs ?: 0L}:${signal.barT}"

    fun evaluate(symbol: String, h1: Series, m15: Series, m5: Series, paused: Set<String> = emptySet()): UnifiedVerdict {
        val base = ForexDayTradingCouncil.evaluate(symbol, h1, m5, paused)
        val setup = base.setup
        val signal = base.signal
        if (signal == null || setup == null) {
            val outcome = when (setup?.stage) {
                MtfStage.FAILED -> UnifiedOutcome.REJECTED
                null, MtfStage.DATA_UNAVAILABLE -> UnifiedOutcome.INSUFFICIENT_EVIDENCE
                MtfStage.CONFIRMATION_PENDING, MtfStage.ENTRY_READY -> UnifiedOutcome.WAIT
                else -> UnifiedOutcome.NO_SETUP
            }
            return UnifiedVerdict(outcome, base.note, base)
        }

        fun held(outcome: UnifiedOutcome, why: String, m15Result: M15Assessment? = null): UnifiedVerdict {
            val stage = if (m15Result?.state == M15State.REVERSAL) MtfStage.FAILED else MtfStage.CONFIRMATION_PENDING
            return UnifiedVerdict(outcome, why, base.copy(signal = null, note = why,
                setup = setup.copy(stage = stage, reason = why, m15 = m15Result?.state?.name)), m15Result)
        }

        val h1Trend = TrendAnalysisEngine.evaluate((0 until h1.size).map {
            MarketCandle(h1.t[it], h1.o[it], h1.h[it], h1.l[it], h1.c[it], h1.v[it])
        })
        if (!h1Trend.valid) return held(UnifiedOutcome.INSUFFICIENT_EVIDENCE, "H1 trend cannot be measured yet")
        val opposite = if (signal.direction > 0) SetupDirection.SHORT else SetupDirection.LONG
        if (h1Trend.direction == opposite)
            return held(UnifiedOutcome.REJECTED, "H1 structure (${h1Trend.direction}) contradicts the H4 ${signal.side} breakout")

        val zone = setup.zone ?: return held(UnifiedOutcome.INSUFFICIENT_EVIDENCE, "H4 level unavailable")
        val quality = M15BreakoutQuality.assess(m15, h1, zone, signal.direction)
        when (quality.state) {
            M15State.INSUFFICIENT -> return held(UnifiedOutcome.INSUFFICIENT_EVIDENCE, quality.reasons.first(), quality)
            M15State.REVERSAL -> return held(UnifiedOutcome.REJECTED, quality.reasons.first(), quality)
            M15State.PULLBACK -> return held(UnifiedOutcome.WAIT, quality.reasons.first(), quality)
            M15State.ALIGNED, M15State.WEAKENING -> Unit
        }

        val h1Delta = if (h1Trend.direction == SetupDirection.NEUTRAL) -5 else 0
        val scored = signal.copy(
            score = (signal.score + quality.scoreDelta + h1Delta).coerceIn(0, 100),
            tags = signal.tags + ("m15_" + quality.state.name.lowercase()),
            reasons = signal.reasons + quality.reasons + "H1 trend context: ${h1Trend.direction} ${h1Trend.strength}/100"
        )
        val ready = setup.copy(m15 = quality.state.name, signalId = signalId(signal, setup))
        return UnifiedVerdict(UnifiedOutcome.ENTER, base.note,
            base.copy(signal = scored, note = "unified breakout/retest qualified", setup = ready), quality)
    }
}
