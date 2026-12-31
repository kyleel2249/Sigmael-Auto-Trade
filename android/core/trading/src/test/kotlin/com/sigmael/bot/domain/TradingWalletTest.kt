package com.sigmael.bot.domain

import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TradingWalletTest {
    private val account = JSONArray("""[{"marginCoin":"USDT","accountEquity":"200"}]""")

    @Test fun countsPositionsAndOpeningOrdersButNotClosingOrders() {
        val positions = JSONArray("""[{"total":"2","openPriceAvg":"100","leverage":"10"}]""")
        val orders = JSONArray(
            """[{"size":"1","price":"50"},{"size":"5","price":"100","reduceOnly":"YES"},{"size":"5","price":"100","tradeSide":"close"}]"""
        )
        assertEquals(30.0, TradingWallet.usedMargin(positions, orders, 5), 1e-9)
    }

    @Test fun walletNeverSizesAboveTheAccount() {
        assertEquals(200.0, TradingWallet.sizingEquity(null, 10_000.0, account)!!, 1e-9)
        assertEquals(50.0, TradingWallet.sizingEquity(null, 50.0, account)!!, 1e-9)
    }

    @Test fun ownEquityWinsAndNothingSetMeansWholeAccount() {
        assertEquals(500.0, TradingWallet.sizingEquity(500.0, 50.0, account)!!, 1e-9)
        assertNull(TradingWallet.sizingEquity(null, null, account))
    }
}
