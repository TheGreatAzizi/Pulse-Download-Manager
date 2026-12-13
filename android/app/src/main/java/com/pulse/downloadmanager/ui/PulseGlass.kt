package com.pulse.downloadmanager.ui

import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * Palette for the liquid-glass surfaces. The app draws a colourful ambient
 * backdrop, so every panel has to stay translucent, otherwise the depth is
 * lost and the UI collapses into flat cards again.
 */
data class PulseGlassPalette(
    val fillTop: Color,
    val fillBottom: Color,
    val borderTop: Color,
    val borderBottom: Color,
    val shadow: Color,
    val specular: Color,
    val track: Color
)

@Composable
fun rememberPulseGlassPalette(): PulseGlassPalette {
    val dark = MaterialTheme.colorScheme.background.luminance() < 0.5f
    val primary = MaterialTheme.colorScheme.primary
    return remember(dark, primary) {
        if (dark) {
            PulseGlassPalette(
                fillTop = Color.White.copy(alpha = 0.15f),
                fillBottom = Color.White.copy(alpha = 0.05f),
                borderTop = Color.White.copy(alpha = 0.32f),
                borderBottom = Color.White.copy(alpha = 0.05f),
                shadow = Color(0xFF01040C).copy(alpha = 0.55f),
                specular = Color.White.copy(alpha = 0.12f),
                track = Color.White.copy(alpha = 0.12f)
            )
        } else {
            PulseGlassPalette(
                fillTop = Color.White.copy(alpha = 0.74f),
                fillBottom = Color.White.copy(alpha = 0.44f),
                borderTop = Color.White.copy(alpha = 0.96f),
                borderBottom = Color.White.copy(alpha = 0.30f),
                shadow = Color(0xFF34427A).copy(alpha = 0.18f),
                specular = Color.White.copy(alpha = 0.38f),
                track = primary.copy(alpha = 0.12f)
            )
        }
    }
}

/**
 * Frosted panel: translucent gradient, a diagonal light streak, a top-edge
 * highlight and a soft coloured shadow. Compose cannot blur the backdrop, so
 * the layered highlights plus the animated ambient background are what sell
 * the glass effect on every Android version we support.
 */
@Composable
fun Modifier.liquidGlass(
    shape: Shape = RoundedCornerShape(24.dp),
    elevation: Dp = 10.dp
): Modifier {
    val palette = rememberPulseGlassPalette()
    return this
        .shadow(
            elevation = elevation,
            shape = shape,
            clip = false,
            ambientColor = palette.shadow,
            spotColor = palette.shadow
        )
        .clip(shape)
        .background(Brush.verticalGradient(listOf(palette.fillTop, palette.fillBottom)))
        .border(
            width = 1.dp,
            brush = Brush.verticalGradient(listOf(palette.borderTop, palette.borderBottom)),
            shape = shape
        )
}

/** Internal specular painting; call after the glass background. */
@Composable
fun Modifier.glassSheen(shape: Shape = RoundedCornerShape(24.dp)): Modifier {
    val palette = rememberPulseGlassPalette()
    return this
        .clip(shape)
        .background(
            Brush.linearGradient(
                colors = listOf(palette.specular, Color.Transparent, Color.Transparent),
                start = Offset.Zero,
                end = Offset.Infinite
            )
        )
}

@Composable
fun PulseGlassCard(
    modifier: Modifier = Modifier,
    shape: Shape = RoundedCornerShape(24.dp),
    onClick: (() -> Unit)? = null,
    contentPadding: PaddingValues = PaddingValues(16.dp),
    content: @Composable ColumnScope.() -> Unit
) {
    var box = modifier
        .liquidGlass(shape)
        .glassSheen(shape)
    if (onClick != null) {
        box = box.clip(shape).clickable(onClick = onClick)
    }
    Column(
        modifier = box.padding(contentPadding),
        content = content
    )
}

@Composable
fun PulseGlassIconButton(
    onClick: () -> Unit,
    icon: ImageVector,
    contentDescription: String?,
    modifier: Modifier = Modifier,
    size: Dp = 46.dp,
    tint: Color = MaterialTheme.colorScheme.onSurface
) {
    Box(
        modifier = modifier
            .size(size)
            .liquidGlass(CircleShape, elevation = 6.dp)
            .glassSheen(CircleShape)
            .clip(CircleShape)
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center
    ) {
        Icon(
            imageVector = icon,
            contentDescription = contentDescription,
            tint = tint,
            modifier = Modifier.size(size * 0.46f)
        )
    }
}

