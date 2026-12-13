package blog.nextlab.echo.ui.chat

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import blog.nextlab.echo.R
import blog.nextlab.echo.core.designsystem.GlassSurface
import blog.nextlab.echo.core.designsystem.GlassTone
import blog.nextlab.echo.core.designsystem.RinowaDimens
import blog.nextlab.echo.core.designsystem.RinowaMotion
import blog.nextlab.echo.core.designsystem.RinowaTheme
import blog.nextlab.echo.core.designsystem.glassFace
import blog.nextlab.echo.core.model.Message
import blog.nextlab.echo.core.model.previewText
import kotlinx.coroutines.launch

@Composable
fun Composer(
    text: String,
    onTextChange: (String) -> Unit,
    replyingTo: Message?,
    onCancelReply: () -> Unit,
    onSend: () -> Unit,
    onAttachmentClick: () -> Unit,
    stickerPickerOpen: Boolean,
    onToggleStickerPicker: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = RinowaTheme.colors
    val type = RinowaTheme.type
    val canSend = text.isNotBlank()

    // 背景を敷かない。後ろのすりガラスのバーが敷いている。ここで不透明な色を塗ると
    // ぼかしの上に乗り、見せるためにあるものを隠すことになる。
    Column(modifier = modifier.fillMaxWidth()) {
        AnimatedVisibility(
            visible = replyingTo != null,
            enter = fadeIn() + expandVertically(),
            exit = fadeOut() + shrinkVertically(),
        ) {
            ReplyBanner(replyingTo, onCancelReply)
        }

        Row(
            verticalAlignment = Alignment.Bottom,
            modifier =
                Modifier.padding(
                    start = 10.dp,
                    end = 10.dp,
                    top = 6.dp,
                    bottom = 8.dp,
                ),
        ) {
            IconCircleButton(
                onClick = onAttachmentClick,
                contentDescription = stringResource(R.string.composer_attach),
            ) { stroke, tint ->
                val w = size.width
                val h = size.height
                val path =
                    Path().apply {
                        moveTo(w * 0.5f, h * 0.28f)
                        lineTo(w * 0.5f, h * 0.72f)
                        moveTo(w * 0.28f, h * 0.5f)
                        lineTo(w * 0.72f, h * 0.5f)
                    }
                drawPath(path, tint, style = stroke)
            }

            IconCircleButton(
                onClick = onToggleStickerPicker,
                contentDescription = if (stickerPickerOpen) "スタンプを閉じる" else "スタンプ",
                tint = if (stickerPickerOpen) colors.accent else colors.textSecondary,
            ) { stroke, tint ->
                val w = size.width
                val h = size.height
                // スタンプ。角を丸めた四角に顔、片方の角がめくれている。
                val body =
                    Path().apply {
                        moveTo(w * 0.22f, h * 0.30f)
                        lineTo(w * 0.22f, h * 0.70f)
                        lineTo(w * 0.55f, h * 0.78f)
                        lineTo(w * 0.78f, h * 0.55f)
                        lineTo(w * 0.78f, h * 0.30f)
                        close()
                    }
                drawPath(body, tint, style = stroke)
                val peel =
                    Path().apply {
                        moveTo(w * 0.55f, h * 0.78f)
                        lineTo(w * 0.58f, h * 0.56f)
                        lineTo(w * 0.78f, h * 0.55f)
                    }
                drawPath(peel, tint, style = stroke)
                drawCircle(tint, radius = w * 0.035f, center = Offset(w * 0.38f, h * 0.45f))
                drawCircle(tint, radius = w * 0.035f, center = Offset(w * 0.60f, h * 0.45f))
            }

            Spacer(Modifier.width(4.dp))

            Box(
                modifier =
                    Modifier.weight(1f)
                        .heightIn(min = RinowaDimens.composerMinHeight, max = 140.dp)
                        // ガラスだが GlassSurface ではない。入力欄は焦点を受けるもので、
                        // 押されるものではない。指の下でふくらむと違うことを言ってしまう。
                        .glassFace(shape = RoundedCornerShape(22.dp), elevation = 2.dp)
                        .padding(horizontal = 14.dp, vertical = 12.dp),
                contentAlignment = Alignment.CenterStart,
            ) {
                if (text.isEmpty()) {
                    Text(
                        text = stringResource(R.string.composer_placeholder),
                        style = type.composer,
                        color = colors.textTertiary,
                    )
                }
                BasicTextField(
                    value = text,
                    onValueChange = onTextChange,
                    textStyle = type.composer.copy(color = colors.textPrimary),
                    cursorBrush = SolidColor(colors.accent),
                    modifier = Modifier.fillMaxWidth(),
                )
            }

            Spacer(Modifier.width(8.dp))

            SendButton(enabled = canSend, onClick = onSend)
        }
    }
}

