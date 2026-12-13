package blog.nextlab.echo.data

import blog.nextlab.echo.core.model.ConversationId
import blog.nextlab.echo.core.model.Message
import blog.nextlab.echo.core.model.MessageContent
import blog.nextlab.echo.core.model.UserId

/** アカウントごとの、小さな「すぐ出す」ための控え。画像や動画の中身は置かない。 */
internal class WarmThreads {
    companion object {
        const val CAPACITY = 32
        const val PAYLOAD_BUDGET = 4L * 1024 * 1024
    }

    private val rows =
        BoundedMemoryCache<Pair<UserId, ConversationId>, List<Message>>(
            capacity = CAPACITY,
            payloadBudget = PAYLOAD_BUDGET,
            weight = { messages -> messages.sumOf(::payloadBytes) },
        )

    fun get(owner: UserId, conversation: ConversationId): List<Message>? =
        rows[owner to conversation]

    /** 遅れて終わったディスクの読み取りで、より新しい更新を上書きしない。 */
    @Synchronized
    fun seed(owner: UserId, conversation: ConversationId, messages: List<Message>): List<Message> {
        rows[owner to conversation]?.let {
            return it
        }
        put(owner, conversation, messages)
        return rows[owner to conversation].orEmpty()
    }

    @Synchronized
    fun put(owner: UserId, conversation: ConversationId, messages: List<Message>) {
        val retained = recentThreadMessages(messages).toMutableList()
        var bytes = retained.sumOf(::payloadBytes)
        while (bytes > PAYLOAD_BUDGET && retained.isNotEmpty()) bytes -=
            payloadBytes(retained.removeAt(0))
        // 件数と大きさの上限を超えたぶんは、読まれていない順に押し出される。
        rows[owner to conversation] = retained.toList()
    }

    fun forget(owner: UserId) {
        rows.removeIf { it.first == owner }
    }

    private fun payloadBytes(message: Message): Long {
        val content =
            when (val body = message.content) {
                is MessageContent.Text -> body.body.value.length.toLong() * 2
                is MessageContent.Image -> body.thumbnail.size.toLong()
                is MessageContent.Video -> body.thumbnail.size.toLong()
                else -> 0L
            }
        return content +
            512L +
            2L * (message.senderName.length + (message.replyTo?.excerpt?.value?.length ?: 0))
    }
}
