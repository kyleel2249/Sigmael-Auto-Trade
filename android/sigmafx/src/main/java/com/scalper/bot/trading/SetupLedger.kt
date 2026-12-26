package com.scalper.bot.trading

/**
 * One order per setup. A setup is claimed by its broken H4 level and by its breakout candle, so a later rejection
 * candle, a second scanner or an app restart cannot send it again. Claims lapse after [ttlMs].
 */
class SetupLedger(private val ttlMs: Long = 24L * 60L * 60L * 1000L) {
    private data class Claim(val signalId: String, val atMs: Long)

    private val claims = LinkedHashMap<String, Claim>()
    var onChange: (String) -> Unit = {}

    fun keys(direction: Int, setup: MtfEvidence): List<String> {
        val side = if (direction > 0) "L" else "S"
        return listOfNotNull(
            setup.zone?.let { "Z:$side:${MtfEvidence.price(it)}" },
            setup.breakoutOpenMs?.let { "B:$side:$it" }
        )
    }

    /** Claims the setup and returns null, or returns the signal id that already holds it. */
    @Synchronized
    fun claim(keys: List<String>, signalId: String, nowMs: Long): String? {
        claims.values.removeAll { nowMs - it.atMs >= ttlMs }
        keys.firstNotNullOfOrNull { claims[it] }?.let { return it.signalId }
        keys.forEach { claims[it] = Claim(signalId, nowMs) }
        onChange(encode())
        return null
    }

    /** Frees a setup whose order definitely did not reach the market. */
    @Synchronized
    fun release(signalId: String) {
        if (claims.values.removeAll { it.signalId == signalId }) onChange(encode())
    }

    @Synchronized
    fun encode(): String = claims.entries.joinToString("\n") { "${it.key}\t${it.value.signalId}\t${it.value.atMs}" }

    @Synchronized
    fun restore(text: String?) {
        text.orEmpty().lineSequence().forEach { line ->
            val p = line.split('\t')
            val at = p.getOrNull(2)?.toLongOrNull()
            if (p.size == 3 && at != null) claims[p[0]] = Claim(p[1], at)
        }
    }
}
