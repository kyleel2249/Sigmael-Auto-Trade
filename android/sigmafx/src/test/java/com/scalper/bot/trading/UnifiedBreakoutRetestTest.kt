package com.scalper.bot.trading

import com.scalper.bot.data.BookEntry
import com.scalper.bot.data.OrderBook
import com.scalper.bot.strategy.Series
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** One engine, one signal: H4 bias and level, H1 close break, M15 quality, M5 retest and rejection. */
class UnifiedBreakoutRetestTest {
    private val hour = 3_600_000L
    private val m5Ms = 300_000L
    private val m15Ms = 900_000L
    private val gbp = "GBPUSDUSDT"
    /** The H1 breakout candle opens at 400h and closes at 401h; the H4 resistance is 1.2670. */
    private val closedAt = 401 * hour

    private fun candle(o: Double, c: Double, pad: Double = 0.0002) = doubleArrayOf(o, maxOf(o, c) + pad, minOf(o, c) - pad, c)

    /** [dir] -1 mirrors every price around 1.25, turning the long scenario into the short one. */
    private fun series(rows: List<DoubleArray>, from: Long, step: Long, dir: Int) = Series(
        LongArray(rows.size) { from + it * step },
        DoubleArray(rows.size) { m(rows[it][0], dir) },
        DoubleArray(rows.size) { if (dir > 0) rows[it][1] else m(rows[it][2], dir) },
        DoubleArray(rows.size) { if (dir > 0) rows[it][2] else m(rows[it][1], dir) },
        DoubleArray(rows.size) { m(rows[it][3], dir) },
        DoubleArray(rows.size) { 100.0 }
    )

    private fun m(p: Double, dir: Int) = if (dir > 0) p else 2.5 - p

    private fun h1Rows(vararg tail: DoubleArray): List<DoubleArray> =
        (0 until 320).map { val o = 1.2000 + it * 0.0002; candle(o, o + 0.0002, 0.0003) } +
            (320 until 400).map { if (it % 2 == 0) candle(1.2655, 1.2663, 0.0007) else candle(1.2663, 1.2655, 0.0007) } +
            tail.toList()

    private val breakoutBar = doubleArrayOf(1.2665, 1.2692, 1.2663, 1.2690)
    private fun h1(dir: Int) = series(h1Rows(breakoutBar), 0L, hour, dir)

    private val rejection = doubleArrayOf(1.2672, 1.2682, 1.2667, 1.2681)
    private fun m5(dir: Int): Series {
        val rows = (0 until 70).map { candle(1.2670, 1.2672) } +
            listOf(candle(1.2682, 1.2678), candle(1.2678, 1.2674), rejection)
        return series(rows, closedAt - 70 * m5Ms, m5Ms, dir)
    }

    private fun m15(dir: Int, vararg lastCloses: Double): Series {
        val body = (0 until 60).map { val c = 1.2640 + it * 0.00007; candle(c - 0.00005, c, 0.0003) }
        val rows = body.dropLast(lastCloses.size) + lastCloses.map { candle(it + 0.0001, it, 0.0003) }
        return series(rows, closedAt - 58 * m15Ms, m15Ms, dir)
    }

    private fun verdict(dir: Int = 1, m15: Series = m15(dir)) = UnifiedBreakoutRetest.evaluate(gbp, h1(dir), m15, m5(dir))

    @Test fun longQualifiesWithSharedSignalIdAndTwoR() {
        val v = verdict()
        assertEquals(v.reason, UnifiedOutcome.ENTER, v.outcome)
        val s = v.decision.signal!!
        assertEquals("LONG", s.side)
        assertEquals("day_vector", s.botId)
        assertEquals(2.0, s.tpPercent / s.slPercent, 1e-9)
        assertTrue(v.decision.setup!!.signalId!!.startsWith("$gbp:LONG:${400 * hour}:"))
        assertNotNull(v.decision.setup!!.m15)
    }

    @Test fun shortMirrorsLong() {
        val v = verdict(-1)
        assertEquals(v.reason, UnifiedOutcome.ENTER, v.outcome)
        assertEquals("SHORT", v.decision.signal!!.side)
    }

