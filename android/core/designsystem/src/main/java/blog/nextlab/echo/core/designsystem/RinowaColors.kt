package blog.nextlab.echo.core.designsystem

import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color

/** Role-based palette: calm green conversation canvas, white incoming and blue outgoing. */
@Immutable
data class RinowaColors(
    val background: Color,
    val chatBackground: Color,
    val surface: Color,
    val surfaceRaised: Color,
    val surfaceSunken: Color,
    val outline: Color,
    val outlineSoft: Color,
    val textPrimary: Color,
    val textSecondary: Color,
    val textTertiary: Color,

    /** 操作のアクセント。スワイプの目印、閾値、未読の印、焦点。 */
    val accent: Color,
    val accentSoft: Color,
    val onAccent: Color,
    val bubbleOutgoing: Color,
    val onBubbleOutgoing: Color,
    val bubbleOutgoingMeta: Color,
    val bubbleIncoming: Color,
    val onBubbleIncoming: Color,
    val bubbleIncomingMeta: Color,
    val danger: Color,
    val success: Color,

    // ガラス。RinowaGlass.kt を参照。屈折は無いので、それらしく見せているのは縁、
    // 完全には平らでない面、紙からの浮き、指の下の光。
    val glassFaceHigh: Color,
    val glassFace: Color,
    val glassEdge: Color,
    val glassEdgeLow: Color,
    val glassGlow: Color,
    val glassShadow: Color,
    /** 上のバーと入力バーで、ぼかした裏側の上に重ねる色。 */
    val barGlassTint: Color,
    val scrim: Color,
    val isLight: Boolean,
)

val RinowaLightColors =
    RinowaColors(
        background = Color(0xFFF3F7F4),
        chatBackground = Color(0xFFAFD9B6),
        surface = Color(0xFFFFFFFF),
        surfaceRaised = Color(0xFFFFFFFF),
        surfaceSunken = Color(0xFFEAF1EC),
        outline = Color(0xFFD5E2D9),
        outlineSoft = Color(0xFFE5EDE7),
        textPrimary = Color(0xFF24372D),
        textSecondary = Color(0xFF4C6255),
        textTertiary = Color(0xFF40564B),
        accent = Color(0xFF278354),
        accentSoft = Color(0xFFE0F0E6),
        onAccent = Color(0xFFFFFFFF),
        bubbleOutgoing = Color(0xFF92C9F4),
        onBubbleOutgoing = Color(0xFF24372D),
        bubbleOutgoingMeta = Color(0xFF40564B),
        bubbleIncoming = Color(0xFFFFFFFF),
        onBubbleIncoming = Color(0xFF24372D),
        bubbleIncomingMeta = Color(0xFF40564B),
        danger = Color(0xFFB82E25),
        success = Color(0xFF278354),
        glassFaceHigh = Color(0xFFFFFFFF),
        glassFace = Color(0xFFF6FAF7),
        glassEdge = Color(0xFFFFFFFF),
        glassEdgeLow = Color(0xFFD5E2D9),
        glassGlow = Color(0xFF278354),
        glassShadow = Color(0xFF304B3A),
        barGlassTint = Color(0xB8FFFFFF),
        scrim = Color(0x33000000),
        isLight = true,
    )

val RinowaDarkColors =
    RinowaColors(
        background = Color(0xFF17221C),
        chatBackground = Color(0xFF16271F),
        surface = Color(0xFF25352C),
        surfaceRaised = Color(0xFF2E4035),
        surfaceSunken = Color(0xFF101B15),
        outline = Color(0xFF496052),
        outlineSoft = Color(0xFF34483C),
        textPrimary = Color(0xFFF0F7F2),
        textSecondary = Color(0xFFBCD0C1),
        textTertiary = Color(0xFFB3CABC),
        accent = Color(0xFF83D5A4),
        accentSoft = Color(0xFF294B37),
        onAccent = Color(0xFF16271F),
        bubbleOutgoing = Color(0xFF92C9F4),
        onBubbleOutgoing = Color(0xFF24372D),
        bubbleOutgoingMeta = Color(0xFF40564B),
        bubbleIncoming = Color(0xFF354B3E),
        onBubbleIncoming = Color(0xFFF0F7F2),
        bubbleIncomingMeta = Color(0xFFBCD0C1),
        danger = Color(0xFFFFA29A),
        success = Color(0xFF83D5A4),
        glassFaceHigh = Color(0xFF34483C),
        glassFace = Color(0xFF25352C),
        glassEdge = Color(0xFF496052),
        glassEdgeLow = Color(0xFF1A2A20),
        glassGlow = Color(0xFF83D5A4),
        glassShadow = Color(0xFF000000),
        barGlassTint = Color(0xA617221C),
        scrim = Color(0x66000000),
        isLight = false,
    )

val LocalRinowaColors = staticCompositionLocalOf { RinowaLightColors }
