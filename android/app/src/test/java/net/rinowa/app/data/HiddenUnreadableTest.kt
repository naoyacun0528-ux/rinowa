package net.rinowa.app.data

import net.rinowa.app.core.model.Message
import net.rinowa.app.core.model.MessageContent
import net.rinowa.app.core.model.MessageId
import net.rinowa.app.core.model.MessageOpenFailure
import net.rinowa.app.core.model.MessageText
import net.rinowa.app.core.model.UserId
import org.junit.Assert.assertEquals
import org.junit.Test

class HiddenUnreadableTest {
    private fun message(id: String, at: Long, content: MessageContent) =
        Message(MessageId(id), UserId("ABCDEFGHIJKLMNOPQRSTUVWXYZab"), content, at, false, "Synthetic")

    private val locked = message("locked", 100, MessageContent.Locked("synthetic"))
    private val invalid =
        message("invalid", 150, MessageContent.Locked("synthetic", MessageOpenFailure.InvalidPayload))
    private val readable = message("readable", 120, MessageContent.Text(MessageText("Synthetic")))
    private val later = message("later", 900, MessageContent.Locked("synthetic"))
    private val all = listOf(locked, readable, invalid, later)

    @Test
    fun 押す前は何も隠さない() {
        assertEquals(all, HiddenUnreadable.visible(all, 0))
    }

    @Test
    fun 押した時刻より前の読めない行だけを隠す() {
        assertEquals(listOf(readable, later), HiddenUnreadable.visible(all, 500))
    }

    @Test
    fun 鍵が届いて読めるようになった行は戻る() {
        val opened = locked.copy(content = MessageContent.Text(MessageText("Opened")))
        assertEquals(listOf(opened), HiddenUnreadable.visible(listOf(opened), 500))
    }

    @Test
    fun 端末の時計が遅れていても見えている読めない行は含める() {
        assertEquals(901, HiddenUnreadable.cutoff(all, now = 500))
        assertEquals(2000, HiddenUnreadable.cutoff(all, now = 2000))
        assertEquals(50, HiddenUnreadable.cutoff(listOf(readable), now = 50))
    }
}
