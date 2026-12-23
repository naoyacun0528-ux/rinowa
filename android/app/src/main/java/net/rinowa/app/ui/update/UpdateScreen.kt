package net.rinowa.app.ui.update

import android.content.Intent
import android.net.Uri
import android.provider.Settings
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
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import net.rinowa.app.BuildConfig
import net.rinowa.app.R
import net.rinowa.app.core.designsystem.RinowaTheme
import net.rinowa.app.core.designsystem.glassFace
import net.rinowa.app.core.haptics.HapticToken
import net.rinowa.app.core.haptics.LocalRinowaHaptics
import net.rinowa.app.ui.common.ScreenHeader
import net.rinowa.app.ui.privacy.Switch
import net.rinowa.app.update.AppUpdater
import net.rinowa.app.update.UpdateFailure
import net.rinowa.app.update.UpdateInstallReceiver
import net.rinowa.app.update.UpdateManifest
import net.rinowa.app.update.UpdateNotifier
import net.rinowa.app.update.UpdatePolicy
import net.rinowa.app.update.UpdateStore
import net.rinowa.app.update.readUpdateConditions
import java.text.DateFormat
import java.util.Date
import kotlinx.coroutines.launch

private sealed interface Phase {
    data object Idle : Phase

    data object Checking : Phase

    data class Downloading(val received: Long, val total: Long) : Phase

    data object Installing : Phase
}

/** 失敗の種類を、利用者に読める文にする。通信の中身や例外の文面は出さない。 */
private fun failureText(code: String): String =
    when {
        code == "network" -> "通信できませんでした。電波の良い場所で、もう一度お試しください。"
        code.startsWith("server_") -> "更新の案内を取得できませんでした。しばらくしてからお試しください。"
        code == "hash_mismatch" || code == "size_mismatch" -> "ダウンロードしたファイルが案内と合いませんでした。もう一度お試しください。"
        code == "bad_apk" -> "ダウンロードしたファイルを、このアプリの更新として確認できませんでした。入れていません。"
        code == "install_denied" || code == "install_failed" -> "更新を入れられませんでした。もう一度お試しください。"
        code == "left_app" -> "ほかの画面に移ったので、入れるのをやめました。もう一度「更新する」を押してください。"
        else -> "更新の確認に失敗しました。"
    }

/**
 * アプリの更新。いまの版と、新しい版があるかを見せ、確認と更新ができる。
 * 自動更新の設定（取得してよい条件・自動で入れるか）もここで切り替える。
 */
