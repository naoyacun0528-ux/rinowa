package blog.nextlab.echo

import blog.nextlab.echo.core.model.*
import blog.nextlab.echo.data.recentThreadMessages
import org.junit.Assert.*
import org.junit.Test

class RecentThreadPolicyTest {
    private fun row(
        at: Int,
        status: MessageStatus = MessageStatus.Sent,
        content: MessageContent = MessageContent.Text(MessageText("Synthetic $at")),
    ) =
        Message(
            MessageId("fixture-$at"),
            UserId("fixture-peer"),
            content,
            at.toLong(),
            false,
            "Peer",
            status,
        )

    @Test
    fun legacyHistoryIsOrderedAndLimitedToLatestSixty() {
        val recent = recentThreadMessages((1..200).map(::row).reversed())
        assertEquals(60, recent.size)
        assertEquals(141L, recent.first().timestampMs)
        assertEquals(200L, recent.last().timestampMs)
    }

    @Test
    fun unreadableAndPendingRowsCannotDisplaceReadableHistory() {
        val messages =
            (1..60).map(::row) +
                (61..100).map { row(it, MessageStatus.Sending) } +
                row(101, MessageStatus.Failed) +
                row(102, content = MessageContent.Locked("synthetic")) +
                row(103, content = MessageContent.Retracted)
        val recent = recentThreadMessages(messages)
        assertEquals(60, recent.size)
        assertEquals(2L, recent.first().timestampMs)
        assertEquals(MessageContent.Retracted, recent.last().content)
    }
}
