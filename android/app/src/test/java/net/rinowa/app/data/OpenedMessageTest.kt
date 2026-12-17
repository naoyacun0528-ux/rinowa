package net.rinowa.app.data

import net.rinowa.app.core.model.Message
import net.rinowa.app.core.model.MessageContent
import net.rinowa.app.core.model.MessageId
import net.rinowa.app.core.model.MessageOpenFailure
import net.rinowa.app.core.model.MessageText
import net.rinowa.app.core.model.ReplyPreview
import net.rinowa.app.core.model.UserId
import net.rinowa.app.core.model.waitingForKey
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
