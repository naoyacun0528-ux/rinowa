package net.rinowa.app.ui.security

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import net.rinowa.app.R
import net.rinowa.app.core.designsystem.RinowaTheme
import net.rinowa.app.ui.auth.PrimaryButton
import net.rinowa.app.ui.auth.PrimaryButtonLabel
import net.rinowa.app.ui.auth.QuietButton
import net.rinowa.app.ui.auth.QuietButtonLabel

/**
 * 端末が確認済みかをサーバーに聞いている間の画面。
 *
 * ふつうは1秒もかからないので、すぐには何も書かない（文字が一瞬だけ光る）。長引いたときだけ、 やり直しとログアウトを出す。行き止まりにしないため。
 */
@Composable
internal fun DeviceCheckingScreen(onRetry: () -> Unit, onSignOut: () -> Unit) {
    val colors = RinowaTheme.colors
    val type = RinowaTheme.type
    var attempt by remember { mutableIntStateOf(0) }
    var showText by remember { mutableStateOf(false) }
    var slow by remember { mutableStateOf(false) }
    LaunchedEffect(attempt) {
        slow = false
        delay(800)
        showText = true
        delay(11_200)
        slow = true
    }

    Column(
        modifier = Modifier.fillMaxSize().background(colors.background).padding(horizontal = 24.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        if (showText) {
            if (!slow) {
                net.rinowa.app.ui.auth.BusySpinner(colors.accent, size = 24.dp)
                Spacer(Modifier.height(16.dp))
            }
            Text(
                stringResource(
                    if (slow) R.string.device_checking_slow else R.string.device_checking
                ),
                style = type.listPreview,
                color = colors.textSecondary,
                textAlign = TextAlign.Center,
            )
        }
        if (slow) {
            Spacer(Modifier.height(24.dp))
            PrimaryButton(
                enabled = true,
                onClick = {
                    attempt += 1
                    onRetry()
                },
            ) { color ->
                PrimaryButtonLabel(stringResource(R.string.device_checking_retry), color)
            }
            Spacer(Modifier.height(8.dp))
            QuietButton(enabled = true, onClick = onSignOut) { color ->
                QuietButtonLabel(stringResource(R.string.device_checking_sign_out), color)
            }
        }
    }
}
