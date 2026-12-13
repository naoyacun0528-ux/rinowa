package blog.nextlab.echo

import blog.nextlab.echo.core.model.*
import blog.nextlab.echo.data.WarmThreads
import org.junit.Assert.*
import org.junit.Test

class WarmThreadsTest {
    private val owner = UserId("fixture-owner")

    private fun messages() =
        (1..80).map {
            Message(
                MessageId("fixture-$it"),
                owner,
                MessageContent.Text(MessageText("Synthetic")),
                it.toLong(),
                true,
                "Sender",
                MessageStatus.Sent,
            )
        }

    @Test
    fun hotThreadsRetainSixtyRowsAndAreIsolatedByAccount() {
        val cache = WarmThreads()
        val room = ConversationId("fixture-room")
        cache.put(owner, room, messages())
        assertEquals(60, cache.get(owner, room)?.size)
        assertEquals(21L, cache.get(owner, room)?.first()?.timestampMs)
        assertNull(cache.get(UserId("fixture-other"), room))
        cache.forget(owner)
        assertNull(cache.get(owner, room))
    }

    @Test
    fun openingTouchesLruAndNewSnapshotsReplaceOldRows() {
        val cache = WarmThreads()
        val rooms = (1..WarmThreads.CAPACITY + 1).map { ConversationId("fixture-room-$it") }
        rooms.take(WarmThreads.CAPACITY).forEach { cache.put(owner, it, messages()) }
        assertNotNull(cache.get(owner, rooms[0]))
        cache.put(owner, rooms.last(), messages())
        assertNull(cache.get(owner, rooms[1]))
        cache.put(owner, rooms[0], emptyList())
        assertEquals(emptyList<Message>(), cache.get(owner, rooms[0]))
    }

    @Test
    fun fiveOrdinaryThreadsAreReadyWithoutASecondDiskRead() {
        val cache = WarmThreads()
        val rooms = (1..5).map { ConversationId("fixture-$it") }
        rooms.forEach { cache.put(owner, it, messages()) }
        rooms.forEach { assertEquals(60, cache.get(owner, it)?.size) }
    }

    @Test
    fun finishingADiskReadCannotReplaceTheLiveSnapshot() {
        val cache = WarmThreads()
        val room = ConversationId("fixture-room")
        cache.put(owner, room, messages())
        assertEquals(80L, cache.seed(owner, room, messages().take(2)).last().timestampMs)
        assertEquals(80L, cache.get(owner, room)?.last()?.timestampMs)
    }

    @Test
    fun largePayloadsCannotFillUnboundedMemoryAndNewestIsPreserved() {
        val cache = WarmThreads()
        val room = ConversationId("large-fixture")
        val large =
            messages().takeLast(3).map {
                it.copy(content = MessageContent.Text(MessageText("x".repeat(900_000))))
            }
        cache.put(owner, room, large)
        assertEquals(2, cache.get(owner, room)?.size)
        assertEquals(80L, cache.get(owner, room)?.last()?.timestampMs)
        cache.put(UserId("other-fixture"), room, large)
        assertNull(cache.get(owner, room))
    }
}
