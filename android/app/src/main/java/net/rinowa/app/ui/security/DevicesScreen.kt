package net.rinowa.app.ui.security

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import net.rinowa.app.R
import net.rinowa.app.core.designsystem.RinowaConfirmDialog
import net.rinowa.app.core.designsystem.RinowaTheme
import net.rinowa.app.core.designsystem.glassFace
import net.rinowa.app.core.haptics.HapticToken
import net.rinowa.app.core.haptics.LocalRinowaHaptics
import net.rinowa.app.crypto.CryptoEngine
import net.rinowa.app.crypto.DeviceVerificationException
import net.rinowa.app.crypto.TrustedDevice
import net.rinowa.app.ui.common.ScreenHeader
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlinx.coroutines.launch

private val dayFormat = DateTimeFormatter.ofPattern("yyyy/M/d").withZone(ZoneId.systemDefault())

/** 名前の無い端末は、IDの末尾で見分ける。 */
internal fun deviceName(row: TrustedDevice): String =
    row.label.ifEmpty { "名前のない端末（${row.device.takeLast(4)}）" }

/** 種類。名乗っていない端末は、古い版でログインしたもの。 */
internal fun deviceKind(row: TrustedDevice): String =
    when (row.platform) {
        "android" -> "Androidアプリ"
        "web" -> "ウェブ"
        else -> "古い版の端末"
    }

private fun verifiedDay(value: String): String? =
    runCatching { dayFormat.format(Instant.parse(value)) }
        // swallow-ok: 日付の無い古い記録は、日付を出さないだけ。
        .getOrNull()

/**
 * ログイン中の端末。メールの認証コードで確認した端末を並べ、ほかの端末を取り消せる。
 *
 * 取り消すとその端末の暗号鍵が消え、新しいメッセージの鍵が渡らなくなる。もう一度使うにはメールの確認が要る。
 * [engine] が null のあいだ（鍵を開いている途中）は読み込み中のまま待つ。
 */
