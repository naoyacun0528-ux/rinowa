package blog.nextlab.echo.ui.chat

import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import blog.nextlab.echo.R

internal enum class ViewerIcon {
    Delete,
    Share,
    Save,
    Back,
}

/** 標準のアイコンを表示画面のグラデーションの上に置く。押せる範囲は広めにする。 */
@Composable
internal fun ViewerAction(
    label: String,
    icon: ViewerIcon,
    tint: Color = Color.White,
    onClick: () -> Unit,
) {
    val drawable =
        when (icon) {
            ViewerIcon.Delete -> R.drawable.ic_viewer_delete
            ViewerIcon.Share -> R.drawable.ic_viewer_share
            ViewerIcon.Save -> R.drawable.ic_viewer_save
            ViewerIcon.Back -> R.drawable.ic_viewer_back
        }
    Box(
        contentAlignment = Alignment.Center,
        modifier =
            Modifier.size(52.dp)
                .clip(CircleShape)
                .clickable(
                    role = Role.Button,
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null,
                    onClick = onClick,
                ),
    ) {
        Icon(
            painter = painterResource(drawable),
            contentDescription = label,
            tint = tint,
            modifier = Modifier.size(26.dp),
        )
    }
}
