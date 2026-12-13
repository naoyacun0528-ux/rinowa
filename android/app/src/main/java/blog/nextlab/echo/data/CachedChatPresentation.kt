package blog.nextlab.echo.data

import blog.nextlab.echo.core.model.*

/** オフラインの一部スナップショットだけで、保存履歴の削除を確定しない。 */
internal fun mergeCachedThread(
    cached: List<Message>,
    snapshot: List<Message>,
    fromCache: Boolean,
): List<Message> =
    if (fromCache) (cached + snapshot).associateBy { it.id }.values.sortedBy { it.timestampMs }
    else snapshot

/** 新着の復号中は、最後に読めたプレビューを維持する。 */
internal fun cachedConversationPreview(
    conversation: Conversation,
    entry: MessageCache.Entry?,
    me: UserId,
): Conversation {
    if (conversation.preview.value != MessageRepository.LOCKED_PREVIEW || entry?.body == null)
        return conversation
    return conversation.copy(
        preview = MessageText(entry.body),
        previewIsOutgoing = entry.senderId == me.value,
    )
}

/** 旧履歴はまとめて返し、本当の新着は先に表示する。 */
internal suspend fun openHistoryBatch(
    rows: List<Message>,
    liveAfter: Long,
    open: suspend (Message) -> Message,
    publish: suspend (List<Message>) -> Unit,
): List<Message> {
    val result = rows.toMutableList()
    for (index in result.indices.reversed()) {
        if (!result[index].content.waitingForKey) continue
        result[index] = open(result[index])
        if (!result[index].content.waitingForKey && result[index].timestampMs >= liveAfter)
            publish(result.filter { !it.content.waitingForKey })
    }
    publish(result.filter { !it.content.waitingForKey })
    return result
}
