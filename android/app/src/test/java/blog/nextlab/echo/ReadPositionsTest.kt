package blog.nextlab.echo

import blog.nextlab.echo.core.model.*
import blog.nextlab.echo.data.applyReadPositions
import blog.nextlab.echo.data.mergeReadPositions
import org.junit.Assert.*
import org.junit.Test

class ReadPositionsTest {
    private val peer = UserId("synthetic-peer")

    private fun row(
        at: Long,
        status: MessageStatus = MessageStatus.Sent,
        outgoing: Boolean = true,
    ) =
        Message(
            MessageId("synthetic-$at"),
            UserId("synthetic-owner"),
            MessageContent.Text(MessageText("Fixture")),
            at,
            outgoing,
            "",
            status,
        )

    @Test
    fun missingAndOlderSnapshotsCannotUndoConfirmedPositions() {
        assertEquals(mapOf(peer to 900L), mergeReadPositions(mapOf(peer to 900L), emptyMap()))
        assertEquals(
            mapOf(peer to 900L),
            mergeReadPositions(mapOf(peer to 900L), mapOf(peer to 500L)),
        )
        assertEquals(
            mapOf(peer to 1000L),
            mergeReadPositions(mapOf(peer to 900L), mapOf(peer to 1000L)),
        )
    }

    @Test
    fun cachedPeerReceiptAppliesToRemoteSentRowsWithoutWaitingForNetwork() {
        val result =
            applyReadPositions(listOf(row(800), row(1000)), listOf(peer), mapOf(peer to 900L))
        assertEquals(listOf(MessageStatus.Read, MessageStatus.Sent), result.map { it.status })
    }

    @Test
    fun aReceiptCannotConfirmSendingFailedUndatedOrIncomingRows() {
        val source =
            listOf(
                row(1, MessageStatus.Sending),
                row(2, MessageStatus.Failed),
                row(0),
                row(3, outgoing = false),
            )
        assertEquals(source, applyReadPositions(source, listOf(peer), mapOf(peer to 900L)))
    }

    @Test
    fun groupUsesEveryCurrentPeerNotOnlyTheOldMembership() {
        val other = UserId("synthetic-new-peer")
        assertEquals(
            MessageStatus.Sent,
            applyReadPositions(listOf(row(800)), listOf(peer, other), mapOf(peer to 900L))
                .single()
                .status,
        )
        assertEquals(
            MessageStatus.Read,
            applyReadPositions(
                    listOf(row(800)),
                    listOf(peer, other),
                    mapOf(peer to 900L, other to 800L),
                )
                .single()
                .status,
        )
    }
}
