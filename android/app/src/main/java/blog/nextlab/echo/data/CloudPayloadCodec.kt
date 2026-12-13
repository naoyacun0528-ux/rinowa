package blog.nextlab.echo.data

import blog.nextlab.echo.core.model.*
import blog.nextlab.echo.core.wire.*
import kotlin.io.encoding.Base64
import org.json.JSONObject

/** 凍結したv1を既存のE2EEの封へ入れる。通常送信は小さいJSONを既定とする。 */
object CloudPayloadCodec {
    private const val TYPE = "yosegi-v1"
    private const val MAX_FRAME = 65_536
    // IDを省略せず、後のメンバー・カタログの並び替えから過去履歴を独立させる。
    private val context = YosegiContext("", emptyList(), emptyList())

    private fun id(value: String, length: Int) =
        value.length == length && value.all { it in 'A'..'Z' || it in 'a'..'z' || it in '0'..'9' }

    fun sealForSend(
        content: MessageContent,
        reply: ReplyPreview?,
        messageId: String,
        senderId: String,
        timestampMs: Long,
        experiment: Boolean = false,
    ): String {
        val json = MessageEnvelope.seal(content, reply)
        if (
            !experiment ||
                !id(messageId, 20) ||
                !id(senderId, 28) ||
                timestampMs !in 0..9_007_199_254_740_991L ||
                reply?.let { !id(it.messageId.value, 20) } == true ||
                (content !is MessageContent.Text && content !is MessageContent.Sticker)
        )
            return json
        val canonicalReply = MessageEnvelope.openReply(json)
        val strings =
            listOfNotNull(
                (content as? MessageContent.Text)?.body?.value,
                (content as? MessageContent.Sticker)?.stickerId?.value,
                canonicalReply?.senderName,
                canonicalReply?.excerpt?.value,
            )
        if (strings.any { String(it.toByteArray(Charsets.UTF_8), Charsets.UTF_8) != it })
            return json
        val message =
            WireMessage(
                messageId,
                senderId,
                timestampMs,
                text = (content as? MessageContent.Text)?.body?.value,
                stickerId = (content as? MessageContent.Sticker)?.stickerId?.value,
                replyTo =
                    canonicalReply?.let {
                        WireReply(it.messageId.value, it.senderName, it.excerpt.value)
                    },
            )
        val frame = Yosegi.encode(listOf(message), context)
        if (frame.size > MAX_FRAME) return json
        return JSONObject().put("t", TYPE).put("d", Base64.encode(frame)).toString()
    }

    /** 不正な実験フレームをBase64や旧本文として表示しない。 */
    fun normalise(value: String, expectedSender: String? = null): String? {
        if (!value.contains("\"$TYPE\"")) return value
        // swallow-ok: 旧本文はJSONでなくてよい。本文を診断へ渡さず互換性を維持する。
        val json = runCatching { JSONObject(value) }.getOrNull() ?: return value
        if (json.optString("t") != TYPE) return value
        // swallow-ok: nullは不正フレームの明示的な拒否。本文をログへ出さない。
        return runCatching {
            require(json.length() == 2 && json.get("d") is String)
            val encoded = json.getString("d")
            require(encoded.length <= ((MAX_FRAME + 2) / 3) * 4)
            val bytes = Base64.decode(encoded)
            require(bytes.size <= MAX_FRAME && Base64.encode(bytes) == encoded)
            val message = Yosegi.decode(bytes, context).single()
            require(
                message.timestampMs in 0..9_007_199_254_740_991L &&
                    message.status == WireStatus.Sent
            )
            require(!message.retracted && message.reactions.isEmpty() && message.senderName == null)
            require(expectedSender == null || message.senderId == expectedSender)
            require(Yosegi.encode(listOf(message), context).contentEquals(bytes))
            require((message.text == null) != (message.stickerId == null))
            val content =
                message.text?.let { MessageContent.Text(MessageText(it)) }
                    ?: MessageContent.Sticker(StickerId(message.stickerId!!))
            val reply =
                message.replyTo?.let { WireReply ->
                    require(WireReply.senderName.length <= 40 && WireReply.excerpt.length <= 120)
                    ReplyPreview(
                        MessageId(WireReply.messageId),
                        WireReply.senderName,
                        MessageText(WireReply.excerpt),
                    )
                }
            MessageEnvelope.seal(content, reply)
        }
            .getOrNull()
    }
}
