package com.sigmael.bot.domain

import org.junit.Assert.assertEquals
import org.junit.Test

class PositionAlertsTest {
    private val gold = DirectPosition("XAUUSDT", true, 1.0, 2500.0, 2501.0, 1.0, false, "USDT")

    @Test
    fun reportsOpenResizeAndClose() {
        val key = PositionAlerts.key(gold)
        assertEquals(emptyList<PositionAlerts.Alert>(), PositionAlerts.diff(null, listOf(gold)))
        assertEquals("Trade opened · XAUUSDT", PositionAlerts.diff(emptyMap(), listOf(gold)).single().title)
        assertEquals(emptyList<PositionAlerts.Alert>(), PositionAlerts.diff(mapOf(key to 1.0), listOf(gold)))
        assertEquals("Position size changed · XAUUSDT", PositionAlerts.diff(mapOf(key to 2.0), listOf(gold)).single().title)
        assertEquals("Trade closed · XAUUSDT", PositionAlerts.diff(mapOf(key to 1.0), emptyList()).single().title)
    }
}
