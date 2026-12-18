package net.rinowa.app.ui.setup

import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import net.rinowa.app.R
import net.rinowa.app.core.designsystem.RinowaTheme
import net.rinowa.app.core.haptics.HapticToken
import net.rinowa.app.core.haptics.LocalRinowaHaptics
import net.rinowa.app.ui.privacy.Switch
import net.rinowa.app.update.AppUpdater
import net.rinowa.app.update.UpdateStore

/** 初回ログインの案内に並べる1枚ずつ。 */
internal enum class SetupStep {
    Notification,
    Backup,
    Update,
    Done,
}

/**
 * 並べる順。
 *
 * - アプリ内更新の無い版（ストア配布）では、更新の1枚を出さない。許可を案内しても、その版には効く仕組みが無いため。
 * - 通知の許可を尋ねる仕組みが無い古い Android（13 未満）では、通知の1枚を出さない。
 */
internal fun setupSteps(inAppUpdate: Boolean, asksNotification: Boolean): List<SetupStep> =
    buildList {
        if (asksNotification) add(SetupStep.Notification)
        add(SetupStep.Backup)
        if (inAppUpdate) add(SetupStep.Update)
        add(SetupStep.Done)
    }

/**
 * 初回ログインの案内。全画面で、1枚ずつ設定して横に進む。
 *
 * ポップアップにしないのは、決めてもらうことが2つ以上に増えたため。1つずつ画面いっぱいに
 * 出すほうが、何を決めているのか迷わない。戻る操作では閉じない（途中で抜けると、設定が
 * 抜けたまま終わるので）。抜けたいときは、各ページの「あとで」を使う。
 *
 * @param index いま出しているページ。呼び出し側が持つ（バックアップ設定で別の画面へ出て、戻ってきたときに続けるため）。
 */
@Composable
internal fun SetupFlow(
    steps: List<SetupStep>,
    index: Int,
    onIndex: (Int) -> Unit,
    onOpenBackup: () -> Unit,
    onFinish: () -> Unit,
) {
    val colors = RinowaTheme.colors
    val next = { onIndex((index + 1).coerceAtMost(steps.lastIndex)) }

    Dialog(
        onDismissRequest = {},
        properties =
            DialogProperties(
                dismissOnBackPress = false,
                dismissOnClickOutside = false,
                usePlatformDefaultWidth = false,
                decorFitsSystemWindows = false,
            ),
    ) {
        Column(
            modifier =
                Modifier.fillMaxSize()
                    .background(colors.background)
                    .statusBarsPadding()
                    .navigationBarsPadding()
                    .padding(horizontal = 28.dp)
        ) {
            Spacer(Modifier.height(20.dp))
            Dots(count = steps.size, index = index)
            AnimatedContent(
                targetState = index,
                modifier = Modifier.weight(1f).fillMaxWidth(),
                transitionSpec = {
                    val forward = targetState > initialState
                    (slideInHorizontally(tween(320)) { if (forward) it else -it } + fadeIn(tween(320))) togetherWith
                        (slideOutHorizontally(tween(320)) { if (forward) -it else it } + fadeOut(tween(200)))
                },
                label = "setupStep",
            ) { page ->
                when (steps[page.coerceIn(0, steps.lastIndex)]) {
                    SetupStep.Notification -> NotificationPage(onNext = next)
                    SetupStep.Backup -> BackupPage(onOpenBackup = onOpenBackup, onLater = next)
                    SetupStep.Update -> UpdatePage(onNext = next)
                    SetupStep.Done -> DonePage(onStart = onFinish)
                }
            }
        }
    }
}

@Composable
private fun Dots(count: Int, index: Int) {
    val colors = RinowaTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        repeat(count) { i ->
            val current = i == index
            Box(
                Modifier.padding(horizontal = 4.dp)
                    .size(width = if (current) 22.dp else 8.dp, height = 8.dp)
                    .clip(CircleShape)
                    // 薄い色は透明度ではなく、背景との混ぜ合わせで作る（影の上に半透明を置かない決まり）。
                    .background(if (current) colors.accent else colors.outline)
            )
        }
    }
}

