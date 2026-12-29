package com.sigmael.bot.domain

import java.io.IOException
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BitgetDirectTest {
    private class Fake(private val dropOrder: Boolean = false, private val position: Boolean = false, private val tickerTs: Long = 5000) : BitgetTransport {
        val calls = mutableListOf<Triple<String, String, String?>>()
        var headers: Map<String, String> = emptyMap()

        override fun send(method: String, url: String, headers: Map<String, String>, body: String?): HttpReply {
            val path = url.removePrefix("https://api.bitget.com")
            calls += Triple(method, path, body)
            if ("ACCESS-KEY" in headers) this.headers = headers
            val data = when {
                "public/time" in path -> """{"serverTime":"5000"}"""
                "market/contracts" in path -> """[{"volumePlace":"2","sizeMultiplier":"0.01","minTradeNum":"0.01","minTradeUSDT":"5","pricePlace":"2","priceEndStep":"1","minLever":"1","maxLever":"100"}]"""
                "market/ticker" in path -> """[{"lastPr":"2000","ts":"$tickerTs"}]"""
                "account/account?" in path -> """{"marginMode":"crossed","posMode":"one_way_mode"}"""
                "all-position" in path -> if (position) """[{"symbol":"XAUUSDT","holdSide":"long","total":"0.02","openPriceAvg":"2000","markPrice":"2001","posMode":"one_way_mode","marginCoin":"USDT"}]""" else "[]"
                "orders-plan-pending" in path -> """{"entrustedList":[]}"""
                "place-order" in path -> { if (dropOrder) throw IOException("dropped"); """{"orderId":"42"}""" }
                else -> "{}"
            }
            return HttpReply(200, """{"code":"00000","data":$data}""")
        }
    }

    private val keys = BitgetKeys("k", "s", "p")
    private fun order(quantity: Double = 0.0299, takeProfit: Double? = null) =
        DirectOrder("XAUUSDT", true, 2000.0, quantity, takeProfit, 3, "isolated", "eti0123456789abcdef")

    @Test fun `a partial close only reduces and is rounded down to the contract step`() {
        val fake = Fake()
        val position = DirectPosition("XAUUSDT", true, 0.05, 2000.0, 2001.0, 0.0, false, "USDT")
        BitgetDirect(keys, fake, false) { 1000 }.closePart(position, 0.5, "eti0123456789abcdef")
        val body = JSONObject(fake.calls.single { it.first == "POST" }.third!!)
        assertEquals("0.02", body.getString("size"))
        assertEquals("sell", body.getString("side"))
        assertEquals("YES", body.getString("reduceOnly"))
        assertTrue(runCatching { BitgetDirect(keys, fake, false).closePart(position, 0.1, "eti0123456789abcdef") }.exceptionOrNull() is BitgetDirectException)
    }

    @Test fun `signature matches the HMAC SHA256 base64 standard`() {
        // RFC-style vector: HMAC-SHA256("key", "The quick brown fox jumps over the lazy dog")
        assertEquals("97yD9DBThCSxMpjmqm+xQ+9NWaFJRhdZl0edvC0aPNg=", BitgetDirect.sign("key", "The quick brown fox ", "jumps over ", "the lazy ", "dog"))
    }

    @Test fun `places a signed order with the size rounded down and account settings applied first`() {
        val fake = Fake()
        assertEquals("42", BitgetDirect(keys, fake, false) { 1000 }.place(order(takeProfit = 2050.0)))
        val posts = fake.calls.filter { it.first == "POST" }
        assertEquals(listOf("set-margin-mode", "set-leverage", "place-order"), posts.map { it.second.substringAfterLast('/') })
        val body = JSONObject(posts.last().third!!)
        assertEquals("0.02", body.getString("size"))
        assertEquals("open", body.getString("tradeSide"))
        assertEquals("2050.00", body.getString("presetStopSurplusPrice"))
        assertEquals("5000", fake.headers["ACCESS-TIMESTAMP"])
        assertEquals(BitgetDirect.sign("s", "5000", "POST", "/api/v2/mix/order/place-order", posts.last().third!!), fake.headers["ACCESS-SIGN"])
    }

    @Test fun `refuses under the minimum and outside the three portfolios before any write`() {
        val fake = Fake()
        val client = BitgetDirect(keys, fake, false)
        for (bad in listOf(order(0.001), order().copy(symbol = "BTCUSDT"), order().copy(leverage = 500))) {
            assertTrue(runCatching { client.place(bad) }.exceptionOrNull() is BitgetDirectException)
        }
        assertFalse(fake.calls.any { it.first == "POST" })
    }

    @Test fun `a lost order reply is reported as unknown and never resent`() {
        val fake = Fake(dropOrder = true)
        val error = runCatching { BitgetDirect(keys, fake, false).place(order()) }.exceptionOrNull() as BitgetDirectException
        assertFalse(error.definite)
        assertEquals(1, fake.calls.count { "place-order" in it.second })
    }

    @Test fun `an open position gets a trailing order beyond breakeven`() {
        val fake = Fake(position = true)
        assertEquals(1, BitgetDirect(keys, fake, false).enforceTpsl().size)
        val body = JSONObject(fake.calls.last { "place-tpsl-order" in it.second }.third!!)
        assertEquals("moving_plan", body.getString("planType"))
        assertEquals("buy", body.getString("holdSide"))
        assertTrue(Tpsl.compliant(body, 2000.0, true))
    }

    @Test fun `only public market paths are read for the planner`() {
        val client = BitgetDirect(keys, Fake())
        client.publicRead("/api/v3/market/orderbook?category=USDT-FUTURES&symbol=XAUUSDT&limit=100")
        assertTrue(runCatching { client.publicRead("/api/v2/mix/account/accounts?productType=USDT-FUTURES") }.isFailure)
    }

    @Test fun `a unified account places through api v3 with the position side`() {
        val calls = mutableListOf<Pair<String, String?>>()
        val transport = BitgetTransport { _, url, _, body ->
            val path = url.removePrefix("https://api.bitget.com")
            calls += path to body
            val data = when {
                "public/time" in path -> """{"serverTime":"5000"}"""
                "market/contracts" in path -> """[{"volumePlace":"2","pricePlace":"2","minLever":"1","maxLever":"100"}]"""
                "account/settings" in path -> """{"holdMode":"hedge_mode"}"""
                else -> """{"orderId":"42"}"""
            }
            HttpReply(200, """{"code":"00000","data":$data}""")
        }
        assertEquals("42", BitgetDirect(keys, transport).place(order()))
        val body = JSONObject(calls.last { it.first == "/api/v3/trade/place-order" }.second!!)
        assertEquals("long", body.getString("posSide"))
        assertEquals("0.02", body.getString("qty"))
        assertFalse(calls.any { "/api/v2/mix/account" in it.first || "/api/v2/mix/order" in it.first })
    }

    @Test fun `there is no per-order USDT limit`() {
        val fake = Fake()
        assertEquals("42", BitgetDirect(keys, fake, false) { 5000 }.place(order(50.0)))
    }

    @Test fun `a stale price or a moved market places nothing`() {
        val stale = Fake(tickerTs = 5000 - MAX_PRICE_AGE_MS - 1)
        val market = order().copy(limitPrice = null)
        assertTrue(runCatching { BitgetDirect(keys, stale, false) { 5000 }.place(market) }.exceptionOrNull() is BitgetDirectException)
        val moved = Fake()
        assertTrue(runCatching { BitgetDirect(keys, moved, false) { 5000 }.place(order().copy(limitPrice = 1900.0), 1.0) }.exceptionOrNull() is BitgetDirectException)
        assertFalse((stale.calls + moved.calls).any { it.first == "POST" })
    }

    @Test fun `a broken market reply is marked unusable`() {
        var calls = 0
        val client = BitgetDirect(keys, BitgetTransport { _, _, _, _ -> calls++; HttpReply(502, "<html>") })
        val reply = client.publicRead("/api/v3/market/tickers?category=USDT-FUTURES&symbol=XAUUSDT")
        assertEquals("broken_market_data", JSONObject(reply).getString("code"))
        assertEquals(2, calls)
    }

    @Test fun `open orders are listed and one is cancelled by its id`() {
        val bodies = mutableListOf<String>()
        val client = BitgetDirect(keys, BitgetTransport { _, url, _, body ->
            val data = when {
                "public/time" in url -> """{"serverTime":"5000"}"""
                "unfilled-orders" in url -> """{"list":[{"symbol":"XAUUSDT","orderId":"7","side":"sell","orderType":"limit","price":"2100","qty":"0.02","cumExecQty":"0"}]}"""
                else -> { bodies += body.orEmpty(); "{}" }
            }
            HttpReply(200, """{"code":"00000","data":$data}""")
        })
        val order = client.openOrders().single()
        assertFalse(order.buy)
        assertEquals(0.02, order.size, 0.0)
        client.cancel(order.symbol, order.orderId)
        assertEquals("7", JSONObject(bodies.single()).getString("orderId"))
    }

    private fun unified(funding: String, mark: String, stops: String, calls: MutableList<Pair<String, String?>>) = BitgetTransport { _, url, _, body ->
        val path = url.removePrefix("https://api.bitget.com")
        calls += path to body
        val data = when {
            "public/time" in path -> """{"serverTime":"5000"}"""
            "market/contracts" in path -> """[{"volumePlace":"2","sizeMultiplier":"0.01","minTradeNum":"0.01","minTradeUSDT":"5","pricePlace":"2","priceEndStep":"1","minLever":"1","maxLever":"100"}]"""
            "current-position" in path -> """{"list":[{"symbol":"XAUUSDT","posSide":"long","total":"2","avgPrice":"2000","markPrice":"$mark","holdMode":"hedge_mode","totalFundingFee":"$funding"}]}"""
            "unfilled-strategy-orders" in path -> """{"list":$stops}"""
            else -> "{}"
        }
        HttpReply(200, """{"code":"00000","data":$data}""")
    }

    @Test fun `accrued funding raises the close floor and delays the trailing stop`() {
        val calls = mutableListOf<Pair<String, String?>>()
        // Without funding the stop arms at about 2019.1; 20 USDT over 2 units moves that about 10 higher.
        val client = BitgetDirect(keys, unified("-20", "2022", "[]", calls)) { 1000 }
        val position = client.positions().single()
        assertEquals(20.0, position.funding, 1e-9)
        assertEquals(Tpsl.floor(2000.0, true) + 10.0, position.closeFloor!!, 1e-9)
        assertTrue(client.enforceTpsl().isEmpty())
        assertFalse(calls.any { "place-strategy-order" in it.first })
        assertEquals(1, BitgetDirect(keys, unified("0", "2022", "[]", mutableListOf())) { 1000 }.enforceTpsl().size)
    }

    @Test fun `removing a stop loss keeps the take profit that shared its order`() {
        val calls = mutableListOf<Pair<String, String?>>()
        val combined = """[{"symbol":"XAUUSDT","posSide":"long","orderId":"7","stopLoss":"1900","takeProfit":"2100","tpslMode":"full"}]"""
        val transport = unified("0", "2001", combined, calls)
        val notes = ProfitGuard(keys, BitgetDirect(keys, transport) { 1000 }, transport).removeStopLosses()
        assertEquals(listOf("Stop loss removed on XAUUSDT; take profit at 2100 kept"), notes)
        val replaced = JSONObject(calls.last { "place-strategy-order" in it.first }.second!!)
        assertEquals("2100", replaced.getString("takeProfit"))
        assertFalse(replaced.has("stopLoss"))
    }
}
