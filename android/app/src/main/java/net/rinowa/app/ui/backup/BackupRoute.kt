package net.rinowa.app.ui.backup

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import net.rinowa.app.backup.BackupRepository
import net.rinowa.app.backup.DriveAuthorization
import net.rinowa.app.core.model.UserId
import kotlinx.coroutines.launch

/**
 * バックアップ画面と、2つのボタンの裏側。
 *
 * 同意画面をここから出すのは、`drive.appdata` の許可を求めるのにダイアログが要り、 ダイアログには activity が要るから。下のリポジトリは activity を知らない
 * （トークンを求め、無ければ失敗する）ようにしてある。画面を出せる唯一の場所が 答えも受け取る。
 *
 * 断られたら裏で再試行しない。許可のダイアログを断った人は意思表示をしていて、 見ていない隙にもう一度聞くのはその扱い方ではない。
 */
@Composable
internal fun BackupRoute(
    backup: BackupRepository?,
    me: UserId?,
    /** 保存と復元の本体。画面を離れても最後まで進める。 */
    background: kotlinx.coroutines.CoroutineScope?,
    onBack: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val work = background ?: scope
    val context = LocalContext.current
    val automatic =
        remember(context) { net.rinowa.app.backup.AutomaticBackup(context.applicationContext) }
    var automaticEnabled by remember(me) { mutableStateOf(me?.let(automatic::enabled) == true) }
    var automaticStopped by remember(me) { mutableStateOf(me?.let(automatic::stopped) == true) }
    var state by remember { mutableStateOf(BackupUiState(busy = true)) }
    var destinationEmail by remember(me) { mutableStateOf<String?>(null) }

    val consent =
        rememberLauncherForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) {
            result ->
            if (result.resultCode == android.app.Activity.RESULT_OK) {
                state = BackupUiState(busy = true, hasBackup = state.hasBackup)
                scope.launch {
                    when (val outcome = DriveAuthorization(context).complete(result.data)) {
                        is DriveAuthorization.Outcome.Granted -> {
                            destinationEmail = outcome.email
                            val existing = backup?.available()
                            state =
                                if (existing?.isSuccess == true)
                                    BackupUiState(
                                        connected = true,
                                        hasBackup = existing.getOrThrow().isNotEmpty(),
                                    )
                                else
                                    BackupUiState(
                                        connected = true,
                                        hasBackup = state.hasBackup,
                                        failed = true,
                                        message = "バックアップの一覧を取得できませんでした。もう一度お試しください。",
                                    )
                        }
                        is DriveAuthorization.Outcome.Failed ->
                            state =
                                BackupUiState(
                                    hasBackup = state.hasBackup,
                                    message = outcome.message,
                                    failed = true,
                                )
                        else -> state = BackupUiState(hasBackup = state.hasBackup)
                    }
                }
            } else {
                state =
                    BackupUiState(
                        hasBackup = state.hasBackup,
                        message = "許可されなかったので、バックアップはできません。",
                        failed = true,
                    )
            }
        }

    /** 許可を確かめ、要るなら同意画面を出す。**画面を出すのは押されたときだけ。** */
    suspend fun connect(interactive: Boolean) {
        val authorization = DriveAuthorization(context)
        when (val outcome = authorization.authorize()) {
            is DriveAuthorization.Outcome.Granted -> {
                destinationEmail = outcome.email
                state = BackupUiState(connected = true, hasBackup = state.hasBackup)
            }

            is DriveAuthorization.Outcome.NeedsConsent ->
                if (interactive) {
                    consent.launch(
                        androidx.activity.result.IntentSenderRequest.Builder(
                                outcome.intent.intentSender
                            )
                            .build()
                    )
                } else {
                    // 開いただけの人にダイアログは出さない。押されるまで待つ。
                    state = BackupUiState(hasBackup = state.hasBackup)
                }

            is DriveAuthorization.Outcome.Failed ->
                state =
                    BackupUiState(
                        hasBackup = state.hasBackup,
                        message = if (interactive) outcome.message else null,
                        failed = interactive,
                    )
        }
    }

    // 開いた時点で、置き場所と控えの有無を静かに1回だけ確かめる。
    // 何も預けていないアカウントに「復元」と出しても、何も差し出していない。
    LaunchedEffect(backup, me) {
        if (backup == null || me == null) {
            state = BackupUiState()
            return@LaunchedEffect
        }
        destinationEmail =
            runCatching { DriveAuthorization(context).destinationEmail() }
                .onFailure {
                    net.rinowa.app.crypto.CryptoProblems.record("backup/destination", it)
                }
                .getOrNull()
        val existing = backup.available()
        state =
            if (existing.isSuccess)
                BackupUiState(busy = true, hasBackup = existing.getOrThrow().isNotEmpty())
            else
                BackupUiState(
                    hasBackup = state.hasBackup,
                    failed = true,
                    message = "バックアップの一覧を取得できませんでした。接続を確認してください。",
                )
        connect(interactive = false)
        if (existing.isFailure)
            state = state.copy(failed = true, message = "バックアップの一覧を取得できませんでした。接続を確認してください。")
    }

    /** 失敗を、同意の要求か、人が読める1文かに変える。 */
    suspend fun handle(failure: Throwable) {
        val authorization = DriveAuthorization(context)
        when (val outcome = authorization.authorize()) {
            is DriveAuthorization.Outcome.NeedsConsent -> {
                consent.launch(
                    androidx.activity.result.IntentSenderRequest.Builder(
                            outcome.intent.intentSender
                        )
                        .build()
                )
                state = BackupUiState(hasBackup = state.hasBackup)
            }

            else -> {
                state =
                    BackupUiState(
                        connected = state.connected,
                        hasBackup = state.hasBackup,
                        message = failure.message ?: "うまくいきませんでした",
                        failed = true,
                    )
            }
        }
    }

    BackupScreen(
        state = state,
        destinationEmail = destinationEmail,
        automaticEnabled = automaticEnabled,
        automaticStopped = automaticStopped,
        onDisableAutomatic = {
            me?.let(automatic::stop)
            automaticEnabled = false
            automaticStopped = true
        },
        onResumeAutomatic = {
            me?.let(automatic::resume)
            automaticStopped = false
        },
        onConnectDrive = {
            state = BackupUiState(hasBackup = state.hasBackup, busy = true)
            scope.launch { connect(interactive = true) }
        },
        onBackUp = { secret ->
            val owner = me ?: return@BackupScreen
            val repository = backup ?: return@BackupScreen
            // 手動保存は自動保存のオン・オフと独立。新しいファイルへ書き、旧形式は整理しない。
            state = BackupUiState(connected = true, hasBackup = state.hasBackup, busy = true)
            work.launch {
                repository
                    .backUp(owner, secret.toCharArray())
                    .fold(
                        onSuccess = { summary ->
                            // 利用者が自動を止めていれば、手動の保存で勝手に戻さない。
                            if (!automatic.stopped(owner)) {
                                automatic.enable(owner, secret)
                                automatic.markSaved(owner)
                                automaticEnabled = true
                            }
                            state =
                                BackupUiState(
                                    connected = true,
                                    hasBackup = true,
                                    message =
                                        "" +
                                            summary.messages +
                                            "件を保存しました（" +
                                            (summary.bytes / 1024) +
                                            " KB）。" +
                                            (if (summary.skipped > 0)
                                                "この端末で読めない " + summary.skipped + " 件は入れていません。"
                                            else ""),
                                )
                        },
                        onFailure = { handle(it) },
                    )
            }
        },
        onRestore = { secret ->
            val repository = backup ?: return@BackupScreen
            state = BackupUiState(connected = true, hasBackup = true, busy = true)
            work.launch {
                val available = repository.available()
                if (available.isFailure) {
                    handle(available.exceptionOrNull()!!)
                    return@launch
                }
                val newest = available.getOrThrow().firstOrNull()
                if (newest == null) {
                    state =
                        BackupUiState(
                            connected = true,
                            message = "ドライブにバックアップがありません。",
                            failed = true,
                        )
                    return@launch
                }
                repository
                    .restore(newest, secret.toCharArray())
                    .fold(
                        onSuccess = { count ->
                            me?.let { owner ->
                                if (
                                    net.rinowa.app.backup.BackupPassword.valid(secret) &&
                                        !automatic.stopped(owner)
                                ) {
                                    automatic.enable(owner, secret)
                                    automaticEnabled = true
                                }
                            }
                            state =
                                BackupUiState(
                                    connected = true,
                                    hasBackup = true,
                                    message = "" + count + "件を復元しました。開けなかったメッセージが読めるようになります。",
                                )
                        },
                        onFailure = { handle(it) },
                    )
            }
        },
        onBack = onBack,
    )
}
