package blog.nextlab.echo

import blog.nextlab.echo.core.model.*
import blog.nextlab.echo.ui.chat.buildChatItems
import org.junit.Assert.*
import org.junit.Test

class CallMessageGroupingTest {
    private fun row(
        id: String,
        content: MessageContent,
        sender: String = "fixture-me",
        outgoing: Boolean = true,
    ) =
        Message(
            MessageId(id),
            UserId(sender),
            content,
            1_791_400_000_000L,
            outgoing,
            "Fixture",
            MessageStatus.Read,
        )

    private val text = MessageContent.Text(MessageText("Fixture"))
    private val call = MessageContent.Call(false, CallOutcome.Missed, 0)

    @Test
    fun readTextKeepsItsMetadataWhenCallIsAppendedAndCallJoinsShapeGroup() {
        val before = buildChatItems(listOf(row("text", text)))
        val after = buildChatItems(listOf(row("text", text), row("call", call)))
        assertTrue(before[0].showMeta)
        assertTrue(after[0].showMeta)
        assertEquals(MessageStatus.Read, after[0].message.status)
        assertFalse(after[0].isLastOfGroup)
        assertFalse(after[1].isFirstOfGroup)
        assertTrue(after[1].showMeta)
    }

    @Test
    fun callKeepsMetadataWhenFollowedByMoreText() {
        val items = buildChatItems(listOf(row("call", call), row("text", text)))
        assertTrue(items[0].showMeta)
        assertFalse(items[1].isFirstOfGroup)
        assertTrue(items[1].showMeta)
    }

    @Test
    fun differentGroupSendersAndDateBoundariesNeverJoin() {
        val first = row("a", call, "fixture-a", false)
        val second = row("b", text, "fixture-b", false)
        assertTrue(buildChatItems(listOf(first, second))[1].isFirstOfGroup)
        assertTrue(
            buildChatItems(
                    listOf(
                        first,
                        first.copy(
                            id = MessageId("later"),
                            timestampMs = first.timestampMs + 86_400_000,
                        ),
                    )
                )[1]
                .isFirstOfGroup
        )
    }
}
