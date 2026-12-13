package blog.nextlab.echo.ui.auth

import android.content.SharedPreferences
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import blog.nextlab.echo.R
import blog.nextlab.echo.core.designsystem.RinowaTheme
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.withLock

enum class Appearance(val label: String) {
    Light("標準（明るい配色）"),
    Dark("ダーク"),
    System("システム"),
}

enum class ChatBlurMode(val label: String) {
    Auto("自動（端末の動作に合わせる）"),
    Always("常にぼかす"),
    Light("軽量（スクロール中は簡略化）"),
}

private object AppearanceWrites {
    val mutex = kotlinx.coroutines.sync.Mutex()
}

@Composable
private fun <T : Enum<T>> rememberAppearancePreference(
    key: String,
    values: List<T>,
    fallback: T,
): Pair<T, (T) -> Unit> {
    val context = LocalContext.current
    // rename-ok: 表示設定は0.22.0で導入され、旧ファイルは存在しない。
    val prefs = remember(context) { context.getSharedPreferences("rinowa_appearance", 0) }
    fun read() = values.firstOrNull { it.name == prefs.getString(key, null) } ?: fallback
    var mode by remember(prefs, key) { mutableStateOf(read()) }
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    DisposableEffect(prefs, key) {
        val listener = SharedPreferences.OnSharedPreferenceChangeListener { _, changed ->
            if (changed == key) mode = read()
        }
        prefs.registerOnSharedPreferenceChangeListener(listener)
        onDispose { prefs.unregisterOnSharedPreferenceChangeListener(listener) }
    }
    return mode to
        { selected ->
            mode = selected
            scope.launch {
                AppearanceWrites.mutex.withLock {
                    val previous = read()
                    val saved =
                        kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                            prefs.edit().putString(key, selected.name).commit()
                        }
                    if (!saved) {
                        blog.nextlab.echo.crypto.CryptoProblems.record(
                            "appearance/save",
                            IllegalStateException("preferences_write_failed"),
                        )
                        kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                            prefs.edit().putString(key, previous.name).commit()
                        }
                        mode = previous
                    }
                }
            }
        }
}

@Composable
fun rememberChatBlurMode() =
    rememberAppearancePreference("chatBlur", ChatBlurMode.entries, ChatBlurMode.Auto)

/** サインイン前にも使う端末設定。アカウント情報を含めない。 */
@Composable
fun rememberAppearance() =
    rememberAppearancePreference("mode", Appearance.entries, Appearance.Light)

@Composable
fun AppearanceSettings() {
    val (selected, select) = rememberAppearance()
    val (blur, selectBlur) = rememberChatBlurMode()
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) {
        Text(
            stringResource(R.string.appearance_title),
            style = RinowaTheme.type.label,
            color = RinowaTheme.colors.textPrimary,
        )
        Appearance.entries.forEach { mode ->
            TextButton(onClick = { select(mode) }, modifier = Modifier.fillMaxWidth()) {
                RadioButton(selected = selected == mode, onClick = null)
                Text(
                    mode.label,
                    modifier = Modifier.weight(1f),
                    color = RinowaTheme.colors.textPrimary,
                )
            }
        }
        Text(
            stringResource(R.string.chat_blur_title),
            style = RinowaTheme.type.label,
            color = RinowaTheme.colors.textPrimary,
        )
        ChatBlurMode.entries.forEach { mode ->
            TextButton(onClick = { selectBlur(mode) }, modifier = Modifier.fillMaxWidth()) {
                RadioButton(selected = blur == mode, onClick = null)
                Text(
                    mode.label,
                    modifier = Modifier.weight(1f),
                    color = RinowaTheme.colors.textPrimary,
                )
            }
        }
    }
}
