package com.sigmael.bot.ui

import com.scalper.bot.ui.components.TextButton
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.sigmael.bot.domain.BitgetKeys
import com.sigmael.bot.domain.DirectPendingOrder
import com.sigmael.bot.domain.DirectPosition
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private val Accent = Color(0xFF22D3EE)
private val Positive = Color(0xFF0ECB81)
private val Negative = Color(0xFFF6465D)

/** Keys, limits, open positions and the emergency close for trading straight from this phone. */
@Composable
fun PhoneDirectSection(state: TradeDeskState) {
    val phone = state.phone
    val scope = rememberCoroutineScope()
    var note by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var editing by remember { mutableStateOf(false) }
    var confirmClose by remember { mutableStateOf(false) }
    var positions by remember { mutableStateOf<List<DirectPosition>>(emptyList()) }
    var orders by remember { mutableStateOf<List<DirectPendingOrder>>(emptyList()) }
    var cancelling by remember { mutableStateOf<DirectPendingOrder?>(null) }
    var watchingAccount by remember { mutableStateOf(false) }
    var asOf by remember { mutableStateOf("") }

    /** Replaces both lists, or clears them: an old snapshot is never left on screen. */
    suspend fun reload() {
        try {
            val p = phone.positions()
            val o = phone.openOrders()
            positions = p
            orders = o
            asOf = "Live from Bitget at " + java.text.SimpleDateFormat("HH:mm:ss", java.util.Locale.US).format(java.util.Date())
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            positions = emptyList()
            orders = emptyList()
            asOf = "Positions and orders unavailable: ${e.message ?: "request failed"}"
        }
    }

    LaunchedEffect(watchingAccount, phone.hasKeys) {
        while (watchingAccount && phone.hasKeys) {
            reload()
            delay(10_000)
        }
    }

    fun run(block: suspend () -> String) {
        if (busy) return
        busy = true
        note = "Working…"
        scope.launch {
            note = try {
                block()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                e.message ?: "Request failed."
            } finally {
                busy = false
                state.refreshPhone()
            }
        }
    }

    Section("Phone-direct trading") {
        Text("Live orders are signed on this phone and go straight to Bitget. Your keys stay encrypted on this device.", fontSize = 12.sp, color = Color.LightGray)
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
            Text(if (state.phoneEnabled) "ON · " + if (phone.maxDailyOrders > 0) "${phone.maxDailyOrders} agent orders a day" else "no daily order limit" else "OFF", fontSize = 12.sp, color = Color.White, modifier = Modifier.weight(1f))
            Switch(checked = state.phoneEnabled, enabled = !busy, onCheckedChange = { on ->
                when {
                    on && !phone.hasKeys -> editing = true
                    on -> { phone.enabled = true; state.refreshPhone(); run { phone.test() } }
                    else -> { phone.agentsOn = false; phone.enabled = false; state.refreshPhone(); note = "Phone-direct is off. Open positions are no longer watched by this phone." }
                }
            })
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Action("Keys and limits", Accent, !busy, Modifier.weight(1f)) { editing = true }
            Action("Test", Accent, !busy && phone.hasKeys, Modifier.weight(1f)) { run { phone.test() } }
        }
        if (phone.hasKeys) {
            Action(if (watchingAccount) "Hide positions and orders" else "Show positions and orders", Accent, !busy, Modifier.fillMaxWidth()) {
                watchingAccount = !watchingAccount
                if (!watchingAccount) { positions = emptyList(); orders = emptyList(); asOf = "" }
            }
            if (asOf.startsWith("Live")) Text("${positions.size} open positions · ${orders.size} pending orders", fontSize = 13.sp, fontWeight = FontWeight.Bold, color = Color(0xFF22D3EE))
            if (asOf.isNotBlank()) Text(asOf + if (positions.isEmpty() && orders.isEmpty() && asOf.startsWith("Live")) " · nothing open" else "", fontSize = 11.sp, color = Color.LightGray)
            orders.forEach { o ->
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text("${o.symbol} ${if (o.buy) "BUY" else "SELL"} ${o.type} ${o.size}\nprice ${o.price ?: "market"} · filled ${o.filled}", fontSize = 12.sp, color = Color.White, modifier = Modifier.weight(1f))
                    TextButton(enabled = !busy, onClick = { cancelling = o }) { Text("Cancel") }
                }
            }
            positions.forEach { p ->
                PositionFigures(p, Modifier.fillMaxWidth())
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    listOf(0.25, 0.5).forEach { part ->
                        TextButton(enabled = !busy, onClick = { run { phone.closePart(p, part).also { reload() } } }) { Text("${(part * 100).toInt()}%") }
                    }
                    TextButton(enabled = !busy, onClick = { run { phone.close(p).also { reload() } } }) { Text("Close") }
                }
            }
            Action("Stop agents and close profits", Negative, !busy, Modifier.fillMaxWidth()) { confirmClose = true }
        }
        Text("Trailing stops are placed only while this phone is running and online. A losing position has no stop loss and this app will not close it: use Bitget to cut a loss.", fontSize = 11.sp, color = Negative)
        if (note.isNotBlank()) Text(note, fontSize = 12.sp, color = Accent)
    }

    if (confirmClose) AlertDialog(
        onDismissRequest = { confirmClose = false },
        title = { Text("Close positions in profit?") },
        text = { Text("Stops the phone agents, cancels pending orders and closes the Gold, GBP and EUR positions that are in net profit. Losing positions stay open; close those in Bitget.") },
        confirmButton = { TextButton(onClick = { confirmClose = false; run { phone.closeAll().also { reload() } } }) { Text("Stop and close profits") } },
        dismissButton = { TextButton(onClick = { confirmClose = false }) { Text("Cancel") } }
    )

    cancelling?.let { o ->
        AlertDialog(
            onDismissRequest = { cancelling = null },
            title = { Text("Cancel this order?") },
            text = { Text("${o.symbol} ${if (o.buy) "BUY" else "SELL"} ${o.size} at ${o.price ?: "market"}. Other orders and positions are not touched.") },
            confirmButton = { TextButton(onClick = { cancelling = null; run { try { phone.cancelOrder(o) } finally { reload() } } }) { Text("Cancel order") } },
            dismissButton = { TextButton(onClick = { cancelling = null }) { Text("Keep it") } }
        )
    }

    if (editing) BitgetKeysDialog(
        state,
        onClose = { editing = false },
        onRemoved = { positions = emptyList(); orders = emptyList(); asOf = ""; watchingAccount = false; editing = false; note = "Keys removed from this phone." },
        onSaved = { editing = false; run { phone.test() } },
        onInvalid = { note = "Fill in all three key fields and a daily limit of 0 or more." }
    )
}

