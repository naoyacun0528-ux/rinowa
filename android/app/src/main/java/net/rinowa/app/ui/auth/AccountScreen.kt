package net.rinowa.app.ui.auth

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import net.rinowa.app.R
import net.rinowa.app.auth.AuthProvider
import net.rinowa.app.auth.RinowaUser
import net.rinowa.app.core.designsystem.RinowaConfirmDialog
import net.rinowa.app.core.designsystem.RinowaDimens
import net.rinowa.app.core.designsystem.RinowaTheme
import net.rinowa.app.core.designsystem.glassFace
import net.rinowa.app.core.haptics.HapticIntensity
import net.rinowa.app.core.haptics.HapticToken
import net.rinowa.app.core.haptics.LocalRinowaHaptics
import net.rinowa.app.data.UserRepository
import net.rinowa.app.ui.common.Avatar
import net.rinowa.app.ui.common.ScreenHeader
import kotlinx.coroutines.launch

/**
 * いま誰としてサインインしているかと、そこから出る方法。
 *
 * わざと薄い。設定画面ではなく、サインアウトに手が届くようにするためのもの。 実際に必要だし、サインインの流れを2回試す唯一の方法でもある。
 */
@Composable
fun AccountScreen(
    user: RinowaUser,
    inviteCode: String?,
    onSignOut: () -> Unit,
    onDeleteAccount: () -> Unit,
    onOpenFeedback: () -> Unit,
    onOpenProfile: () -> Unit,
    onOpenPrivacy: () -> Unit,
    onOpenBackup: () -> Unit,
    onOpenDevices: () -> Unit,
    onOpenUpdate: () -> Unit,
    onOpenSetup: () -> Unit,
    onOpenDirectLab: () -> Unit,
    /** いまの触覚の強さ。実験室と同じ値を見る。 */
    hapticIntensity: HapticIntensity,
    /**
     * 強さを変えたときの保存。
     *
     * ここに出すのは、**弱いモーターの端末では既定が届かない**から。強さを測る 手立てが Android に無いので、持ち主に決めてもらうしかない。
     * docs/HAPTIC_STRENGTH.md。
     */
    onHapticIntensity: (HapticIntensity) -> Unit,
    onBack: () -> Unit,
    authViewModel: net.rinowa.app.auth.AuthViewModel? = null,
) {
    val colors = RinowaTheme.colors
    val type = RinowaTheme.type
    val haptics = LocalRinowaHaptics.current
    var confirmingSignOut by remember { mutableStateOf(false) }
    val host = androidx.activity.compose.LocalActivity.current
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    val application = androidx.compose.ui.platform.LocalContext.current.applicationContext

    if (confirmingSignOut) {
        RinowaConfirmDialog(
            title = stringResource(R.string.sign_out_confirm_title),
            message = stringResource(R.string.sign_out_confirm_body),
            confirmLabel = stringResource(R.string.sign_out),
            onDismiss = {
                haptics.perform(HapticToken.Selection)
                confirmingSignOut = false
            },
            onConfirm = {
                confirmingSignOut = false
                // 取り消せるので SoftConfirm。Destructive は削除の画面のために取ってある。
                // ここで使うと2つが同じ重さに感じられる。
                haptics.perform(HapticToken.SoftConfirm)
                onSignOut()
            },
        )
    }

    Column(Modifier.fillMaxSize().background(colors.background).statusBarsPadding()) {
        ScreenHeader(title = stringResource(R.string.account_title), onBack = onBack)

        // 画面の低い端末や、文字を大きくした端末では、下2つのボタンが画面の外に出て
        // 押せなくなっていた。ヘッダーは兄弟の画面と同じで動かさず、その下だけを流す。
        // fillMaxSize で高さが決まってから verticalScroll に渡しているので、下の weight は
        // 画面が余っているときだけ伸び、あふれたら 0 になってそのまま下へ続く。
        Column(modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
            Spacer(Modifier.height(12.dp))

            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier =
                    Modifier.fillMaxWidth()
                        .padding(horizontal = RinowaDimens.glassCardMargin)
                        .glassFace(shape = RoundedCornerShape(RinowaDimens.glassCorner))
                        .padding(RinowaDimens.listItemPadding),
            ) {
                Avatar(
                    title = user.displayName ?: user.email ?: "?",
                    seed = user.uid.hashCode(),
                )
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Text(
                        text = user.displayName ?: "名前未設定",
                        style = type.listName,
                        color = colors.textPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Spacer(Modifier.height(3.dp))
                    Text(
                        text = user.email ?: "アドレス未登録",
                        style = type.listPreview,
                        color = colors.textSecondary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Spacer(Modifier.height(3.dp))
                    Text(
                        text =
                            user.providers.joinToString(" ・ ") { provider ->
                                when (provider) {
                                    AuthProvider.Google -> "Google"
                                    AuthProvider.Password -> "メールアドレス"
                                    AuthProvider.Apple -> "Apple"
                                    AuthProvider.Line -> "LINE"
                                }
                            },
                        style = type.labelSmall,
                        color = colors.textTertiary,
                    )
                }
            }

            if (inviteCode != null) {
                Spacer(Modifier.height(10.dp))
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier =
                        Modifier.fillMaxWidth()
                            .padding(horizontal = RinowaDimens.glassCardMargin)
                            .glassFace(shape = RoundedCornerShape(RinowaDimens.glassCorner))
                            .padding(RinowaDimens.listItemPadding),
                ) {
                    Column(Modifier.weight(1f)) {
                        Text(
                            text = stringResource(R.string.invite_code),
                            style = type.labelSmall,
                            color = colors.textTertiary,
                        )
                        Spacer(Modifier.height(3.dp))
                        Text(
                            text = UserRepository.format(inviteCode),
                            style = type.listName,
                            color = colors.textPrimary,
                        )
                    }
                }
            }

            Spacer(Modifier.height(14.dp))
            if (authViewModel != null && host != null) {
                val options = authViewModel.loginOptions
                listOf(AuthProvider.Google, AuthProvider.Apple, AuthProvider.Line).forEach {
                    provider ->
                    val offered =
                        provider == AuthProvider.Google ||
                            (provider == AuthProvider.Apple && options.apple) ||
                            (provider == AuthProvider.Line && options.line)
                    if (offered && provider !in user.providers)
                        LinkRow(
                            when (provider) {
                                AuthProvider.Google -> "Googleでのログインを追加"
                                AuthProvider.Apple -> "Appleでのログインを追加"
                                else -> "LINEでのログインを追加"
                            }
                        ) {
                            if (!authViewModel.form.busy)
                                scope.launch { authViewModel.addLogin(host, provider) }
                        }
                }
                NoticeBanner(
                    text = authViewModel.notice?.text(),
                    isError = authViewModel.notice?.isError() == true,
                )
            }
            AppearanceSettings()
            LinkRow("プロフィールを編集") {
                haptics.perform(HapticToken.Navigation)
                onOpenProfile()
            }
            LinkRow("フィードバックを送る・見る") {
                haptics.perform(HapticToken.Navigation)
                onOpenFeedback()
            }
            LinkRow("プライバシーと計測") {
                haptics.perform(HapticToken.Navigation)
                onOpenPrivacy()
            }
            LinkRow("バックアップ") {
                haptics.perform(HapticToken.Navigation)
                onOpenBackup()
            }
            LinkRow(stringResource(R.string.devices_title)) {
                haptics.perform(HapticToken.Navigation)
                onOpenDevices()
            }
            if (net.rinowa.app.BuildConfig.IN_APP_UPDATE)
                LinkRow(stringResource(R.string.update_title)) {
                    haptics.perform(HapticToken.Navigation)
                    onOpenUpdate()
                }
            LinkRow(stringResource(R.string.setup_replay)) {
                haptics.perform(HapticToken.Navigation)
                onOpenSetup()
            }
            // Direct-1 の開発用。Rinowa Direct が自分で経路を選ぶようになり、誰も押さなく
            // なった時点でここから外す。
            if (net.rinowa.app.BuildConfig.DEBUG)
                LinkRow("Rinowa Direct（検証中）") {
                    haptics.perform(HapticToken.Navigation)
                    onOpenDirectLab()
                }

            Spacer(Modifier.height(6.dp))
            Text(
                text = stringResource(R.string.haptic_strength_title),
                style = type.labelSmall,
                color = colors.textTertiary,
                modifier =
                    Modifier.padding(
                        start = RinowaDimens.screenPadding,
                        end = RinowaDimens.screenPadding,
                        top = 8.dp,
                        bottom = 6.dp,
                    ),
            )
            IntensityRow(
                selected = hapticIntensity,
                onSelect = { intensity ->
                    onHapticIntensity(intensity)
                    // 選んだ強さで1回鳴らす。押した本人が、その場で違いを確かめられる。
                    if (intensity != HapticIntensity.Off) {
                        haptics.perform(HapticToken.SoftConfirm)
                    }
                },
            )

            // あふれた画面では下の weight が 0 になり、リンクとログアウトが隣り合う。
            // 押し間違えないだけの隙間は、先に固定で置いておく。
            Spacer(Modifier.height(16.dp))
            Spacer(Modifier.weight(1f))

            Box(modifier = Modifier.fillMaxWidth().padding(horizontal = 24.dp)) {
                QuietButton(
                    enabled = true,
                    onClick = {
                        haptics.perform(HapticToken.Selection)
                        confirmingSignOut = true
                    },
                    modifier = Modifier.align(Alignment.Center),
                ) { color ->
                    QuietButtonLabel("ログアウト", color)
                }
            }

            Spacer(Modifier.height(4.dp))

            // サインアウトから離して、危険の色で、直接実行せずページへ進ませる。
            // どれも、2つが混同されないようにするためにある。
            Box(modifier = Modifier.fillMaxWidth().padding(horizontal = 24.dp)) {
                QuietButton(
                    enabled = true,
                    onClick = {
                        haptics.perform(HapticToken.Navigation)
                        onDeleteAccount()
                    },
                    modifier = Modifier.align(Alignment.Center),
                ) { _ ->
                    QuietButtonLabel("アカウントを削除", colors.danger)
                }
            }

            Spacer(Modifier.height(20.dp))
            Spacer(Modifier.navigationBarsPadding())
        }
    }
}

