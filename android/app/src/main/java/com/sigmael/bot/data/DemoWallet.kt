package com.sigmael.bot.data

data class DemoHolding(val symbol: String, val side: String, val quantity: Double, val entry: Double, val takeProfit: Double?)

data class DemoClosed(val symbol: String, val side: String, val entry: Double, val exit: Double, val net: Double)

data class DemoWallet(
    val balance: Double,
    val orders: Int,
    val fills: Int,
    val positions: List<DemoHolding>,
    /** Newest first. */
    val trades: List<DemoClosed>,
    val autoOn: Boolean
)
