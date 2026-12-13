package blog.nextlab.echo.ui.chat

import blog.nextlab.echo.core.haptics.HapticTokens
import blog.nextlab.echo.core.model.Message
import blog.nextlab.echo.core.model.MessageContent
import blog.nextlab.echo.core.model.MessageId
import blog.nextlab.echo.core.model.MessageStatus

/** 端末の経過時間を使う。サーバーの時刻や時計の補正で振動させない。 */
internal class ReadReceiptFeedback {
    private val sentSince = mutableMapOf<MessageId, Long>()
    private val read = mutableSetOf<MessageId>()
    private var lastFeedbackAt: Long? = null

    fun observe(messages: List<Message>, now: Long): Boolean {
        sentSince.keys.retainAll(messages.map { it.id }.toSet())
        var delayedRead = false
        for (message in messages) {
            if (!message.isOutgoing || message.content is MessageContent.Retracted) continue
            when (message.status) {
                MessageStatus.Sent,
                MessageStatus.Delivered ->
                    if (message.id !in read) sentSince.putIfAbsent(message.id, now)
                MessageStatus.Read ->
                    if (read.add(message.id)) {
                        val sentAt = sentSince.remove(message.id)
                        if (
                            sentAt != null &&
                                now - sentAt > HapticTokens.ReadReceiptImmediateWindowMs
                        )
                            delayedRead = true
                    }
                MessageStatus.Sending,
                MessageStatus.Failed -> sentSince.remove(message.id)
            }
        }
        if (
            !delayedRead ||
                lastFeedbackAt?.let { now - it < HapticTokens.ReadReceiptReminderIntervalMs } ==
                    true
        )
            return false
        lastFeedbackAt = now
        return true
    }
}
