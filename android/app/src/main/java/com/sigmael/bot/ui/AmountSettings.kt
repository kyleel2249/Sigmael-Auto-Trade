package com.sigmael.bot.ui

import com.scalper.bot.ui.components.TextButton
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.sigmael.bot.domain.DeskMode
import com.sigmael.bot.domain.TradeRules

/** Trading wallet, equity, amount per agent order, agent limits and the Demo starting balance. */
@Composable
internal fun AmountSettings(state: TradeDeskState, bitgetEquity: Double? = null) {
    var wallet by remember { mutableStateOf(state.phone.walletUsd?.let(::plain).orEmpty()) }
    var equity by remember { mutableStateOf(state.phone.equityUsd?.let(::plain).orEmpty()) }
    var trade by remember { mutableStateOf(state.phone.tradeAmountUsd?.let(::plain).orEmpty()) }
    var positions by remember { mutableStateOf(state.phone.maxPositions.toString()) }
    var daily by remember { mutableStateOf(state.phone.maxDailyOrders.takeIf { it > 0 }?.toString().orEmpty()) }
    var demo by remember { mutableStateOf("") }
    var problem by remember { mutableStateOf("") }
    var saved by remember { mutableStateOf("") }
    var confirmDemo by remember { mutableStateOf<Double?>(null) }

    Section("Trading wallet and equity") {
        Amount("Trading wallet: most USDT margin agents may use (blank = no cap)", wallet) { wallet = it; saved = "" }
        if (bitgetEquity != null && bitgetEquity > 0) {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                listOf(25, 50, 100).forEach { share ->
                    TextButton(onClick = { wallet = plain(Math.floor(bitgetEquity * share) / 100.0); saved = "" }) { Text("$share%") }
                }
            }
        }
        Amount("Trading equity in USDT (blank = wallet, else whole account)", equity) { equity = it; saved = "" }
        Amount("Amount per agent order in USDT margin (blank = automatic)", trade) { trade = it; saved = "" }
        Amount("Most open agent positions (1 to 3)", positions) { positions = it; saved = "" }
        Amount("Most agent orders per day (blank = no limit)", daily) { daily = it; saved = "" }
        Text(
            "Your amount replaces the 1% risk and 20% position limits. There is no stop loss, so a larger amount can lose more.",
            fontSize = 11.sp, color = Color(0xFFF6465D)
        )
        Action("Save", Color(0xFF22D3EE), !state.busy, Modifier.fillMaxWidth()) {
            val badAmount = listOf(wallet, equity, trade).any { it.isNotBlank() && TradeRules.positive(it) == null }
            val open = positions.trim().toIntOrNull()
            val orders = if (daily.isBlank()) 0 else daily.trim().toIntOrNull()
            problem = when {
                badAmount -> "Enter a number above zero, or leave the field blank."
                open == null || open !in 1..3 -> "Open positions must be 1, 2 or 3."
                orders == null || orders < 0 -> "Daily orders must be a whole number."
                else -> ""
            }
            if (problem.isEmpty() && open != null && orders != null) {
                state.phone.walletUsd = TradeRules.positive(wallet)
                state.phone.maxPositions = open
                state.phone.maxDailyOrders = orders
                state.saveAmounts(TradeRules.positive(trade), TradeRules.positive(equity))
                saved = "Saved."
            }
        }
        if (saved.isNotBlank()) Text(saved, fontSize = 12.sp, color = Color(0xFF0ECB81))
        if (state.mode == DeskMode.DEMO) {
            Amount("Demo wallet balance in USDT", demo) { demo = it }
            Action("Restart Demo with this balance", Color(0xFF22D3EE), !state.busy, Modifier.fillMaxWidth()) {
                val value = TradeRules.positive(demo)
                problem = if (value == null) "Enter a Demo balance above zero." else ""
                confirmDemo = value
            }
        }
        if (problem.isNotBlank()) Text(problem, fontSize = 12.sp, color = Color(0xFFF6465D))
    }

    confirmDemo?.let { value ->
        AlertDialog(
            onDismissRequest = { confirmDemo = null },
            title = { Text("Restart the Demo account?") },
            text = { Text("Demo positions, orders and history are erased and the balance becomes ${plain(value)} USDT.") },
            confirmButton = { TextButton(onClick = { confirmDemo = null; state.resetDemo(value) }) { Text("Restart") } },
            dismissButton = { TextButton(onClick = { confirmDemo = null }) { Text("Cancel") } }
        )
    }
}

@Composable
private fun Amount(label: String, value: String, onChange: (String) -> Unit) {
    OutlinedTextField(
        value = value, onValueChange = onChange, label = { Text(label) }, singleLine = true, modifier = Modifier.fillMaxWidth(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal)
    )
}
