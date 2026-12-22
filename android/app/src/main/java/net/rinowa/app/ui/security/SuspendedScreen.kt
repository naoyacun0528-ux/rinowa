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
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.google.firebase.firestore.FirebaseFirestore
import net.rinowa.app.R
import net.rinowa.app.core.designsystem.RinowaTheme
import net.rinowa.app.core.model.UserId
import net.rinowa.app.ui.auth.QuietButton
import net.rinowa.app.ui.auth.QuietButtonLabel

/**
 * 運営がこのアカウントを止めているか。
 *
 * 一度止まったら、ログアウトするまで true のままにする。止まっているあいだに切れた監視は、 解除されても自分では戻らないため。
 */
@Composable
internal fun rememberSuspended(owner: UserId): Boolean {
    var suspended by remember(owner) { mutableStateOf(false) }
    DisposableEffect(owner) {
        val registration =
            FirebaseFirestore.getInstance()
                .collection("suspended")
                .document(owner.value)
                .addSnapshotListener(
                    com.google.firebase.firestore.MetadataChanges.INCLUDE
                ) { snapshot, error ->
                    if (error != null)
                        net.rinowa.app.crypto.CryptoProblems.record("account/suspension", error)
                    // 端末に残った古い「停止中」は、いまの状態とは限らない。信じると、解除されても入れない。
                    else if (snapshot?.metadata?.isFromCache == false && snapshot.exists())
                        suspended = true
                }
        onDispose { registration.remove() }
    }
    return suspended
}

@Composable
internal fun SuspendedScreen(onSignOut: () -> Unit) {
    val colors = RinowaTheme.colors
    val type = RinowaTheme.type
    Column(
        modifier = Modifier.fillMaxSize().background(colors.background).padding(horizontal = 24.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            stringResource(R.string.suspended_message),
            style = type.listPreview,
            color = colors.textSecondary,
            textAlign = TextAlign.Center,
        )
        Spacer(Modifier.height(24.dp))
        QuietButton(enabled = true, onClick = onSignOut) { color ->
            QuietButtonLabel(stringResource(R.string.device_checking_sign_out), color)
        }
    }
}
