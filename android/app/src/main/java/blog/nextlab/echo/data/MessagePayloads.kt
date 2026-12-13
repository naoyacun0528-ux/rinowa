package blog.nextlab.echo.data

import blog.nextlab.echo.core.model.MessageContent
import blog.nextlab.echo.core.model.MessageText
import blog.nextlab.echo.core.model.ReplyPreview
import blog.nextlab.echo.core.model.UserId
import blog.nextlab.echo.core.model.previewText
import blog.nextlab.echo.data.MessageRepository.Companion.LOCKED_PREVIEW
import com.google.firebase.firestore.Blob
import com.google.firebase.firestore.FieldValue

// 送るときに Firestore へ書く内容。状態を持たないので、MessageRepository.send から分けてある。

/**
 * 封をする対象か。
 *
 * 人が送るものは全部入れる。スタンプや通話記録は単体では大した情報ではないが、 「どれが暗号化されていないか」自体を外から読めるようにはしない。
 */
internal fun MessageContent.sealable(): Boolean =
    when (this) {
        is MessageContent.Text,
        is MessageContent.Image,
        is MessageContent.Video,
        is MessageContent.Sticker,
        is MessageContent.Call -> true

        is MessageContent.Locked,
        is MessageContent.Retracted -> false
    }

/** 平文の経路と同じ上限。暗号化を使って長い本文を通せないように。 */
internal fun MessageContent.trimmed(): MessageContent =
    when (this) {
        is MessageContent.Text ->
            MessageContent.Text(MessageText(body.value.take(RinowaDb.Messages.MAX_TEXT_LENGTH)))

        else -> this
    }

/**
 * メッセージ文書に書く内容。[sealed] は封をした本文で、あれば中身は書かない。
 */
internal fun messagePayload(
    sender: UserId,
    content: MessageContent,
    sealed: String?,
    replyTo: ReplyPreview?,
): Map<String, Any?> =
    buildMap<String, Any?> {
        put(RinowaDb.Messages.SENDER_ID, sender.value)
        put(RinowaDb.Messages.SENT_AT, FieldValue.serverTimestamp())
        put(RinowaDb.Messages.REACTIONS, emptyMap<String, Int>())
        when {
            // 暗号化したときは封だけ書く。写真なら id もサイズもサムネイルも書かない
            // （32px でもそれは写真そのもの）。
            sealed != null -> {
                put(RinowaDb.Messages.KIND, RinowaDb.Messages.KIND_ENC)
                put(RinowaDb.Messages.CIPHERTEXT, sealed)
            }

            content is MessageContent.Text -> {
                // 暗号化の仕組みが無いビルド（Firebase 無し）。相手もいない。
                put(RinowaDb.Messages.KIND, RinowaDb.Messages.KIND_TEXT)
                put(
                    RinowaDb.Messages.TEXT,
                    content.body.value.take(RinowaDb.Messages.MAX_TEXT_LENGTH),
                )
            }

            content is MessageContent.Sticker -> {
                put(RinowaDb.Messages.KIND, RinowaDb.Messages.KIND_STICKER)
                put(RinowaDb.Messages.STICKER_ID, content.stickerId.value)
            }

            content is MessageContent.Image -> {
                put(RinowaDb.Messages.KIND, RinowaDb.Messages.KIND_IMAGE)
                put(RinowaDb.Messages.MEDIA_ID, content.mediaId.value)
                put(RinowaDb.Messages.MEDIA_WIDTH, content.width.toLong())
                put(RinowaDb.Messages.MEDIA_HEIGHT, content.height.toLong())
                put(RinowaDb.Messages.MEDIA_BYTES, content.byteCount.toLong())
                // サムネイルは数KBなので同じドキュメントに入れる（届いた瞬間に出る）。
                // 本体は入らない。docs/MEDIA_ARCHITECTURE.md §4。
                put(RinowaDb.Messages.MEDIA_THUMB, Blob.fromBytes(content.thumbnail))
            }

            content is MessageContent.Call -> {
                put(RinowaDb.Messages.KIND, RinowaDb.Messages.KIND_CALL)
                put(RinowaDb.Messages.CALL_KIND, if (content.video) "video" else "audio")
                put(RinowaDb.Messages.CALL_OUTCOME, content.outcome.name.lowercase())
                put(RinowaDb.Messages.CALL_SECONDS, content.seconds.toLong())
            }

            // どちらも送るものではない。Locked は受け取った側で開けなかった状態、
            // Retracted は送ったあと取り消した状態。
            content is MessageContent.Locked ->
                error("cannot send an already-sealed message")
            content is MessageContent.Retracted -> error("cannot send a retracted message")
            else -> error("unsendable content")
        }
        replyTo?.let {
            put(RinowaDb.Messages.REPLY_TO_ID, it.messageId.value)
            put(RinowaDb.Messages.REPLY_TO_NAME, it.senderName)
            put(
                RinowaDb.Messages.REPLY_TO_EXCERPT,
                if (sealed != null) LOCKED_PREVIEW
                else it.excerpt.value.take(RinowaDb.Messages.PREVIEW_LENGTH),
            )
        }
    }

/** 会話一覧の1行（会話の文書の lastMessage）。暗号化したときは本文を入れない。 */
internal fun lastMessageSummary(sender: UserId, content: MessageContent, sealed: String?): Map<String, Any> =
    mapOf(
        RinowaDb.Conversations.LAST_MESSAGE to
            mapOf(
                // 暗号化したときは本文を入れない。ここはサーバーから読めるので、
                // 入れると全会話の最後の1件だけ暗号化が無意味になる。
                RinowaDb.Conversations.LastMessage.PREVIEW to
                    if (sealed != null) {
                        LOCKED_PREVIEW
                    } else {
                        content
                            .previewText()
                            .value
                            .take(RinowaDb.Messages.PREVIEW_LENGTH)
                    },
                RinowaDb.Conversations.LastMessage.SENDER_ID to sender.value,
                RinowaDb.Conversations.LastMessage.KIND to
                    when {
                        sealed != null -> RinowaDb.Messages.KIND_ENC
                        content is MessageContent.Sticker ->
                            RinowaDb.Messages.KIND_STICKER
                        content is MessageContent.Image -> RinowaDb.Messages.KIND_IMAGE
                        content is MessageContent.Call -> RinowaDb.Messages.KIND_CALL
                        else -> RinowaDb.Messages.KIND_TEXT
                    },
                RinowaDb.Conversations.LastMessage.SENT_AT to
                    FieldValue.serverTimestamp(),
            ),
        RinowaDb.Conversations.LAST_MESSAGE_AT to FieldValue.serverTimestamp(),
        RinowaDb.Conversations.UPDATED_AT to FieldValue.serverTimestamp(),
    )
