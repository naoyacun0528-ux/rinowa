package net.rinowa.app.ui.update

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import net.rinowa.app.BuildConfig
import net.rinowa.app.R
import net.rinowa.app.core.designsystem.RinowaDimens
import net.rinowa.app.core.designsystem.RinowaTheme
import net.rinowa.app.core.designsystem.glassFace
import net.rinowa.app.update.UpdatePolicy
import net.rinowa.app.update.UpdateStore

/** 新しい版があるときだけ、一覧の上に出る1行。押すと更新の画面を開く。 */
@Composable
fun UpdateBar(onOpen: () -> Unit) {
    if (!BuildConfig.IN_APP_UPDATE) return
    val context = LocalContext.current
    val store = remember { UpdateStore(context) }
    fun read() = store.available()?.takeIf { UpdatePolicy.isNewer(it, BuildConfig.VERSION_CODE) }
    var available by remember { mutableStateOf(read()) }
    DisposableEffect(store) {
        val stop = store.onAvailableChanged { available = read() }
        onDispose { stop() }
    }
    val manifest = available ?: return
    val colors = RinowaTheme.colors
    val type = RinowaTheme.type
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier =
            Modifier.fillMaxWidth()
                .padding(horizontal = RinowaDimens.glassCardMargin, vertical = 6.dp)
                .glassFace(shape = RoundedCornerShape(16.dp), elevation = 2.dp)
                .clickable(onClick = onOpen)
                .padding(horizontal = 18.dp, vertical = 14.dp),
    ) {
        Text(
            text = stringResource(R.string.update_available_title, manifest.versionName),
            style = type.label,
            color = colors.textPrimary,
            modifier = Modifier.weight(1f),
        )
        Text(
            text = stringResource(R.string.update_bar_action),
            style = type.label.copy(fontWeight = FontWeight.Medium),
            color = colors.accent,
        )
    }
}
