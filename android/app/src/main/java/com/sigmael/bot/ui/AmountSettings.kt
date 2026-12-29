package com.sigmael.bot.ui

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.sp
import com.sigmael.bot.domain.DeskMode
import com.sigmael.bot.domain.TradeRules

/** Trading equity, amount per agent order and the Demo starting balance. Any positive number is accepted. */
@Composable
internal fun AmountSettings(state: TradeDeskState) {
    var equity by remember { mutableStateOf(state.phone.equityUsd?.let(::plain).orEmpty()) }
    var trade by remember { mutableStateOf(state.phone.tradeAmountUsd?.let(::plain).orEmpty()) }
    var demo by remember { mutableStateOf("") }
    var problem by remember { mutableStateOf("") }
    var confirmDemo by remember { mutableStateOf<Double?>(null) }

    Section("Equity and trade amount") {
        Amount("Trading equity in USDT (blank = whole account)", equity) { equity = it }
        Amount("Amount per agent order in USDT margin (blank = automatic)", trade) { trade = it }
        Text(
            "Your amount replaces the 1% risk and 20% position limits. There is no stop loss, so a larger amount can lose more.",
            fontSize = 11.sp, color = Color(0xFFF6465D)
        )
        Action("Save amounts", Color(0xFF22D3EE), !state.busy, Modifier.fillMaxWidth()) {
            val bad = listOf(equity, trade).any { it.isNotBlank() && TradeRules.positive(it) == null }
            problem = if (bad) "Enter a number above zero, or leave the field blank." else ""
            if (!bad) state.saveAmounts(TradeRules.positive(trade), TradeRules.positive(equity))
        }
        if (state.mode == DeskMode.DEMO) {
            Amount("Demo starting balance in USDT", demo) { demo = it }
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
