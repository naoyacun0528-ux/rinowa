package blog.nextlab.echo.ui.chat

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import blog.nextlab.echo.core.analytics.Analytics
import blog.nextlab.echo.core.analytics.AnalyticsEvent
import blog.nextlab.echo.core.haptics.HapticToken
import blog.nextlab.echo.core.haptics.RinowaHaptics

/**
 * 会話の下に出すスタンプの一覧が開いているか。開いていた時間と、どこまで見たかを計測に渡す。
 *
 * 計測に渡るのは時間と件数だけ。どのスタンプを見たかは渡さない。
 */
@Stable
internal class StickerPanelState(private val haptics: RinowaHaptics, private val analytics: Analytics) {
    var open by mutableStateOf(false)
        private set

    private var openedAt = 0L
    private var browsed = 0

    /** 一覧をどこまで横に送ったか。最も奥まで見た位置だけを覚える。 */
    fun browsed(index: Int) {
        browsed = maxOf(browsed, index)
    }

    fun toggle() {
        haptics.perform(HapticToken.SoftConfirm)
        if (open) close()
        else {
            open = true
            openedAt = System.currentTimeMillis()
            browsed = 0
            analytics.log(AnalyticsEvent.StickerPickerOpened)
        }
    }

    fun close() {
        if (open) dismissed(sent = false)
    }

    /** スタンプを送った。一覧は閉じる。 */
    fun sent() = dismissed(sent = true)

    private fun dismissed(sent: Boolean) {
        analytics.log(
            AnalyticsEvent.StickerPickerDismissed(
                openMs = System.currentTimeMillis() - openedAt,
                browsedCount = browsed,
                sentSticker = sent,
            )
        )
        open = false
    }
}
