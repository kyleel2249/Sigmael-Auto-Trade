package com.scalper.bot.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.RowScope
import androidx.compose.material3.ButtonColors
import androidx.compose.material3.ButtonDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.currentCompositeKeyHash
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.material3.Button as M3Button
import androidx.compose.material3.OutlinedButton as M3OutlinedButton
import androidx.compose.material3.TextButton as M3TextButton

/** Bright label colours, readable on the app's dark surfaces. Each button keeps the one picked for its place. */
private val Labels = listOf(
    Color(0xFF22D3EE), Color(0xFFF59E0B), Color(0xFFA78BFA),
    Color(0xFF34D399), Color(0xFFF472B6), Color(0xFF60A5FA),
)

@Composable
private fun label(): Color = Labels[Math.floorMod(currentCompositeKeyHash, Labels.size)]

@Composable
fun Button(
    onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true,
    shape: Shape = ButtonDefaults.shape, colors: ButtonColors? = null,
    contentPadding: PaddingValues = ButtonDefaults.ContentPadding, border: BorderStroke? = null, content: @Composable RowScope.() -> Unit,
) = M3Button(
    onClick, modifier, enabled, shape,
    colors ?: ButtonDefaults.buttonColors(containerColor = label(), contentColor = Color(0xFF07111F)),
    contentPadding = contentPadding, border = border, content = content,
)

@Composable
fun TextButton(
    onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true,
    shape: Shape = ButtonDefaults.textShape, colors: ButtonColors? = null,
    contentPadding: PaddingValues = ButtonDefaults.TextButtonContentPadding, border: BorderStroke? = null, content: @Composable RowScope.() -> Unit,
) = M3TextButton(
    onClick, modifier, enabled, shape, colors ?: ButtonDefaults.textButtonColors(contentColor = label()),
    contentPadding = contentPadding, border = border, content = content,
)

@Composable
fun OutlinedButton(
    onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true,
    shape: Shape = ButtonDefaults.outlinedShape, colors: ButtonColors? = null,
    contentPadding: PaddingValues = ButtonDefaults.ContentPadding, border: BorderStroke? = null, content: @Composable RowScope.() -> Unit,
) = M3OutlinedButton(
    onClick, modifier, enabled, shape, colors ?: ButtonDefaults.outlinedButtonColors(contentColor = label()),
    contentPadding = contentPadding, border = border ?: ButtonDefaults.outlinedButtonBorder(enabled), content = content,
)
