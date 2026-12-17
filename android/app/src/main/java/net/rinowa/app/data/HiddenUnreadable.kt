package net.rinowa.app.data

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import net.rinowa.app.core.model.Message
import net.rinowa.app.core.model.MessageContent
import net.rinowa.app.core.model.UserId

/**
 * 「読めないメッセージを消す」を押した時刻を、アカウントごとに覚える。
 *
 * これより前の、復号できていない行は出さない。サーバーからも端末からも削除しない。読めないのはこの端末に鍵が無いからで、
 * ほかの端末では読めているし、あとで鍵が届けばここでも読めるから。
 */
object HiddenUnreadable {
    const val PREFERENCES = "rinowa_hidden_unreadable"

    private val flows = HashMap<String, MutableStateFlow<Long>>()

    @Synchronized
    private fun flow(context: Context, owner: UserId) =
        flows.getOrPut(owner.value) {
            MutableStateFlow(
                context.applicationContext
                    .getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
                    .getLong(owner.value, 0L)
            )
        }

    fun before(context: Context, owner: UserId): StateFlow<Long> = flow(context, owner)

    fun hide(context: Context, owner: UserId, shown: List<Message>, now: Long = System.currentTimeMillis()) {
        val before = cutoff(shown, now)
        context.applicationContext
            .getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
            .edit()
            .putLong(owner.value, before)
            .apply()
        flow(context, owner).value = before
    }

    /** 端末の時計が遅れていても、いま見えている読めない行は必ず含める。 */
    internal fun cutoff(shown: List<Message>, now: Long): Long =
        shown.fold(now) { at, message ->
            if (message.content is MessageContent.Locked) maxOf(at, message.timestampMs + 1) else at
        }

    fun visible(messages: List<Message>, before: Long): List<Message> =
        if (before <= 0L) messages
        else messages.filterNot { it.content is MessageContent.Locked && it.timestampMs < before }
}