/** 1ページの枠。上に説明、下に操作。画面が低くても説明が切れないよう、上側だけ縦に動く。 */
@Composable
private fun Page(
    title: String,
    body: String,
    primary: String,
    onPrimary: () -> Unit,
    secondary: String? = null,
    onSecondary: () -> Unit = {},
    hero: (@Composable ColumnScope.() -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit = {},
) {
    val colors = RinowaTheme.colors
    val type = RinowaTheme.type
    val haptics = LocalRinowaHaptics.current

    Column(Modifier.fillMaxSize()) {
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
            Spacer(Modifier.height(48.dp))
            hero?.invoke(this)
            Text(
                text = title,
                style = type.screenTitle.copy(fontSize = 28.sp, lineHeight = 38.sp),
                color = colors.textPrimary,
                textAlign = if (hero != null) TextAlign.Center else TextAlign.Start,
                modifier = Modifier.fillMaxWidth(),
            )
            Spacer(Modifier.height(16.dp))
            Text(
                text = body,
                style = type.messageBody.copy(lineHeight = 26.sp),
                color = colors.textSecondary,
                textAlign = if (hero != null) TextAlign.Center else TextAlign.Start,
                modifier = Modifier.fillMaxWidth(),
            )
            Spacer(Modifier.height(28.dp))
            content()
        }
        Spacer(Modifier.height(12.dp))
        SetupButton(label = primary) {
            haptics.perform(HapticToken.SoftConfirm)
            onPrimary()
        }
        if (secondary != null) {
            Spacer(Modifier.height(4.dp))
            Box(
                modifier =
                    Modifier.fillMaxWidth()
                        .height(48.dp)
                        .clickable {
                            haptics.perform(HapticToken.Navigation)
                            onSecondary()
                        },
                contentAlignment = Alignment.Center,
            ) {
                Text(text = secondary, style = type.label, color = colors.textSecondary)
            }
        } else {
            Spacer(Modifier.height(48.dp))
        }
        Spacer(Modifier.height(16.dp))
    }
}

@Composable
private fun SetupButton(label: String, onClick: () -> Unit) {
    val colors = RinowaTheme.colors
    val type = RinowaTheme.type
    Box(
        modifier =
            Modifier.fillMaxWidth()
                .height(56.dp)
                .clip(RoundedCornerShape(18.dp))
                // 不透明の塗り。半透明を影の上に置くと影の形が透けるため。
                .background(colors.accent)
                .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Text(text = label, style = type.label.copy(fontWeight = FontWeight.SemiBold), color = colors.onAccent)
    }
}

@Composable
private fun NotificationPage(onNext: () -> Unit) {
    val colors = RinowaTheme.colors
    val type = RinowaTheme.type
    val context = LocalContext.current
    var granted by remember { mutableStateOf(notificationsGranted(context)) }
    // 許可の画面は、許可でも拒否でも閉じる。どちらの答えでも、次のページへ進む。
    val launcher =
        androidx.activity.compose.rememberLauncherForActivityResult(
            androidx.activity.result.contract.ActivityResultContracts.RequestPermission()
        ) { answer ->
            granted = answer
            onNext()
        }

    Page(
        title = stringResource(R.string.setup_notify_title),
        body = stringResource(R.string.setup_notify_body),
        primary =
            if (granted) stringResource(R.string.setup_next) else stringResource(R.string.setup_notify_allow),
        onPrimary = {
            if (granted) onNext()
            else launcher.launch(android.Manifest.permission.POST_NOTIFICATIONS)
        },
        secondary = if (granted) null else stringResource(R.string.setup_later),
        onSecondary = onNext,
    ) {
        Text(
            text =
                if (granted) stringResource(R.string.setup_notify_on)
                else stringResource(R.string.setup_notify_note),
            style = type.labelSmall,
            color = if (granted) colors.success else colors.textTertiary,
        )
    }
}

