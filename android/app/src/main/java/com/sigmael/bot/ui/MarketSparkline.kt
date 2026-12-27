package com.sigmael.bot.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.sigmael.bot.data.NativeCandle

/** The candle whose equal-width slot holds [x]. */
private fun indexAt(x: Float, width: Int, count: Int): Int =
    if (width <= 0) 0 else (x / width * count).toInt().coerceIn(0, count - 1)

/** Candlestick price chart. Tap or drag sideways to read a candle; vertical swipes still scroll the page. */
@Composable
fun MarketSparkline(candles: List<NativeCandle>, modifier: Modifier = Modifier) {
    val sample = candles.takeLast(48)
    if (sample.size < 2) return
    var pickedAt by remember { mutableStateOf<Long?>(null) }
    val picked = sample.indexOfFirst { it.openedAt == pickedAt }
    Column(modifier.fillMaxWidth()) {
        Canvas(
            Modifier.fillMaxWidth().height(104.dp)
                .semantics { contentDescription = "Price chart, last close " + sample.last().close.toBigDecimal().toPlainString() }
                .pointerInput(sample) {
                    detectTapGestures { pickedAt = sample[indexAt(it.x, size.width, sample.size)].openedAt }
                }
                .pointerInput(sample) {
                    detectHorizontalDragGestures { change, _ ->
                        change.consume()
                        pickedAt = sample[indexAt(change.position.x, size.width, sample.size)].openedAt
                    }
                }
        ) {
            val min = sample.minOf { it.low }
            val max = sample.maxOf { it.high }
            val span = (max - min).takeIf { it > 0.0 } ?: return@Canvas
            fun y(price: Double) = size.height * (1f - ((price - min) / span).toFloat())
            val slot = size.width / sample.size
            val body = (slot * 0.68f).coerceAtLeast(1f)
            sample.forEachIndexed { index, candle ->
                val x = slot * (index + 0.5f)
                val color = if (candle.close >= candle.open) Color(0xFF49D6A2) else Color(0xFFF6465D)
                drawLine(color, Offset(x, y(candle.high)), Offset(x, y(candle.low)), strokeWidth = 1.dp.toPx())
                val top = y(maxOf(candle.open, candle.close))
                val height = (y(minOf(candle.open, candle.close)) - top).coerceAtLeast(1.dp.toPx())
                drawRect(color, Offset(x - body / 2f, top), Size(body, height))
            }
            if (picked >= 0) {
                val x = slot * (picked + 0.5f)
                drawLine(Color.White, Offset(x, 0f), Offset(x, size.height), strokeWidth = 1.dp.toPx())
            }
        }
        val shown = sample.getOrNull(picked)
        Text(
            shown?.let {
                java.text.DateFormat.getDateTimeInstance(java.text.DateFormat.SHORT, java.text.DateFormat.SHORT)
                    .format(java.util.Date(it.openedAt)) + " · O " + it.open.toBigDecimal().toPlainString() + " H " + it.high.toBigDecimal().toPlainString() +
                    " L " + it.low.toBigDecimal().toPlainString() + " C " + it.close.toBigDecimal().toPlainString()
            } ?: "Tap or drag the chart to read a price.",
            fontSize = 11.sp, color = Color(0xFF8B94A3)
        )
    }
}
