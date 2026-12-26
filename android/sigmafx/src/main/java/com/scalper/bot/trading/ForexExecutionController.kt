package com.scalper.bot.trading

import com.scalper.bot.data.ExecutionRepository
import com.scalper.bot.data.MarketRepository
import com.scalper.bot.data.TradingModeStore
import com.scalper.bot.risk.OrderIntent
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.util.UUID

enum class SubmissionStatus { ACCEPTED, DUPLICATE, DEFERRED, REJECTED, UNCONFIRMED, CANCELLED }

data class Submission(val status: SubmissionStatus, val message: String, val exchangeOrderId: String? = null)

/**
 * The only place an automated GBPUSDUSDT entry is sent from: one signal, one set of execution checks, one order.
 * Server authorization, the safety gate, the order ledger and exchange reconciliation follow in the router.
 */
object ForexExecutionController {
    val ledger = SetupLedger()

    private fun refusedByMarket(symbol: String): String? =
        DeptRecords.currencyBlackout(ForexEntryFilters.currencies(symbol), System.currentTimeMillis())?.let { "Oracle: $it" }

    suspend fun submit(
        symbol: String,
        signal: DeptSignal,
        setup: MtfEvidence,
        mode: String,
        capitalUsd: Double,
        leverage: Int,
        session: String,
        ictFib: IctFibEvidence? = null,
        stillWanted: () -> Boolean = { true }
    ): Submission {
        ForexAutoTradePolicy.refusal(symbol, ForexMultiTimeframeBreakRetest.STRATEGY_ID, session, System.currentTimeMillis())
            ?.let { return Submission(SubmissionStatus.DEFERRED, it) }
        refusedByMarket(symbol)?.let { return Submission(SubmissionStatus.DEFERRED, it) }
        val book = try {
            MarketRepository.orderBook(symbol, "Bitget", 20)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            null
        }
        val measure = ForexExecutionQuality.measure(book, signal.side, capitalUsd * leverage)
        ForexExecutionQuality.refusal(measure, session)?.let { return Submission(SubmissionStatus.DEFERRED, it) }
        if (!stillWanted() || TradingModeStore.current() != mode)
            return Submission(SubmissionStatus.CANCELLED, "auto-trading stopped or the account changed")

        val signalId = UnifiedBreakoutRetest.signalId(signal, setup)
        ledger.claim(ledger.keys(signal.direction, setup), signalId, System.currentTimeMillis())?.let {
            return Submission(SubmissionStatus.DUPLICATE, "this setup was already sent as $it")
        }
        val side = signal.side
        val evidence = JSONObject().apply {
            put("setupType", ForexMultiTimeframeBreakRetest.TAG)
            put("signalId", signalId)
            put("executionOwner", ForexStrategyAssignments.EXECUTION_OWNER)
            put("botId", signal.botId)
            put("observedAtMs", System.currentTimeMillis())
            put("h4Bias", side.lowercase())
            put("h1Bias", side.lowercase())
            put("h1CloseBreakout", "h1_close_breakout" in signal.tags)
            put("m5Retest", "m5_retest" in signal.tags)
            put("m5Rejection", "m5_rejection" in signal.tags)
            put("m5RejectionDirection", side.lowercase())
            put("m15State", setup.m15 ?: JSONObject.NULL)
            put("signalScore", signal.score)
            put("spreadBps", measure.spreadBps ?: JSONObject.NULL)
            put("expectedSlippageBps", measure.slippageBps ?: JSONObject.NULL)
            put("orderBookImbalancePct", measure.imbalancePct ?: JSONObject.NULL)
            put("marketDataFresh", measure.complete)
            ictFib?.let { put("ictFibonacci", it.toJson()) }
        }
        val intent = OrderIntent(symbol, ExchangePolicy.LABEL, side, capitalUsd, leverage, signal.tpPercent, signal.slPercent)
        val clientOrderId = UUID.randomUUID().toString()
        // An order and its bookkeeping must not be torn apart by a stop request.
        return withContext(NonCancellable) {
            val exec = ExecutionRepository.placeOrder(
                intent, clientOrderId = clientOrderId, requestedMode = mode, botName = signal.botName,
                strategyId = ForexMultiTimeframeBreakRetest.STRATEGY_ID, session = session, sessionEvidence = evidence, agent = signal.botId
            )
            runCatching { OrderBallots.put(symbol, EvidenceFamilies.fromTags("${signal.botName} [${signal.botId}]", signal.tags, true, true)) }
            val state = OrderLedger.get(clientOrderId)?.state
            when {
                exec.accepted -> Submission(SubmissionStatus.ACCEPTED, exec.message, exec.exchangeOrderId)
                // The order may have reached the exchange: keep the claim and never send it blind a second time.
                state != null && state != OrderState.REJECTED && state != OrderState.CLOSED ->
                    Submission(SubmissionStatus.UNCONFIRMED, exec.message, exec.exchangeOrderId)
                else -> {
                    ledger.release(signalId)
                    Submission(SubmissionStatus.REJECTED, exec.message)
                }
            }
        }
    }
}