    @Test fun m15PullbackWaitsAndDoesNotReverse() {
        for (dir in listOf(1, -1)) {
            val v = verdict(dir, m15(dir, 1.2669))
            assertEquals(v.reason, UnifiedOutcome.WAIT, v.outcome)
            assertNull(v.decision.signal)
            assertEquals(MtfStage.CONFIRMATION_PENDING, v.decision.setup!!.stage)
        }
    }

    @Test fun m15StructuralReversalRejects() {
        val v = verdict(1, m15(1, 1.2650, 1.2645))
        assertEquals(v.reason, UnifiedOutcome.REJECTED, v.outcome)
        assertNull(v.decision.signal)
        assertEquals(MtfStage.FAILED, v.decision.setup!!.stage)
    }

    @Test fun missingM15IsInsufficientEvidenceNotFailure() {
        val v = verdict(1, m15(1).slice(0, 10))
        assertEquals(UnifiedOutcome.INSUFFICIENT_EVIDENCE, v.outcome)
        assertNull(v.decision.signal)
    }

    @Test fun aMarginalLaterCandleDoesNotHideTheDecisiveBreakout() {
        val marginal = doubleArrayOf(1.26700, 1.26712, 1.26690, 1.267005)
        val h1 = series(h1Rows(breakoutBar, marginal), 0L, hour, 1)
        val rows = (0 until 70).map { candle(1.2670, 1.2672) } + listOf(candle(1.2678, 1.2674), rejection)
        val m5 = series(rows, 402 * hour - 70 * m5Ms, m5Ms, 1)
        val d = ForexMultiTimeframeBreakRetest.evaluateFromH1(gbp, h1, m5)
        assertEquals(d.note, 400 * hour, d.setup!!.breakoutOpenMs)
    }

    @Test fun oneOrderPerSetupAcrossScannersAndRestarts() {
        val ledger = SetupLedger(ttlMs = 1_000L)
        var saved = ""
        ledger.onChange = { saved = it }
        val setup = verdict().decision.setup!!
        val keys = ledger.keys(1, setup)
        assertEquals(2, keys.size)
        assertNull(ledger.claim(keys, "a", 0L))
        assertEquals("a", ledger.claim(keys, "b", 10L))
        // A new H1 breakout candle at the same level is still the same setup.
        assertEquals("a", ledger.claim(ledger.keys(1, setup.copy(breakoutOpenMs = 1L)), "c", 20L))
        val restarted = SetupLedger(ttlMs = 1_000L).apply { restore(saved) }
        assertEquals("a", restarted.claim(keys, "d", 30L))
        assertNull(ledger.claim(ledger.keys(-1, setup), "short", 40L))
        ledger.release("a")
        assertNull(ledger.claim(keys, "e", 50L))
        assertNull(restarted.claim(keys, "f", 5_000L))
    }

    private fun book(spreadHalf: Double, qty: Double = 10_000.0) = OrderBook(
        (0 until 12).map { BookEntry(1.2700 - spreadHalf - it * 0.00001, qty) },
        (0 until 12).map { BookEntry(1.2700 + spreadHalf + it * 0.00001, qty) }
    )

    @Test fun executionChecksNeverInventMissingData() {
        val good = ForexExecutionQuality.measure(book(0.0002), "LONG", 1_000.0)
        assertTrue(good.complete)
        assertNull(ForexExecutionQuality.refusal(good, "LONDON"))
        assertNotNull(ForexExecutionQuality.refusal(ForexExecutionQuality.measure(null, "LONG", 1_000.0), "LONDON"))
        assertNotNull(ForexExecutionQuality.refusal(ForexExecutionQuality.measure(book(0.002), "LONG", 1_000.0), "LONDON"))
        val thin = ForexExecutionQuality.measure(book(0.0002, qty = 1.0), "SHORT", 1_000.0)
        assertFalse(thin.complete)
        assertNotNull(ForexExecutionQuality.refusal(thin, "ASIA"))
    }
}
