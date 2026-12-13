package blog.nextlab.echo.ui.chat

import android.app.ActivityManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.FrameMetrics
import android.view.Window
import androidx.activity.compose.LocalActivity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import blog.nextlab.echo.core.designsystem.backdropBlurSupported
import blog.nextlab.echo.ui.auth.ChatBlurMode
import blog.nextlab.echo.ui.auth.rememberChatBlurMode

/** 描画の時間はこの会話の間だけメモリに置く。記録も送信もしない。 */
@Composable
internal fun rememberSimplifyChatBlur(scrolling: Boolean): Boolean {
    val (mode, _) = rememberChatBlurMode()
    val context = LocalContext.current
    val window = LocalActivity.current?.window
    val lowRam =
        remember(context) {
            context.getSystemService(ActivityManager::class.java)?.isLowRamDevice == true
        }
    var limited by remember(window) { mutableStateOf(false) }
    val budget = remember(window) { ScrollFrameBudget() }
    DisposableEffect(window, mode, scrolling, limited) {
        if (
            Build.VERSION.SDK_INT >= 31 &&
                window != null &&
                scrolling &&
                mode == ChatBlurMode.Auto &&
                !lowRam &&
                !limited
        ) {
            val listener = Window.OnFrameMetricsAvailableListener { _, metrics, _ ->
                if (
                    metrics.getMetric(FrameMetrics.FIRST_DRAW_FRAME) != 1L &&
                        budget.record(
                            metrics.getMetric(FrameMetrics.TOTAL_DURATION),
                            metrics.getMetric(FrameMetrics.DEADLINE),
                        )
                )
                    limited = true
            }
            window.addOnFrameMetricsAvailableListener(listener, Handler(Looper.getMainLooper()))
            onDispose { window.removeOnFrameMetricsAvailableListener(listener) }
        } else onDispose {}
    }
    return !backdropBlurSupported ||
        scrolling &&
            when (mode) {
                ChatBlurMode.Always -> false
                ChatBlurMode.Light -> true
                ChatBlurMode.Auto -> lowRam || limited
            }
}
