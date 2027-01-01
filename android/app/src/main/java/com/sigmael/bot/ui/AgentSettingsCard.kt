package com.sigmael.bot.ui

import com.scalper.bot.ui.components.TextButton
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.util.Locale

/** The order desk agents' wallet, equity and limits, with the editor. Shown on both Assets screens. */
@Composable
internal fun AgentSettingsCard(state: TradeDeskState, bitgetEquity: Double?, hidden: Boolean, modifier: Modifier = Modifier) {
    var editing by remember { mutableStateOf(false) }
    var edits by remember { mutableStateOf(0) }
    val phone = state.phone

    fun setting(value: Double?, blank: String) = when {
        value == null -> blank
        hidden -> "****"
        else -> String.format(Locale.US, "%,.2f USDT", value)
    }

    Surface(color = Color(0xFF12161C), shape = RoundedCornerShape(14.dp), modifier = modifier.fillMaxWidth()) {
        Column(Modifier.clickable(role = Role.Button) { editing = true }.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("Agent trading settings", color = Color.White, fontWeight = FontWeight.Bold, fontSize = 15.sp, modifier = Modifier.weight(1f))
                TextButton(onClick = { editing = true }) { Text("Edit", color = Color(0xFF22D3EE)) }
            }
            // Reading the counter redraws the values after the editor closes.
            if (edits >= 0) {
                val capped = phone.walletUsd?.let { w -> bitgetEquity?.takeIf { it > 0 }?.let { minOf(w, it) } ?: w }
                Line("Trading wallet", setting(phone.walletUsd, "No cap"))
                Line("Trading equity", setting(phone.equityUsd ?: capped, "Whole account"))
                Line("Amount per order", setting(phone.tradeAmountUsd, "Automatic"))
                Line("Open positions", "Up to ${phone.maxPositions}")
                Line("Orders per day", if (phone.maxDailyOrders > 0) "Up to ${phone.maxDailyOrders}" else "No limit")
            }
            Text("For agents started in Desk → Order desk. The Agents tab bots do not use these.", color = Color(0xFF848E9C), fontSize = 11.sp)
        }
    }

    if (editing) AlertDialog(
        onDismissRequest = { editing = false; edits++ },
        title = { Text("Trading wallet and equity") },
        text = { Column(Modifier.verticalScroll(rememberScrollState())) { AmountSettings(state, bitgetEquity) } },
        confirmButton = { TextButton(onClick = { editing = false; edits++ }) { Text("Done") } }
    )
}

@Composable
private fun Line(title: String, value: String) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
        Text(title, color = Color(0xFF848E9C), fontSize = 13.sp)
        Text(value, color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
    }
}
