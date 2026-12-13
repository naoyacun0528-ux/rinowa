package blog.nextlab.echo.data

import blog.nextlab.echo.core.model.Message
import blog.nextlab.echo.core.model.MessageContent
import blog.nextlab.echo.core.model.MessageId
import blog.nextlab.echo.core.model.MessageOpenFailure
import blog.nextlab.echo.core.model.MessageText
import blog.nextlab.echo.core.model.ReplyPreview
import blog.nextlab.echo.core.model.UserId
import blog.nextlab.echo.core.model.waitingForKey
import org.junit.Assert.*
import org.junit.Test

class OpenedMessageTest {
    private val sender = "ABCDEFGHIJKLMNOPQRSTUVWXYZab"

    private fun sealed() =
        Message(
            MessageId("ABCDEFGHIJKLMNOPQRST"),
            UserId(sender),
            MessageContent.Locked("synthetic ciphertext"),
            1,
            false,
            "Synthetic",
        )

    @Test
    fun 不正な実験フレームは鍵待ちにも本文にもならない() {
        for (data in listOf("", "@@@", "A".repeat(90_000))) {
            val result = sealed().withOpenedPayload("""{"t":"yosegi-v1","d":"$data"}""")
            assertEquals(
                MessageOpenFailure.InvalidPayload,
                (result.content as MessageContent.Locked).reason,
            )
            assertFalse(result.content.waitingForKey)
            assertEquals(sealed().id, result.id)
        }
    }

    @Test
    fun 実験フレームの送信者不一致も不正な内容として拒否する() {
        val frame =
            CloudPayloadCodec.sealForSend(
                MessageContent.Text(MessageText("Synthetic")),
                null,
                sealed().id.value,
                "bcdefghijklmnopqrstuvwxyzABC",
                1,
                experiment = true,
            )
        assertTrue(frame.contains("yosegi-v1"))
        val result = sealed().withOpenedPayload(frame)
        assertEquals(
            MessageOpenFailure.InvalidPayload,
            (result.content as MessageContent.Locked).reason,
        )
    }

    @Test
    fun 正常な返信と旧本文の互換性を維持する() {
        val content = MessageContent.Text(MessageText("Synthetic body"))
        val reply = ReplyPreview(MessageId("synthetic-reply"), "Synthetic", MessageText("Quoted"))
        val result = sealed().withOpenedPayload(MessageEnvelope.seal(content, reply))
        assertEquals(content, result.content)
        assertEquals(reply, result.replyTo)
        assertEquals(content, sealed().withOpenedPayload("Synthetic body").content)
        assertTrue(sealed().content.waitingForKey)
    }
}
