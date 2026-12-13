package blog.nextlab.echo.data

import blog.nextlab.echo.core.model.Message
import blog.nextlab.echo.core.model.MessageContent
import blog.nextlab.echo.core.model.MessageStatus

internal const val RECENT_THREAD_MESSAGES = 60

/** 送信待ちや開けていない行で、最後に読めたメッセージを押し出さない。 */
internal fun recentThreadMessages(messages: List<Message>): List<Message> =
    messages
        .filter {
            it.content !is MessageContent.Locked &&
                it.status != MessageStatus.Sending &&
                it.status != MessageStatus.Failed
        }
        .sortedBy { it.timestampMs }
        .takeLast(RECENT_THREAD_MESSAGES)
