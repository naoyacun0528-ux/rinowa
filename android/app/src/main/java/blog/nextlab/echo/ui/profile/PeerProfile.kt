package blog.nextlab.echo.ui.profile

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import blog.nextlab.echo.R
import blog.nextlab.echo.core.designsystem.RinowaTheme
import blog.nextlab.echo.core.model.UserProfile
import blog.nextlab.echo.ui.common.Avatar
import blog.nextlab.echo.ui.common.ScreenHeader

@Composable
fun PeerProfile(
    profile: UserProfile?,
    fallbackName: String,
    photo: ImageBitmap?,
    onBack: () -> Unit,
    onSafety: (() -> Unit)? = null,
) {
    Dialog(
        onDismissRequest = onBack,
        properties =
            DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        val colors = RinowaTheme.colors
        Column(
            Modifier.fillMaxSize()
                .background(colors.background)
                .statusBarsPadding()
                .navigationBarsPadding()
        ) {
            ScreenHeader(title = stringResource(R.string.peer_profile_title), onBack = onBack)
            Column(
                Modifier.fillMaxWidth().padding(24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Avatar(
                    title = profile?.displayName ?: fallbackName,
                    seed = profile?.avatarSeed ?: fallbackName.hashCode(),
                    size = 112.dp,
                    photo = photo,
                )
                Spacer(Modifier.height(20.dp))
                Text(
                    profile?.displayName ?: fallbackName,
                    style = RinowaTheme.type.screenTitle,
                    color = colors.textPrimary,
                )
                profile
                    ?.statusMessage
                    ?.takeIf { it.isNotBlank() }
                    ?.let {
                        Spacer(Modifier.height(16.dp))
                        Text(it, color = colors.textSecondary)
                    }
                if (onSafety != null) {
                    Spacer(Modifier.height(32.dp))
                    Text(
                        stringResource(R.string.peer_profile_verify_encryption),
                        color = colors.accent,
                        modifier = Modifier.clickable(onClick = onSafety).padding(16.dp),
                    )
                }
            }
        }
    }
}