@Composable
private fun LinkRow(label: String, onClick: () -> Unit) {
    val colors = RinowaTheme.colors
    val type = RinowaTheme.type
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier =
            Modifier.fillMaxWidth()
                .clickable(onClick = onClick)
                .padding(horizontal = RinowaDimens.screenPadding, vertical = 15.dp),
    ) {
        Text(
            text = label,
            style = type.label,
            color = colors.textPrimary,
            modifier = Modifier.weight(1f),
        )
        Canvas(Modifier.size(16.dp)) {
            val stroke =
                Stroke(width = 1.8.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
            val w = size.width
            val h = size.height
            val path =
                Path().apply {
                    moveTo(w * 0.38f, h * 0.20f)
                    lineTo(w * 0.68f, h * 0.5f)
                    lineTo(w * 0.38f, h * 0.80f)
                }
            drawPath(path, colors.textTertiary, style = stroke)
        }
    }
}

/**
 * 強さの4段。
 *
 * 実験室と同じ選択肢を、普通の画面にも出す。**設定そのものは前からあったのに、 触れる場所が実験室だけだった**ので、誰も届かなかった。
 */
@Composable
private fun IntensityRow(selected: HapticIntensity, onSelect: (HapticIntensity) -> Unit) {
    val colors = RinowaTheme.colors
    val type = RinowaTheme.type
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = RinowaDimens.screenPadding),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        HapticIntensity.entries.forEach { intensity ->
            val active = intensity == selected
            Box(
                contentAlignment = Alignment.Center,
                modifier =
                    Modifier.weight(1f)
                        .clip(RoundedCornerShape(12.dp))
                        .background(if (active) colors.accent else colors.surfaceRaised)
                        .clickable { onSelect(intensity) }
                        .padding(vertical = 11.dp),
            ) {
                Text(
                    text = intensityLabel(intensity),
                    style = type.labelSmall,
                    color = if (active) colors.onAccent else colors.textSecondary,
                )
            }
        }
    }
}

private fun intensityLabel(intensity: HapticIntensity): String =
    when (intensity) {
        HapticIntensity.Off -> "なし"
        HapticIntensity.Subtle -> "弱"
        HapticIntensity.Normal -> "標準"
        HapticIntensity.Strong -> "強"
    }
