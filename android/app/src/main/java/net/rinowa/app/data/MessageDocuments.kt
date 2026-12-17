package net.rinowa.app.data

import net.rinowa.app.core.model.CallOutcome
import net.rinowa.app.core.model.MediaId
import net.rinowa.app.core.model.Message
import net.rinowa.app.core.model.MessageContent
import net.rinowa.app.core.model.MessageId
import net.rinowa.app.core.model.MessageStatus
import net.rinowa.app.core.model.MessageText
import net.rinowa.app.core.model.Reaction
import net.rinowa.app.core.model.ReplyPreview
import net.rinowa.app.core.model.StickerId
import net.rinowa.app.core.model.UserId
import net.rinowa.app.core.model.UserProfile
import com.google.firebase.firestore.DocumentSnapshot
import kotlinx.collections.immutable.toPersistentList

/**
 * Firestore のメッセージ文書を、画面で使う [Message] に読み替える。
 *
 * 暗号化された本文はここでは開かない（Locked のまま返す）。開くのは [MessageRepository]。
 */
internal fun DocumentSnapshot.toMessage(
    me: UserId,
    profiles: Map<UserId, UserProfile>,
    pendingWrites: Boolean,
): Message? {
    val senderId = UserId(getString(RinowaDb.Messages.SENDER_ID) ?: return null)
    val kind = getString(RinowaDb.Messages.KIND) ?: return null

    // kind より先に見る。取り消したメッセージは kind が元のまま残るので、
    // 先に kind を見ると空の吹き出しになる。
    if (contains(RinowaDb.Messages.RETRACTED_AT)) {
        val isOutgoing = senderId == me
        return Message(
            id = MessageId(id),
            senderId = senderId,
            content = MessageContent.Retracted,
            timestampMs =
                getTimestamp(RinowaDb.Messages.SENT_AT)?.toDate()?.time
                    ?: System.currentTimeMillis(),
            isOutgoing = isOutgoing,
            senderName = if (isOutgoing) "自分" else profiles[senderId]?.displayName ?: "…",
            status = MessageStatus.Sent,
            retractedSeenBy =
                (get("retractedSeenBy") as? List<*>)
                    ?.filterIsInstance<String>()
                    ?.map(::UserId)
                    ?.toPersistentList(),
        )
    }

    // 読むのは封をしたものだけ。復号は suspend するので、待てないここではやらない。
    if (kind != RinowaDb.Messages.KIND_ENC) return null
    val content = MessageContent.Locked(getString(RinowaDb.Messages.CIPHERTEXT).orEmpty())

    @Suppress("UNCHECKED_CAST")
    val rawReactions = (get(RinowaDb.Messages.REACTIONS) as? Map<String, Any?>).orEmpty()
    val reactions =
        rawReactions
            .mapNotNull { (uid, value) -> (value as? Number)?.toInt()?.let { uid to it } }
            .groupBy({ it.second }, { it.first })
            .map { (paletteIndex, voters) ->
                Reaction(
                    paletteIndex = paletteIndex,
                    count = voters.size,
                    mine = me.value in voters,
                )
            }
            .sortedBy { it.paletteIndex }

    val isOutgoing = senderId == me
    // サーバー時刻は、書いてから確定するまでの一瞬 null になる。その間「いま」にしておくと
    // 吹き出しが上下に飛ばない。
    val sentAt =
        getTimestamp(RinowaDb.Messages.SENT_AT)?.toDate()?.time ?: System.currentTimeMillis()

    val replyToId = getString(RinowaDb.Messages.REPLY_TO_ID)

    return Message(
        id = MessageId(id),
        senderId = senderId,
        content = content,
        timestampMs = sentAt,
        isOutgoing = isOutgoing,
        senderName = if (isOutgoing) "自分" else profiles[senderId]?.displayName ?: "…",
        status =
            when {
                pendingWrites && getTimestamp(RinowaDb.Messages.SENT_AT) == null ->
                    MessageStatus.Sending
                isOutgoing -> MessageStatus.Sent
                else -> MessageStatus.Read
            },
        replyTo =
            replyToId?.let {
                ReplyPreview(
                    messageId = MessageId(it),
                    senderName = getString(RinowaDb.Messages.REPLY_TO_NAME).orEmpty(),
                    excerpt = MessageText(getString(RinowaDb.Messages.REPLY_TO_EXCERPT).orEmpty()),
                )
            },
        reactions = reactions.toPersistentList(),
    )
}
