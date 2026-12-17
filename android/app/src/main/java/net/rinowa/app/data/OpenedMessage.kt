package net.rinowa.app.data

import net.rinowa.app.core.model.Message
import net.rinowa.app.core.model.MessageContent
import net.rinowa.app.core.model.MessageOpenFailure

/** SDKが復号できた内容だけを解釈する。拒否した封を旧本文や鍵待ちへ戻さない。 */
internal fun Message.withOpenedPayload(plaintext: String): Message {
    val locked = content as? MessageContent.Locked ?: return this
    val decoded =
        MessageEnvelope.openWithReply(plaintext)
            ?: return copy(content = locked.copy(reason = MessageOpenFailure.InvalidPayload))
    return copy(content = decoded.content, replyTo = decoded.reply ?: replyTo)
}
