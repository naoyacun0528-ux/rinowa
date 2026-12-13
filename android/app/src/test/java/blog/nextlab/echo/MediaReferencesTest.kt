package blog.nextlab.echo

import blog.nextlab.echo.core.model.*
import blog.nextlab.echo.media.MediaReference
import blog.nextlab.echo.media.ownedMediaReferences
import org.junit.Assert.assertEquals
import org.junit.Test

class MediaReferencesTest {
    private val owner = UserId("owner")
    private val id = MediaId("a".repeat(64))
    private val original = MediaId("b".repeat(64))

    private fun message(content: MessageContent, sender: UserId = owner) =
        Message(MessageId("message"), sender, content, 1L, sender == owner, "")

    private fun image(key: ByteArray? = byteArrayOf(1)) =
        MessageContent.Image(id, 1, 1, byteArrayOf(), 1, key, original, key)

    @Test
    fun migrationOnlyClaimsOwnEncryptedReferences() {
        val messages =
            listOf(
                message(image()),
                message(image()),
                message(image(), UserId("recipient")),
                message(image(null)),
                message(MessageContent.Locked("sealed")),
                message(MessageContent.Retracted),
            )
        assertEquals(
            listOf(MediaReference(id.value), MediaReference(original.value, "orig")),
            ownedMediaReferences(messages, owner),
        )
    }

    @Test
    fun videoAndMalformedReferenceHandling() {
        val video = MessageContent.Video(id, 1, 1, 1L, byteArrayOf(), 1, 1L, byteArrayOf(1))
        val invalid =
            MessageContent.Image(MediaId("invalid"), 1, 1, byteArrayOf(), 1, byteArrayOf(1))
        assertEquals(
            listOf(MediaReference(id.value)),
            ownedMediaReferences(listOf(message(video), message(invalid)), owner),
        )
    }
}
