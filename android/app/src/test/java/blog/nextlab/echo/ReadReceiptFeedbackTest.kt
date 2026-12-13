package blog.nextlab.echo

import blog.nextlab.echo.core.model.*
import blog.nextlab.echo.ui.chat.ReadReceiptFeedback
import org.junit.Assert.*
import org.junit.Test

class ReadReceiptFeedbackTest {
    private fun row(
        id: String = "fixture",
        status: MessageStatus,
        timestamp: Long = 123L,
        outgoing: Boolean = true,
    ) =
        Message(
            MessageId(id),
            UserId("fixture-sender"),
            MessageContent.Text(MessageText("Synthetic")),
            timestamp,
            outgoing,
            "Sender",
            status,
        )

    @Test
    fun immediateReadsAreSilentIncludingDirectSendingToRead() {
        val feedback = ReadReceiptFeedback()
        assertFalse(feedback.observe(listOf(row(status = MessageStatus.Sending)), 0))
        assertFalse(feedback.observe(listOf(row(status = MessageStatus.Sent)), 20))
        assertFalse(feedback.observe(listOf(row(status = MessageStatus.Read)), 2020))
        assertFalse(feedback.observe(listOf(row("direct", MessageStatus.Sending)), 3000))
        assertFalse(feedback.observe(listOf(row("direct", MessageStatus.Read)), 9000))
    }

    @Test
    fun delayedBatchGivesOneReminderAndNeverReplaysReads() {
        val feedback = ReadReceiptFeedback()
        val sent = listOf(row("one", MessageStatus.Sent), row("two", MessageStatus.Sent))
        val read = sent.map { it.copy(status = MessageStatus.Read) }
        assertFalse(feedback.observe(sent, 0))
        assertTrue(feedback.observe(read, 3000))
        assertFalse(feedback.observe(read, 20000))
        assertFalse(feedback.observe(sent, 21000))
        assertFalse(feedback.observe(read, 30000))
    }

    @Test
    fun cooldownConsumesNewReadWithoutBuzzingLater() {
        val feedback = ReadReceiptFeedback()
        assertFalse(feedback.observe(listOf(row("one", MessageStatus.Sent)), 0))
        assertTrue(feedback.observe(listOf(row("one", MessageStatus.Read)), 3000))
        assertFalse(feedback.observe(listOf(row("two", MessageStatus.Sent)), 4000))
        assertFalse(feedback.observe(listOf(row("two", MessageStatus.Read)), 7000))
        assertFalse(feedback.observe(listOf(row("two", MessageStatus.Read)), 14000))
        assertFalse(feedback.observe(listOf(row("three", MessageStatus.Sent)), 14000))
        assertTrue(feedback.observe(listOf(row("three", MessageStatus.Read)), 17000))
    }

    @Test
    fun cachedReadsIncomingAndRetractedRowsNeverSignal() {
        val feedback = ReadReceiptFeedback()
        assertFalse(feedback.observe(listOf(row(status = MessageStatus.Read)), 0))
        assertFalse(
            feedback.observe(listOf(row("incoming", MessageStatus.Sent, outgoing = false)), 0)
        )
        assertFalse(
            feedback.observe(listOf(row("incoming", MessageStatus.Read, outgoing = false)), 9000)
        )
        assertFalse(feedback.observe(listOf(row("retracted", MessageStatus.Sent)), 10000))
        assertFalse(
            feedback.observe(
                listOf(
                    row("retracted", MessageStatus.Read).copy(content = MessageContent.Retracted)
                ),
                20000,
            )
        )
    }

    @Test
    fun retryStartsGraceAgainAndServerClockCannotAffectIt() {
        val feedback = ReadReceiptFeedback()
        assertFalse(
            feedback.observe(
                listOf(row(status = MessageStatus.Sent, timestamp = Long.MIN_VALUE)),
                0,
            )
        )
        assertFalse(feedback.observe(listOf(row(status = MessageStatus.Failed)), 5000))
        assertFalse(
            feedback.observe(
                listOf(row(status = MessageStatus.Sent, timestamp = Long.MAX_VALUE)),
                6000,
            )
        )
        assertFalse(
            feedback.observe(
                listOf(row(status = MessageStatus.Read, timestamp = Long.MIN_VALUE)),
                6100,
            )
        )
    }
}