@Composable
private fun SendButton(enabled: Boolean, onClick: () -> Unit) {
    val colors = RinowaTheme.colors
    val scope = rememberCoroutineScope()

    val readyScale by
        animateFloatAsState(
            targetValue = if (enabled) 1f else 0.82f,
            animationSpec = RinowaMotion.commitSpring(),
            label = "sendReady",
        )
    val alpha by
        animateFloatAsState(
            targetValue = if (enabled) 1f else 0.35f,
            animationSpec = RinowaMotion.commitSpring(),
            label = "sendAlpha",
        )

    var pressed by remember { mutableStateOf(false) }
    val pressScale by
        animateFloatAsState(
            targetValue = if (pressed) 1.09f else 1f,
            animationSpec = RinowaMotion.popSpring(),
            label = "sendPress",
        )

    // 送信で1回。素早くふくらんで戻る。メッセージが出ていくのと、ボタンが手を離すのは
    // 同じ動き。
    val launchPulse = remember { Animatable(1f) }

    Box(
        modifier =
            Modifier.size(RinowaDimens.composerMinHeight)
                .scale(readyScale * pressScale * launchPulse.value)
                .shadow(3.dp, CircleShape, clip = false, spotColor = colors.glassShadow)
                .clip(CircleShape)
                // 最後まで不透明。アルファで薄くすると影が塗りを透けて、円の中に
                // 多角形の輪郭が見えた（影のシルエットを、そのボタン越しに見ていた）。
                // 紙の色へ混ぜれば見た目は同じで、透ける下地が無い。
                .background(
                    Brush.verticalGradient(
                        listOf(
                            lerp(colors.background, colors.accent, alpha),
                            lerp(colors.background, colors.accent, alpha).let {
                                lerp(it, Color.Black, 0.07f)
                            },
                        )
                    )
                )
                .border(
                    width = 1.dp,
                    brush =
                        Brush.verticalGradient(
                            listOf(colors.glassEdge.copy(alpha = 0.45f), Color.Transparent)
                        ),
                    shape = CircleShape,
                )
                .pointerInput(enabled) {
                    if (!enabled) return@pointerInput
                    detectTapGestures(
                        onPress = {
                            pressed = true
                            tryAwaitRelease()
                            pressed = false
                        },
                        onTap = {
                            scope.launch {
                                launchPulse.animateTo(1.20f, tween(70))
                                launchPulse.animateTo(1f, RinowaMotion.popSpring())
                            }
                            onClick()
                        },
                    )
                },
        contentAlignment = Alignment.Center,
    ) {
        Canvas(Modifier.size(22.dp)) {
            val stroke =
                Stroke(
                    width = 2.1.dp.toPx(),
                    cap = StrokeCap.Round,
                    join = StrokeJoin.Round,
                )
            val w = size.width
            val h = size.height
            // 上向きの矢印。送るのは「自分から離れる」ことで、「右へ」ではない。
            val path =
                Path().apply {
                    moveTo(w * 0.5f, h * 0.80f)
                    lineTo(w * 0.5f, h * 0.20f)
                    moveTo(w * 0.22f, h * 0.47f)
                    lineTo(w * 0.5f, h * 0.19f)
                    lineTo(w * 0.78f, h * 0.47f)
                }
            drawPath(path, colors.onAccent, style = stroke)
        }
    }
}

@Composable
private fun ReplyBanner(replyingTo: Message?, onCancel: () -> Unit) {
    val colors = RinowaTheme.colors
    val type = RinowaTheme.type
    val message = replyingTo ?: return

    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier =
            Modifier.fillMaxWidth()
                .padding(start = 14.dp, end = 8.dp, top = 8.dp)
                .clip(RoundedCornerShape(10.dp))
                .background(colors.surfaceSunken)
                .padding(start = 10.dp, end = 4.dp, top = 8.dp, bottom = 8.dp),
    ) {
        Box(
            Modifier.width(2.5.dp)
                .height(32.dp)
                .clip(RoundedCornerShape(2.dp))
                .background(colors.accent)
        )
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f)) {
            Text(
                text = "${message.senderName} に返信",
                style = type.labelSmall,
                color = colors.accent,
                maxLines = 1,
            )
            Text(
                text = message.content.previewText().value,
                style = type.quotedBody,
                color = colors.textSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        IconCircleButton(
            onClick = onCancel,
            contentDescription = stringResource(R.string.composer_cancel_reply),
        ) { stroke, tint ->
            val w = size.width
            val h = size.height
            val path =
                Path().apply {
                    moveTo(w * 0.32f, h * 0.32f)
                    lineTo(w * 0.68f, h * 0.68f)
                    moveTo(w * 0.68f, h * 0.32f)
                    lineTo(w * 0.32f, h * 0.68f)
                }
            drawPath(path, tint, style = stroke)
        }
    }
}

/**
 * Canvas で描いた、押せる絵柄。
 *
 * Prototype 0 はアイコンを自前で描く。Material のアイコン集を入れると、 Material の見た目も一緒に付いてくる。
 */
@Composable
private fun IconCircleButton(
    onClick: () -> Unit,
    contentDescription: String,
    tint: Color? = null,
    draw: DrawScope.(stroke: Stroke, tint: Color) -> Unit,
) {
    val colors = RinowaTheme.colors
    val resolvedTint = tint ?: colors.textSecondary
    val description = contentDescription

    GlassSurface(
        modifier =
            Modifier.size(RinowaDimens.composerMinHeight)
                .defaultMinSize(RinowaDimens.touchTarget, RinowaDimens.touchTarget)
                .semantics { this.contentDescription = description },
        shape = CircleShape,
        tone = GlassTone.Control,
        onClick = onClick,
        contentAlignment = Alignment.Center,
    ) {
        Canvas(Modifier.size(22.dp)) {
            draw(
                Stroke(width = 2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round),
                resolvedTint,
            )
        }
    }
}
