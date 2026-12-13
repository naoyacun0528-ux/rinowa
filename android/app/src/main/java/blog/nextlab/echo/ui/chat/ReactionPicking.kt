package blog.nextlab.echo.ui.chat

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import blog.nextlab.echo.core.analytics.Analytics
import blog.nextlab.echo.core.analytics.AnalyticsEvent
import blog.nextlab.echo.core.analytics.ConversationType
import blog.nextlab.echo.core.haptics.HapticToken
import blog.nextlab.echo.core.haptics.RinowaHaptics
import blog.nextlab.echo.core.model.Message
import blog.nextlab.echo.core.model.MessageId

/**
 * 吹き出しの長押しで出すリアクションの選択列。開く・指を滑らせて選ぶ・閉じるまでを受け持つ。
 *
 * 画面に出すのは [state] だけ。ほかの値（開いた時刻、指を置いた場所など）は操作の途中でしか使わないので、
 * 再描画のきっかけにしない。
 */
@Stable
internal class ReactionPicking(
    private val bubbleBounds: Map<MessageId, Rect>,
    private val haptics: RinowaHaptics,
    private val analytics: Analytics,
    private val conversationType: ConversationType,
    private val react: (MessageId, Int) -> Unit,
) {
    var state by mutableStateOf<ReactionPickerState?>(null)
        private set

    private var hoveredIndices = setOf<Int>()
    private var openedAt = 0L

    // 長押しが落ちた場所と、そこから意図といえる距離だけ動いたか。指は選択列の真下の
    // 吹き出しの上にあるので、近さだけで判定すると出た瞬間に選ばれてしまう。
    // 意図は「押した場所」ではなく「動き」で表す。
    private var origin = Offset.Zero
    private var engaged = false

    fun close(committedIndex: Int) {
        val current = state ?: return
        val openMs = System.currentTimeMillis() - openedAt
        if (committedIndex >= 0) {
            haptics.perform(HapticToken.Reaction)
            // 一人1つと、押し直しで外す動作は ViewModel 側にある。同じ規則は
            // firestore.rules でも効いていて、自分のキー以外は触れない。
            react(current.messageId, committedIndex)
            analytics.log(AnalyticsEvent.ReactionSelected(committedIndex, openMs))
            analytics.log(AnalyticsEvent.ReactionAdded(committedIndex, conversationType))
        } else {
            analytics.log(AnalyticsEvent.ReactionPickerDismissed(openMs, hoveredIndices.size))
        }
        state = null
        hoveredIndices = emptySet()
    }

    /** @param local 指の位置（長押しのとき）。リアクションを押して開いたときは null で、 滑らせる指が無いので最初から選べる状態で出る。 */
    fun show(message: Message, local: Offset?, holdMs: Long?, geometry: PickerGeometry) {
        val bounds = bubbleBounds[message.id] ?: return
        haptics.perform(HapticToken.SoftConfirm)

        origin = local?.let { Offset(bounds.left + it.x, bounds.top + it.y) } ?: Offset.Zero
        engaged = false

        val left =
            ReactionPickerMetrics.leftPx(
                anchorCenterX = bounds.center.x,
                widthPx = geometry.pillWidthPx,
                screenWidthPx = geometry.screenWidthPx,
                marginPx = geometry.marginPx,
            )
        val above = bounds.top - geometry.pillHeightPx - geometry.gapPx
        // 上に余裕が無ければ吹き出しの下に出す。
        val top = if (above < geometry.topLimitPx) bounds.bottom + geometry.gapPx else above

        openedAt = System.currentTimeMillis()
        hoveredIndices = emptySet()
        state =
            ReactionPickerState(
                messageId = message.id,
                anchorBounds = bounds,
                pillLeftPx = left,
                pillTopPx = top,
                highlightedIndex = -1,
                alreadyReactedIndex = message.reactions.firstOrNull { it.mine }?.paletteIndex,
                latched = local == null,
            )
        holdMs?.let { analytics.log(AnalyticsEvent.MessageLongPressed(it)) }
        analytics.log(AnalyticsEvent.ReactionPickerOpened)
    }

    fun track(message: Message, local: Offset, geometry: PickerGeometry) {
        val current = state ?: return
        if (current.latched) return
        val bounds = bubbleBounds[message.id] ?: return
        val root = Offset(bounds.left + local.x, bounds.top + local.y)

        // 意図といえる距離を動くまで何も選ばない。置いたままの指（誰の指も少し震える）で
        // 選ばれてはいけない。
        if (!engaged) {
            if ((root - origin).getDistance() < geometry.engageSlopPx) return
            engaged = true
        }

        val index =
            ReactionPickerMetrics.indexFor(
                pointer = root,
                pillLeftPx = current.pillLeftPx,
                pillTopPx = current.pillTopPx,
                pillHeightPx = geometry.pillHeightPx,
                itemSizePx = geometry.itemSizePx,
                itemGapPx = geometry.itemGapPx,
                innerPaddingPx = geometry.innerPaddingPx,
                toleranceAbovePx = geometry.toleranceAbovePx,
                toleranceBelowPx = geometry.toleranceBelowPx,
            )
        if (index != current.highlightedIndex) {
            if (index >= 0) {
                // 弱く、間隔を空けて。指はまだ動いている。
                haptics.perform(HapticToken.Selection)
                hoveredIndices = hoveredIndices + index
            }
            state = current.copy(highlightedIndex = index)
        }
    }

    /** 指が離れた。リアクションの上なら確定、そうでなければ開いたままにして、押して 選べるようにする。離しただけで取り消さない — 押しながら滑らせるのは近道であって 必須ではない。 */
    fun release() {
        val current = state ?: return
        if (current.highlightedIndex >= 0) {
            close(current.highlightedIndex)
        } else {
            state = current.copy(latched = true)
        }
    }
}