@Composable
fun DevicesScreen(engine: CryptoEngine?, onBack: () -> Unit) {
    val colors = RinowaTheme.colors
    val type = RinowaTheme.type
    val haptics = LocalRinowaHaptics.current
    val scope = rememberCoroutineScope()

    var devices by remember { mutableStateOf<List<TrustedDevice>?>(null) }
    var failed by remember { mutableStateOf(false) }
    var confirming by remember { mutableStateOf<TrustedDevice?>(null) }
    var busy by remember { mutableStateOf("") }
    var notice by remember { mutableStateOf<String?>(null) }
    // 合言葉が手元に無い端末。メールのコードで確認し直せば、新しい合言葉がもらえる。
    var verifying by remember { mutableStateOf(false) }
    var attempt by remember { mutableIntStateOf(0) }

    if (verifying && engine != null) {
        BackHandler { onBack() }
        DeviceVerificationScreen(
            engine = engine,
            onTrusted = {
                verifying = false
                attempt++
            },
            onSignOut = onBack,
            again = true,
        )
        return
    }

    LaunchedEffect(engine, attempt) {
        if (engine == null) return@LaunchedEffect
        failed = false
        devices =
            runCatching { engine.listDevices() }
                .onFailure {
                    if (it is kotlinx.coroutines.CancellationException) throw it
                    if ((it as? DeviceVerificationException)?.status == 403) verifying = true
                    else failed = true
                }
                .getOrNull()
    }

    confirming?.let { row ->
        val revokedNotice = stringResource(R.string.devices_revoked)
        val failedNotice = stringResource(R.string.devices_revoke_failed)
        RinowaConfirmDialog(
            title = stringResource(R.string.devices_revoke_confirm_title, deviceName(row)),
            message = stringResource(R.string.devices_revoke_confirm_body),
            confirmLabel = stringResource(R.string.devices_revoke),
            destructive = true,
            onDismiss = {
                haptics.perform(HapticToken.Selection)
                confirming = null
            },
            onConfirm = {
                confirming = null
                val target = engine ?: return@RinowaConfirmDialog
                haptics.perform(HapticToken.Destructive)
                busy = row.device
                scope.launch {
                    val done =
                        runCatching { target.revokeDevice(row.device) }
                            .onFailure {
                                if (it is kotlinx.coroutines.CancellationException) throw it
                            }
                            .isSuccess
                    if (done) devices = devices?.filterNot { it.device == row.device }
                    notice = if (done) revokedNotice else failedNotice
                    busy = ""
                }
            },
        )
    }

    Column(modifier = Modifier.fillMaxSize().background(colors.background).statusBarsPadding()) {
        ScreenHeader(title = stringResource(R.string.devices_title), onBack = onBack)
        Column(
            modifier =
                Modifier.fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 24.dp)
                    .navigationBarsPadding()
        ) {
            Spacer(Modifier.height(8.dp))
            Text(
                text = stringResource(R.string.devices_intro),
                style = type.listPreview,
                color = colors.textSecondary,
            )
            Spacer(Modifier.height(18.dp))
            val rows = devices
            when {
                failed -> {
                    Text(
                        text = stringResource(R.string.devices_load_failed),
                        style = type.label,
                        color = colors.danger,
                    )
                    Text(
                        text = "もう一度読み込む",
                        style = type.label.copy(fontWeight = FontWeight.Medium),
                        color = colors.accent,
                        modifier =
                            Modifier.clickable { attempt++ }
                                .padding(horizontal = 6.dp, vertical = 12.dp),
                    )
                }
                rows == null ->
                    Text(
                        text = stringResource(R.string.devices_loading),
                        style = type.label,
                        color = colors.textTertiary,
                    )
                else ->
                    rows.forEach { row ->
                        DeviceRow(
                            row = row,
                            busy = busy == row.device,
                            enabled = busy.isEmpty(),
                            onRevoke = {
                                haptics.perform(HapticToken.Navigation)
                                confirming = row
                            },
                        )
                        Spacer(Modifier.height(12.dp))
                    }
            }
            notice?.let {
                Spacer(Modifier.height(6.dp))
                Text(text = it, style = type.labelSmall, color = colors.textSecondary)
            }
            Spacer(Modifier.height(18.dp))
            Text(
                text = stringResource(R.string.devices_note),
                style = type.labelSmall,
                color = colors.textTertiary,
            )
            Spacer(Modifier.height(24.dp))
        }
    }
}

@Composable
private fun DeviceRow(row: TrustedDevice, busy: Boolean, enabled: Boolean, onRevoke: () -> Unit) {
    val colors = RinowaTheme.colors
    val type = RinowaTheme.type
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier =
            Modifier.fillMaxWidth()
                .glassFace(shape = RoundedCornerShape(16.dp), elevation = 2.dp)
                .padding(horizontal = 18.dp, vertical = 16.dp),
    ) {
        Column(Modifier.weight(1f)) {
            Text(
                text = deviceName(row),
                style = type.label.copy(fontWeight = FontWeight.Medium),
                color = colors.textPrimary,
            )
            Spacer(Modifier.height(3.dp))
            Text(
                text =
                    deviceKind(row) +
                        " ・ " +
                        (verifiedDay(row.verifiedAt)?.let { stringResource(R.string.devices_verified_on, it) }
                            ?: stringResource(R.string.devices_verified_unknown)),
                style = type.labelSmall,
                color = colors.textSecondary,
            )
        }
        Spacer(Modifier.width(14.dp))
        if (row.current) {
            Text(
                text = stringResource(R.string.devices_this_device),
                style = type.labelSmall,
                color = colors.textTertiary,
            )
        } else {
            Text(
                text = stringResource(if (busy) R.string.devices_revoking else R.string.devices_revoke),
                style = type.label.copy(fontWeight = FontWeight.Medium),
                color = colors.danger,
                modifier =
                    Modifier.clickable(enabled = enabled, onClick = onRevoke)
                        .padding(horizontal = 6.dp, vertical = 8.dp),
            )
        }
    }
}
