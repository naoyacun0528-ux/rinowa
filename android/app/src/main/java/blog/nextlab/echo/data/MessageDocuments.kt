package blog.nextlab.echo.data

import blog.nextlab.echo.core.model.CallOutcome
import blog.nextlab.echo.core.model.MediaId
import blog.nextlab.echo.core.model.Message
import blog.nextlab.echo.core.model.MessageContent
import blog.nextlab.echo.core.model.MessageId
import blog.nextlab.echo.core.model.MessageStatus
import blog.nextlab.echo.core.model.MessageText
import blog.nextlab.echo.core.model.Reaction
import blog.nextlab.echo.core.model.ReplyPreview
import blog.nextlab.echo.core.model.StickerId
import blog.nextlab.echo.core.model.UserId
import blog.nextlab.echo.core.model.UserProfile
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

    val content =
        when (kind) {
            RinowaDb.Messages.KIND_TEXT ->
                MessageContent.Text(MessageText(getString(RinowaDb.Messages.TEXT).orEmpty()))

            RinowaDb.Messages.KIND_STICKER ->
                MessageContent.Sticker(
                    StickerId(getString(RinowaDb.Messages.STICKER_ID) ?: return null)
                )

            RinowaDb.Messages.KIND_IMAGE -> {
                val thumb = getBlob(RinowaDb.Messages.MEDIA_THUMB)?.toBytes()
                MessageContent.Image(
                    mediaId = MediaId(getString(RinowaDb.Messages.MEDIA_ID) ?: return null),
                    // 無ければ正方形にする。縦横比が違うと本体が届いたときに崩れるだけだが、
                    // 0 のままだと落ちる。
                    width = getLong(RinowaDb.Messages.MEDIA_WIDTH)?.toInt()?.takeIf { it > 0 } ?: 1,
                    height =
                        getLong(RinowaDb.Messages.MEDIA_HEIGHT)?.toInt()?.takeIf { it > 0 } ?: 1,
                    thumbnail = thumb ?: ByteArray(0),
                    byteCount = getLong(RinowaDb.Messages.MEDIA_BYTES)?.toInt() ?: 0,
                )
            }

            // そのまま持つ。復号は suspend するので、待てないここではやらない。
            RinowaDb.Messages.KIND_ENC ->
                MessageContent.Locked(getString(RinowaDb.Messages.CIPHERTEXT).orEmpty())

            RinowaDb.Messages.KIND_CALL ->
                MessageContent.Call(
                    video = getString(RinowaDb.Messages.CALL_KIND) == "video",
                    // 不明な結果は Failed 扱い。繋がらなかった通話を「通話しました」と出すほうが悪い。
                    outcome =
                        when (getString(RinowaDb.Messages.CALL_OUTCOME)) {
                            "completed" -> CallOutcome.Completed
                            "missed" -> CallOutcome.Missed
                            "declined" -> CallOutcome.Declined
                            else -> CallOutcome.Failed
                        },
                    seconds =
                        getLong(RinowaDb.Messages.CALL_SECONDS)?.toInt()?.coerceAtLeast(0) ?: 0,
                )

            // このビルドが知らない種類。推測せずに飛ばす。
            else -> return null
        }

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