/** The phone's encrypted Bitget key vault and order limits. */
@Composable
fun BitgetKeysDialog(state: TradeDeskState, onClose: () -> Unit, onRemoved: () -> Unit, onSaved: () -> Unit, onInvalid: () -> Unit = {}) {
    val phone = state.phone
    var key by remember { mutableStateOf("") }
    var secret by remember { mutableStateOf("") }
    var passphrase by remember { mutableStateOf("") }
    var daily by remember { mutableStateOf(phone.maxDailyOrders.toString()) }
    var problem by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text("Bitget keys and limits") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("Use a key with futures trading only. Leave withdrawal and transfer OFF." + if (phone.hasKeys) " Leave the three key fields empty to keep the saved key." else "", fontSize = 12.sp)
                Secret("API key", key) { key = it }
                Secret("API secret", secret) { secret = it }
                Secret("Passphrase", passphrase) { passphrase = it }
                OutlinedTextField(daily, { daily = it }, label = { Text("Max agent orders per day (0 = no limit)") }, singleLine = true)
                if (problem.isNotBlank()) Text(problem, fontSize = 12.sp, color = Negative)
                if (phone.hasKeys) TextButton(onClick = { phone.forgetKeys(); state.refreshPhone(); onRemoved() }) { Text("Remove keys") }
            }
        },
        confirmButton = {
            TextButton(onClick = {
                val keys = BitgetKeys(key.trim(), secret.trim(), passphrase.trim())
                val count = daily.toIntOrNull()?.takeIf { it >= 0 }
                val replacing = key.isNotBlank() || secret.isNotBlank() || passphrase.isNotBlank() || !phone.hasKeys
                if (count == null || (replacing && !keys.complete)) {
                    problem = "Fill in all three key fields, and a daily limit of 0 or more."
                    onInvalid()
                } else {
                    phone.maxDailyOrders = count
                    if (replacing) phone.saveKeys(keys)
                    phone.enabled = true
                    state.refreshPhone()
                    onSaved()
                }
            }) { Text("Save") }
        },
        dismissButton = { TextButton(onClick = onClose) { Text("Cancel") } }
    )
}

@Composable
private fun Secret(label: String, value: String, onChange: (String) -> Unit) {
    OutlinedTextField(value, onChange, label = { Text(label) }, singleLine = true, visualTransformation = if (value.isEmpty()) VisualTransformation.None else PasswordVisualTransformation())
}

/** One position's figures. Net assumes Bitget's standard 0.06% taker fee on both sides and counts funding as a cost. */
@Composable
private fun PositionFigures(p: com.sigmael.bot.domain.DirectPosition, modifier: Modifier) {
    val net = p.pnl - (p.entry + p.mark) * p.size * 0.0006 - kotlin.math.abs(p.funding)
    fun n(v: Double) = "%.8g".format(v)
    fun money(v: Double) = "%+.4f".format(v)
    val rows = listOf(
        "Net after fees (est.)" to (money(net) to if (net >= 0) Positive else Negative),
        "Open P&L" to (money(p.pnl) to if (p.pnl >= 0) Positive else Negative),
        "Quantity" to (n(p.size) to Color(0xFF22D3EE)),
        "Entry" to (n(p.entry) to Color(0xFF60A5FA)),
        "Mark" to (n(p.mark) to Color(0xFFA78BFA)),
        "TPSL closes at or better" to ((p.closeFloor?.let(::n) ?: "Unknown") to Color(0xFFF59E0B)),
        "Liquidation (exchange est.)" to ((p.liquidationPrice?.let(::n) ?: "Not reported") to Color(0xFFF472B6)),
        "Margin" to (p.marginMode to Color(0xFFA78BFA)),
    )
    androidx.compose.foundation.layout.Column(modifier) {
        Text("${p.symbol} ${if (p.long) "LONG" else "SHORT"}", fontSize = 14.sp, fontWeight = FontWeight.Bold, color = if (p.long) Positive else Negative)
        rows.forEach { (label, shown) ->
            Row(Modifier.fillMaxWidth()) {
                Text(label, fontSize = 12.sp, color = Color.LightGray, modifier = Modifier.weight(1f))
                Text(shown.first, fontSize = 12.sp, fontWeight = FontWeight.Bold, color = shown.second)
            }
        }
    }
}