@Composable
fun PulseScreenHeader(
    title: String,
    modifier: Modifier = Modifier,
    subtitle: String? = null,
    onBack: (() -> Unit)? = null,
    actions: @Composable RowScope.() -> Unit = {}
) {
    Row(
        modifier = modifier.fillMaxWidth().padding(top = 6.dp, bottom = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        if (onBack != null) {
            PulseGlassIconButton(
                onClick = onBack,
                icon = Icons.AutoMirrored.Filled.ArrowBack,
                contentDescription = null,
                size = 42.dp
            )
        }
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                // NOTE: never set letterSpacing here. A non-zero value breaks
                // Arabic/Persian joining on Android and the title renders
                // as isolated glyphs (e.g. "کاوش" becomes detached letters).
                style = MaterialTheme.typography.headlineSmall.copy(
                    lineHeight = 36.sp
                ),
                color = MaterialTheme.colorScheme.onBackground,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            if (!subtitle.isNullOrBlank()) {
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            content = actions
        )
    }
}

@Composable
fun PulseFilterChip(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val dark = MaterialTheme.colorScheme.background.luminance() < 0.5f
    val palette = rememberPulseGlassPalette()
    val background by animateColorAsState(
        targetValue = if (selected) MaterialTheme.colorScheme.primary
        else Color.White.copy(alpha = if (dark) 0.10f else 0.52f),
        label = "chip-bg"
    )
    val contentColor by animateColorAsState(
        targetValue = if (selected) MaterialTheme.colorScheme.onPrimary
        else MaterialTheme.colorScheme.onSurfaceVariant,
        label = "chip-fg"
    )
    Box(
        modifier = modifier
            .height(38.dp)
            .clip(RoundedCornerShape(50))
            .background(background)
            .border(
                width = 1.dp,
                color = if (selected) Color.Transparent else palette.borderTop,
                shape = RoundedCornerShape(50)
            )
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp),
        contentAlignment = Alignment.Center
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelLarge,
            color = contentColor,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
            maxLines = 1
        )
    }
}

/** Horizontal, scrollable row of glass pills. */
@Composable
fun PulseFilterRow(
    modifier: Modifier = Modifier,
    content: @Composable RowScope.() -> Unit
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        content = content
    )
}

/**
 * Full-screen ambient backdrop. Four soft glows plus a vertical sheen; the
 * glass panels above pick these colours up and stay readable.
 */
@Composable
fun PulseBackdrop(modifier: Modifier = Modifier) {
    val dark = MaterialTheme.colorScheme.background.luminance() < 0.5f
    val baseTop = if (dark) Color(0xFF070B14) else Color(0xFFEDF2FF)
    val baseMid = if (dark) Color(0xFF0A0F1D) else Color(0xFFF8F5FF)
    val baseBottom = if (dark) Color(0xFF050912) else Color(0xFFF0FBFF)
    val blue = if (dark) Color(0xFF2F5BFF) else Color(0xFF7FA6FF)
    val violet = if (dark) Color(0xFF7A4DFF) else Color(0xFFB69CFF)
    val cyan = if (dark) Color(0xFF1AB6D8) else Color(0xFF8DE6F7)
    val pink = if (dark) Color(0xFFB43E8A) else Color(0xFFFFC6E0)
    Canvas(modifier = modifier.fillMaxSize()) {
        drawRect(Brush.verticalGradient(listOf(baseTop, baseMid, baseBottom)))
        fun glow(center: Offset, radius: Float, color: Color, alpha: Float) {
            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(color.copy(alpha = alpha), color.copy(alpha = 0f)),
                    center = center,
                    radius = radius
                ),
                radius = radius,
                center = center
            )
        }
        val w = size.width
        val h = size.height
        glow(Offset(w * 0.04f, h * 0.01f), w * 0.88f, blue, if (dark) 0.55f else 0.62f)
        glow(Offset(w * 1.00f, h * 0.10f), w * 0.78f, violet, if (dark) 0.42f else 0.48f)
        glow(Offset(w * 0.00f, h * 0.74f), w * 0.82f, cyan, if (dark) 0.28f else 0.40f)
        glow(Offset(w * 0.96f, h * 0.90f), w * 0.78f, pink, if (dark) 0.24f else 0.36f)
        drawRect(
            Brush.linearGradient(
                colors = listOf(
                    Color.White.copy(alpha = if (dark) 0.05f else 0.30f),
                    Color.Transparent
                ),
                start = Offset.Zero,
                end = Offset(size.width, size.height * 0.42f)
            )
        )
    }
}
