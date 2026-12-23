package net.rinowa.app.ui.security

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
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
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import net.rinowa.app.R
import net.rinowa.app.core.designsystem.RinowaTheme
import net.rinowa.app.crypto.CodeCheck
import net.rinowa.app.crypto.CodeFailure
import net.rinowa.app.crypto.CryptoEngine
import net.rinowa.app.crypto.DeviceTrust
import net.rinowa.app.crypto.DeviceVerificationException
import net.rinowa.app.ui.auth.NoticeBanner
import net.rinowa.app.ui.auth.PrimaryButton
import net.rinowa.app.ui.auth.PrimaryButtonLabel
import net.rinowa.app.ui.auth.QuietButton
import net.rinowa.app.ui.auth.QuietButtonLabel
import net.rinowa.app.ui.auth.RinowaField
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private fun failureText(reason: CodeFailure) =
    when (reason) {
        CodeFailure.Wrong -> "コードが違います。もう一度確認してください。"
        CodeFailure.Expired -> "コードの期限が切れました。もう一度送ってください。"
        CodeFailure.Locked -> "間違いが続いたため、このコードは無効になりました。もう一度送ってください。"
        CodeFailure.None -> "先にコードを送ってください。"
    }

private fun failureText(failure: Exception) =
    when ((failure as? DeviceVerificationException)?.status) {
        429 -> "続けて送りすぎました。しばらくしてからお試しください。"
        409 -> "登録されているメールアドレスがありません。"
        503 -> "いまコードを送れません。しばらくしてからお試しください。"
        else -> "接続できませんでした。もう一度お試しください。"
    }

/**
 * 新しい端末でログインするときの確認。
 *
 * 登録メールに届く6桁のコードを入力するまで、アプリには入れない。すでに使っている端末には出ない。 ログアウトはいつでもできる。
 */
@Composable
internal fun DeviceVerificationScreen(
    engine: CryptoEngine,
    onTrusted: () -> Unit,
    onSignOut: () -> Unit,
    /** 使用中の端末が、設定の中で確認し直すとき。[onSignOut] は「やめる」になる。 */
    again: Boolean = false,
) {
    val colors = RinowaTheme.colors
    val type = RinowaTheme.type
    val keyboard = LocalSoftwareKeyboardController.current
    val scope = rememberCoroutineScope()
    val trust by engine.trust.collectAsStateWithLifecycle()
    var sent by remember(engine) { mutableStateOf(false) }
    var code by remember(engine) { mutableStateOf("") }
    // いま動いている操作。押したボタンだけに、処理中の印を出す。
    var running by remember(engine) { mutableStateOf<Running?>(null) }
    val busy = running != null
    var message by remember(engine) { mutableStateOf<String?>(null) }
    var wait by remember(engine) { mutableIntStateOf(0) }

    LaunchedEffect(wait) {
        if (wait > 0) {
            delay(1000)
            wait -= 1
        }
    }
    LaunchedEffect(trust) { if (!again && trust == DeviceTrust.Trusted) onTrusted() }

    fun retry() {
        running = Running.Retry
        message = null
        scope.launch {
            try {
                engine.ensureTrusted()
            } finally {
                running = null
            }
        }
    }

    fun send() {
        keyboard?.hide()
        running = Running.Send
        message = null
        scope.launch {
            try {
                wait = engine.sendDeviceCode()
                sent = true
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                message = failureText(failure)
            } finally {
                running = null
            }
        }
    }

    fun confirm() {
        keyboard?.hide()
        running = Running.Confirm
        message = null
        scope.launch {
            try {
                val result = engine.submitDeviceCode(code)
                if (result is CodeCheck.Rejected) {
                    message = failureText(result.reason)
                    if (result.reason != CodeFailure.Wrong) sent = false
                    code = ""
                } else if (again) onTrusted()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                message = failureText(failure)
            } finally {
                running = null
            }
        }
    }

    Column(
        modifier =
            Modifier.fillMaxSize()
                .background(colors.background)
                .statusBarsPadding()
                .imePadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 24.dp)
    ) {
        Spacer(Modifier.height(48.dp))
        Text(
            stringResource(
                if (again) R.string.device_verification_again_title
                else R.string.device_verification_title
            ),
            style = type.listName,
            color = colors.textPrimary,
        )
        Spacer(Modifier.height(12.dp))

        when {
            trust == DeviceTrust.Failed -> {
                Text(
                    stringResource(R.string.device_verification_unreachable),
                    style = type.listPreview,
                    color = colors.textSecondary,
                )
                Spacer(Modifier.height(24.dp))
                PrimaryButton(enabled = !busy, onClick = ::retry, busy = running == Running.Retry) { color ->
                    PrimaryButtonLabel(if (running == Running.Retry) "接続しています" else "もう一度試す", color)
                }
            }
            !sent -> {
                Text(
                    stringResource(
                        if (again) R.string.device_verification_again_intro
                        else R.string.device_verification_intro
                    ),
                    style = type.listPreview,
                    color = colors.textSecondary,
                )
                Spacer(Modifier.height(24.dp))
                PrimaryButton(enabled = !busy, onClick = ::send, busy = running == Running.Send) { color ->
                    PrimaryButtonLabel(if (running == Running.Send) "送っています" else "認証コードをメールで送る", color)
                }
            }
            else -> {
                Text(
                    stringResource(R.string.device_verification_code_sent),
                    style = type.listPreview,
                    color = colors.textSecondary,
                )
                Spacer(Modifier.height(20.dp))
                RinowaField(
                    value = code,
                    onValueChange = { value -> code = value.filter(Char::isDigit).take(6) },
                    placeholder = stringResource(R.string.device_verification_code_label),
                    enabled = !busy,
                    keyboardOptions =
                        KeyboardOptions(
                            keyboardType = KeyboardType.NumberPassword,
                            imeAction = ImeAction.Done,
                        ),
                    keyboardActions = KeyboardActions(onDone = { keyboard?.hide() }),
                )
                Spacer(Modifier.height(20.dp))
                PrimaryButton(enabled = !busy && code.length == 6, onClick = ::confirm, busy = running == Running.Confirm) { color ->
                    PrimaryButtonLabel(if (running == Running.Confirm) "確認しています" else if (again) "確認する" else "確認してログイン", color)
                }
                Spacer(Modifier.height(4.dp))
                Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                    QuietButton(enabled = !busy && wait == 0, onClick = ::send, busy = running == Running.Send) { color ->
                        QuietButtonLabel(
                            if (wait > 0) "コードを再送する（${wait}秒後）" else "コードを再送する",
                            color,
                        )
                    }
                }
            }
        }

        if (message != null) {
            Spacer(Modifier.height(14.dp))
            NoticeBanner(text = message, isError = true)
        }

        Spacer(Modifier.height(16.dp))
        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
            QuietButton(enabled = !busy, onClick = onSignOut) { color ->
                QuietButtonLabel(if (again) "やめる" else "ログアウト", color)
            }
        }
        Spacer(Modifier.height(24.dp))
        Spacer(Modifier.navigationBarsPadding())
    }
}

private enum class Running {
    Retry,
    Send,
    Confirm,
}
