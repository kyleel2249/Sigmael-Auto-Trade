package com.sigmael.bot.ui

import com.scalper.bot.ui.components.TextButton
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.sigmael.bot.data.DemoWallet
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private val Primary = Color.White
private val Secondary = Color(0xFF848E9C)

/** The Demo wallet, laid out like JP SIGMA FX's Demo assessment panel. It never changes Live orders or positions. */
@Composable
internal fun DemoWalletPanel(state: TradeDeskState, modifier: Modifier = Modifier) {
    var wallet by remember { mutableStateOf<DemoWallet?>(null) }
    var problem by remember { mutableStateOf("Demo ledger has not synced yet.") }
    var notice by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()

    suspend fun refresh() {
        try {
            wallet = state.demoWallet()
            problem = ""
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            problem = e.message ?: "Demo wallet unavailable."
        }
    }
    LaunchedEffect(Unit) {
        while (true) {
            refresh()
            delay(10_000L)
        }
    }

    fun money(value: Double) = String.format(Locale.US, "%.2f", value)

    Surface(color = Color(0xFF12161C), shape = RoundedCornerShape(12.dp), modifier = modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("DEMO ACCOUNT · SIMULATED", color = Color(0xFFF0B90B), fontSize = 11.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                TextButton(onClick = { scope.launch { refresh() } }) { Text("Refresh") }
            }
            if (problem.isNotBlank()) Text(problem, color = Secondary, fontSize = 12.sp)
            wallet?.let { w ->
                Text(
                    if (w.autoOn) "Demo auto is on: simulated orders only." else "Demo auto is off. Use the Auto switch in Desk → Order desk to start it.",
                    color = Secondary, fontSize = 11.sp
                )
                Text("Virtual balance: ${money(w.balance)} USDT", color = Primary, fontSize = 18.sp, fontWeight = FontWeight.Bold)
                Text("${w.positions.size} open positions · ${w.trades.size} closed trades · ${w.orders} orders · ${w.fills} simulated fills", color = Secondary, fontSize = 11.sp)
                if (w.positions.isEmpty()) Text("No open Demo positions.", color = Secondary, fontSize = 12.sp)
                w.positions.forEach { p ->
                    Surface(color = Color(0xFF202329), shape = RoundedCornerShape(8.dp), modifier = Modifier.fillMaxWidth()) {
                        Row(Modifier.padding(9.dp), verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text("${p.symbol} ${p.side}", color = Primary, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                                Text("Entry ${p.entry} · Qty ${p.quantity} · Notional ${money(p.entry * p.quantity)} USDT", color = Secondary, fontSize = 10.sp)
                                Text("TP ${p.takeProfit ?: "not set"}", color = Secondary, fontSize = 10.sp)
                            }
                            TextButton(onClick = {
                                scope.launch {
                                    notice = try {
                                        state.closeDemo(p.symbol)
                                    } catch (e: CancellationException) {
                                        throw e
                                    } catch (e: Exception) {
                                        e.message ?: "Demo close failed."
                                    }
                                    refresh()
                                }
                            }) { Text("Close", color = Color(0xFFF0B90B), fontSize = 11.sp) }
                        }
                    }
                }
                if (notice.isNotBlank()) Text(notice, color = Secondary, fontSize = 11.sp)
                if (w.trades.isNotEmpty()) {
                    Text("RECENT DEMO TRADES", color = Secondary, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                    w.trades.take(5).forEach { t ->
                        Text(
                            "${t.symbol} ${t.side} · ${t.entry} → ${t.exit} · net ${String.format(Locale.US, "%.4f", t.net)} USDT",
                            color = if (t.net >= 0) Color(0xFF00C087) else Color(0xFFF6465D), fontSize = 11.sp
                        )
                    }
                }
            }
        }
    }
}
