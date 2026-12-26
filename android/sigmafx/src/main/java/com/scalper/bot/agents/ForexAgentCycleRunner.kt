package com.scalper.bot.agents

import com.scalper.bot.data.ForexMarketUniverse
import com.scalper.bot.data.MarketRepository
import com.scalper.bot.data.TradingModeStore
import com.scalper.bot.strategy.Series
import com.scalper.bot.trading.DeptDecision
import com.scalper.bot.trading.ForexExecutionController
import com.scalper.bot.trading.IctFibonacciConfluence
import com.scalper.bot.trading.SubmissionStatus
import com.scalper.bot.trading.TradingUniverse
import com.scalper.bot.trading.UnifiedBreakoutRetest
import com.scalper.bot.trading.UnifiedOutcome

data class ForexCycleReport(
    val symbol: String,
    val decision: DeptDecision,
    val session: String?,
    val executionStatus: String,
    val executionMessage: String,
    val h1Bars: Int,
    val m5Bars: Int,
    val skillAssignments: Map<String, List<String>> = SkillRegistry.forCycle("day_vector", com.scalper.bot.trading.ForexStrategyAssignments.assignedBotIds()),
    val skillDocuments: Map<String, String> = SkillRegistry.loadDocuments(skillAssignments.values.flatten())
)

/**
 * Dedicated GBPUSDUSDT Day squad runner. Runs the existing MTF council on validated closed candles and submits
 * entries only through the Bitget USDT-perpetual order route. No spot or CFD execution is supported.
 */
object ForexAgentCycleRunner {
    private const val H1_MS = 60L * 60L * 1000L
    private const val M15_MS = 15L * 60L * 1000L
    private const val M5_MS = 5L * 60L * 1000L

    /** Provider timestamps are candle-open times. Only candles whose close time has passed may form a signal. */
    internal fun closedKlines(bars: List<com.scalper.bot.data.Kline>, intervalMs: Long, nowMs: Long) =
        bars.filter { it.t + intervalMs <= nowMs }

    /** True when the newest closed candle of any timeframe is too old to act on. */
    internal fun stale(h1Open: Long, m15Open: Long, m5Open: Long, nowMs: Long): Boolean =
        nowMs - (h1Open + H1_MS) > 2 * H1_MS || nowMs - (m15Open + M15_MS) > 16 * 60_000L || nowMs - (m5Open + M5_MS) > 6 * 60_000L

    suspend fun run(symbol: String, capitalUsd: Double, leverage: Int): ForexCycleReport? {
        // "GBPUSDT" is the legacy name of the GBPUSDUSDT perpetual: the exchange has no GBPUSDT contract, so name it correctly.
        val pair = com.scalper.bot.trading.GbpUsdStrategyLock.canonicalSymbol(ForexMarketUniverse.normaliseBitgetForexCfdSymbol(symbol))
        if (pair != TradingUniverse.ONLY_SYMBOL) return null
        // Selected pairs only: nothing is downloaded or analysed for a pair the user has not selected.
        if (!com.scalper.bot.trading.SelectedPairs.allowsPair(symbol) && !com.scalper.bot.trading.SelectedPairs.allowsPair(pair)) {
            return ForexCycleReport(pair, DeptDecision(null, "$pair is not a selected pair"), null, "PAIR_NOT_SELECTED",
                "$pair is not selected, so it was not analysed.", 0, 0)
        }
        val session = SessionRuntime.current()?.name
            ?: return ForexCycleReport(pair, DeptDecision(null, "The FX market is closed"), null, "WAITING", "FX market closed", 0, 0)
        val h1Raw = MarketRepository.forexKlines(pair, "1h", 420)
        val m15Raw = MarketRepository.forexKlines(pair, "15m", 300)
        val m5Raw = MarketRepository.forexKlines(pair, "5m", 300)
        val readAt = System.currentTimeMillis()
        val h1 = closedKlines(h1Raw, H1_MS, readAt)
        val m15 = closedKlines(m15Raw, M15_MS, readAt)
        val m5 = closedKlines(m5Raw, M5_MS, readAt)
        if (h1.isEmpty() || m15.isEmpty() || m5.isEmpty()) {
            return ForexCycleReport(pair, DeptDecision(null, "FX market data unavailable; no simulated candles are permitted"),
                session, "DATA_UNAVAILABLE", "Validated closed H1/M15/M5 candles unavailable", h1.size, m5.size)
        }
        if (stale(h1.last().t, m15.last().t, m5.last().t, readAt)) {
            return ForexCycleReport(pair, DeptDecision(null, "One or more FX H1/M15/M5 feeds are stale"),
                session, "DATA_UNAVAILABLE", "Stale multi-timeframe candles; no order was submitted.", h1.size, m5.size)
        }
        val verdict = UnifiedBreakoutRetest.evaluate(pair, Series.from(h1), Series.from(m15), Series.from(m5))
        val decision = verdict.decision
        val signal = decision.signal
        val setup = decision.setup
        if (signal == null || setup == null) {
            val status = when (verdict.outcome) {
                UnifiedOutcome.INSUFFICIENT_EVIDENCE -> "DATA_UNAVAILABLE"
                UnifiedOutcome.REJECTED -> "NO_TRADE"
                UnifiedOutcome.WAIT -> "WAITING"
                else -> "NO_SIGNAL"
            }
            return ForexCycleReport(pair, decision, session, status, verdict.reason, h1.size, m5.size)
        }
        val sent = ForexExecutionController.submit(
            pair, signal, setup, TradingModeStore.current(), capitalUsd, leverage, session,
            IctFibonacciConfluence.evaluate(Series.from(m5), signal.direction)
        )
        val status = when (sent.status) {
            SubmissionStatus.ACCEPTED -> "LIVE_ACCEPTED"
            SubmissionStatus.DUPLICATE -> "ALREADY_HANDLED"
            SubmissionStatus.DEFERRED, SubmissionStatus.CANCELLED -> "WAITING"
            SubmissionStatus.REJECTED -> "SERVER_REJECTED"
            SubmissionStatus.UNCONFIRMED -> "UNCONFIRMED"
        }
        return ForexCycleReport(pair, decision, session, status, sent.message, h1.size, m5.size)
    }
}