private fun notificationsGranted(context: android.content.Context): Boolean =
    android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.TIRAMISU ||
        androidx.core.content.ContextCompat.checkSelfPermission(
            context,
            android.Manifest.permission.POST_NOTIFICATIONS,
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED

@Composable
private fun BackupPage(onOpenBackup: () -> Unit, onLater: () -> Unit) {
    Page(
        title = stringResource(R.string.backup_prompt_title),
        body = stringResource(R.string.backup_prompt_body),
        primary = stringResource(R.string.backup_prompt_set_up),
        onPrimary = onOpenBackup,
        secondary = stringResource(R.string.backup_prompt_later),
        onSecondary = onLater,
    )
}

@Composable
private fun UpdatePage(onNext: () -> Unit) {
    val colors = RinowaTheme.colors
    val type = RinowaTheme.type
    val haptics = LocalRinowaHaptics.current
    val context = LocalContext.current
    val store = remember { UpdateStore(context) }
    val updater = remember { AppUpdater(context, store) }

    var automatic by remember { mutableStateOf(store.preferences().automatic) }
    var canInstall by remember { mutableStateOf(updater.canInstall()) }
    // 許可の画面へ出したあとで戻ってきて許可されていたら、押さなくても次へ進む。
    var asked by remember { mutableStateOf(false) }

    val lifecycle = LocalLifecycleOwner.current.lifecycle
    androidx.compose.runtime.DisposableEffect(lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) canInstall = updater.canInstall()
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    LaunchedEffect(asked, canInstall) { if (asked && canInstall) onNext() }

    val needsAllow = automatic && !canInstall
    Page(
        title = stringResource(R.string.setup_update_title),
        body = stringResource(R.string.setup_update_body),
        primary =
            if (needsAllow) stringResource(R.string.setup_update_allow) else stringResource(R.string.setup_next),
        onPrimary = {
            if (needsAllow) {
                asked = true
                // 他のアプリの APK を入れる許可。システムの設定で、このアプリに許可してもらう。
                context.startActivity(
                    Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                )
            } else {
                onNext()
            }
        },
        secondary = if (needsAllow) stringResource(R.string.setup_later) else null,
        onSecondary = onNext,
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier =
                Modifier.fillMaxWidth()
                    .clip(RoundedCornerShape(16.dp))
                    .background(colors.surfaceRaised)
                    .clickable {
                        haptics.perform(HapticToken.SoftConfirm)
                        automatic = !automatic
                        store.setAutomatic(automatic)
                    }
                    .padding(horizontal = 18.dp, vertical = 16.dp),
        ) {
            Column(Modifier.weight(1f)) {
                Text(
                    text = stringResource(R.string.setup_update_auto),
                    style = type.label.copy(fontWeight = FontWeight.Medium),
                    color = colors.textPrimary,
                )
                Spacer(Modifier.height(3.dp))
                Text(
                    text = stringResource(R.string.setup_update_auto_note),
                    style = type.labelSmall,
                    color = colors.textSecondary,
                )
            }
            Spacer(Modifier.width(14.dp))
            Switch(on = automatic)
        }
        Spacer(Modifier.height(14.dp))
        Text(
            text =
                when {
                    !automatic -> stringResource(R.string.setup_update_off)
                    canInstall -> stringResource(R.string.setup_update_allowed)
                    else -> stringResource(R.string.setup_update_missing)
                },
            style = type.labelSmall,
            color = if (automatic && canInstall) colors.success else colors.textTertiary,
        )
    }
}

@Composable
private fun DonePage(onStart: () -> Unit) {
    val colors = RinowaTheme.colors
    Page(
        title = stringResource(R.string.setup_done_title),
        body = stringResource(R.string.setup_done_body),
        primary = stringResource(R.string.setup_done_start),
        onPrimary = onStart,
        hero = {
            Box(
                modifier =
                    Modifier.align(Alignment.CenterHorizontally)
                        .size(112.dp)
                        .clip(CircleShape)
                        .background(colors.accentSoft),
                contentAlignment = Alignment.Center,
            ) {
                Text(text = "✓", fontSize = 52.sp, color = colors.accent)
            }
            Spacer(Modifier.height(32.dp))
        },
    )
}