@Composable
fun UpdateScreen(onBack: () -> Unit) {
    val colors = RinowaTheme.colors
    val type = RinowaTheme.type
    val haptics = LocalRinowaHaptics.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val store = remember { UpdateStore(context) }
    val updater = remember { AppUpdater(context, store) }

    var preferences by remember { mutableStateOf(store.preferences()) }
    var available by remember { mutableStateOf(store.available()?.takeIf { UpdatePolicy.isNewer(it, BuildConfig.VERSION_CODE) }) }
    var phase by remember { mutableStateOf<Phase>(Phase.Idle) }
    var message by remember { mutableStateOf<String?>(store.lastFailure()?.let(::failureText)) }
    var checkedAt by remember { mutableStateOf(store.lastCheckedAt()) }

    LaunchedEffect(Unit) {
        UpdateNotifier.clear(context)
        UpdateInstallReceiver.failed.collect { code ->
            message = failureText(code)
            phase = Phase.Idle
        }
    }

    fun check() {
        if (phase != Phase.Idle) return
        phase = Phase.Checking
        message = null
        scope.launch {
            try {
                available = (updater.check() as? AppUpdater.CheckResult.Available)?.manifest
                checkedAt = store.lastCheckedAt()
                message = if (available == null) "最新の版です。" else null
            } catch (failure: UpdateFailure) {
                message = failureText(failure.code)
            }
            phase = Phase.Idle
        }
    }

    fun update(manifest: UpdateManifest) {
        if (phase != Phase.Idle) return
        if (!updater.canInstall()) {
            // 他のアプリの APK を入れる許可。システムの設定で、このアプリに許可してもらう。
            context.startActivity(
                Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            )
            message = "更新を入れる許可が要ります。設定で「このアプリからのインストールを許可」にして、戻ってもう一度押してください。"
            return
        }
        if (!UpdatePolicy.mayInstall(manifest, readUpdateConditions(context))) {
            message = "通話中は更新できません。通話が終わってから、もう一度お試しください。"
            return
        }
        scope.launch {
            try {
                message = null
                phase = Phase.Downloading(0L, manifest.size)
                val file =
                    updater.downloaded(manifest)
                        ?: updater.download(manifest) { received -> phase = Phase.Downloading(received, manifest.size) }
                phase = Phase.Installing
                store.setFailure(null)
                updater.install(file)
                // ここから先は Android と Play プロテクト。入るとこのアプリは終わり、入らなければ failed に届く。
            } catch (failure: UpdateFailure) {
                store.setFailure(failure.code)
                message = failureText(failure.code)
                phase = Phase.Idle
            }
        }
    }

    Column(modifier = Modifier.fillMaxSize().background(colors.background).statusBarsPadding()) {
        ScreenHeader(title = stringResource(R.string.update_title), onBack = onBack)
        Column(
            modifier =
                Modifier.fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 24.dp)
                    .navigationBarsPadding()
        ) {
            Spacer(Modifier.height(8.dp))
            Card {
                Column(Modifier.weight(1f)) {
                    Text(
                        text = "いまの版 ${BuildConfig.VERSION_NAME}",
                        style = type.label.copy(fontWeight = FontWeight.Medium),
                        color = colors.textPrimary,
                    )
                    Spacer(Modifier.height(3.dp))
                    Text(
                        text =
                            available?.let { "新しい版 ${it.versionName} が使えます" }
                                ?: if (checkedAt > 0) "最終確認 " + DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date(checkedAt))
                                else "まだ確認していません",
                        style = type.labelSmall,
                        color = colors.textSecondary,
                    )
                }
            }
            available?.takeIf { it.notes.isNotBlank() }?.let {
                Spacer(Modifier.height(10.dp))
                Text(text = it.notes, style = type.labelSmall, color = colors.textSecondary)
            }
            Spacer(Modifier.height(14.dp))

            val busy = phase != Phase.Idle
            val manifest = available
            ActionRow(
                label =
                    when (val current = phase) {
                        Phase.Checking -> "確認しています…"
                        Phase.Installing -> "入れています…"
                        is Phase.Downloading ->
                            "ダウンロードしています… " + (current.received * 100 / current.total.coerceAtLeast(1)) + "%"
                        Phase.Idle -> if (manifest != null) "${manifest.versionName} に更新する" else "今すぐ確認"
                    },
                enabled = !busy,
            ) {
                haptics.perform(HapticToken.SoftConfirm)
                if (manifest != null) update(manifest) else check()
            }
            message?.let {
                Spacer(Modifier.height(10.dp))
                Text(text = it, style = type.labelSmall, color = colors.textSecondary)
            }

            Spacer(Modifier.height(22.dp))
            ToggleRow(
                title = "新しい版を自動で取っておく",
                note = "取り終えたらお知らせします。入れるのは「更新する」を押したときだけです。切ると、お知らせだけ出します。",
                on = preferences.automatic,
            ) {
                haptics.perform(HapticToken.SoftConfirm)
                store.setAutomatic(!preferences.automatic)
                preferences = store.preferences()
            }
            Spacer(Modifier.height(14.dp))
            ToggleRow(
                title = "Wi-Fi のときだけ取得する",
                note = "モバイルデータ（従量制の回線）では、取得しません。",
                on = preferences.unmeteredOnly,
            ) {
                haptics.perform(HapticToken.SoftConfirm)
                store.setUnmeteredOnly(!preferences.unmeteredOnly)
                preferences = store.preferences()
            }
            Spacer(Modifier.height(18.dp))
            Text(
                text = "更新は、このアプリと同じ署名のものだけが入ります。押さないかぎり、勝手には入れません。" +
                    "押したあと、Android や Play プロテクトの確認が出ることがあります。",
                style = type.labelSmall,
                color = colors.textTertiary,
            )
            Spacer(Modifier.height(24.dp))
        }
    }
}

@Composable
private fun Card(content: @Composable androidx.compose.foundation.layout.RowScope.() -> Unit) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier =
            Modifier.fillMaxWidth()
                .glassFace(shape = RoundedCornerShape(16.dp), elevation = 2.dp)
                .padding(horizontal = 18.dp, vertical = 16.dp),
        content = content,
    )
}

@Composable
private fun ActionRow(label: String, enabled: Boolean, onClick: () -> Unit) {
    val colors = RinowaTheme.colors
    val type = RinowaTheme.type
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier =
            Modifier.fillMaxWidth()
                .glassFace(shape = RoundedCornerShape(16.dp), elevation = 2.dp)
                .clickable(enabled = enabled, onClick = onClick)
                .padding(horizontal = 18.dp, vertical = 16.dp),
    ) {
        Text(
            text = label,
            style = type.label.copy(fontWeight = FontWeight.Medium),
            color = if (enabled) colors.accent else colors.textTertiary,
        )
    }
}

@Composable
private fun ToggleRow(title: String, note: String, on: Boolean, onToggle: () -> Unit) {
    val colors = RinowaTheme.colors
    val type = RinowaTheme.type
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier =
            Modifier.fillMaxWidth()
                .glassFace(shape = RoundedCornerShape(16.dp), elevation = 2.dp)
                .clickable(onClick = onToggle)
                .padding(horizontal = 18.dp, vertical = 16.dp),
    ) {
        Column(Modifier.weight(1f)) {
            Text(text = title, style = type.label.copy(fontWeight = FontWeight.Medium), color = colors.textPrimary)
            Spacer(Modifier.height(3.dp))
            Text(text = note, style = type.labelSmall, color = colors.textSecondary)
        }
        Spacer(Modifier.width(14.dp))
        Switch(on = on)
    }
}
