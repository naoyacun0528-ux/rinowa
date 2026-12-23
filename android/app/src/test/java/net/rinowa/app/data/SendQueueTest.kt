package net.rinowa.app.data

import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import net.rinowa.app.core.model.ConversationId
import net.rinowa.app.core.model.MessageId
import net.rinowa.app.core.model.UserId
import net.rinowa.app.data.OutgoingMessage.State
import org.junit.Assert.*
import org.junit.Test

/** 書いたものが消えないこと、順番が入れ替わらないこと、二重に届かないこと。 */
class SendQueueTest {
    private val me = UserId("me")

    private class Disk : SendQueue.Store {
        @Volatile var rows = emptyList<OutgoingMessage>()
        var broken = false

        override fun read(owner: UserId) = rows

        override fun write(owner: UserId, items: List<OutgoingMessage>) {
            if (broken) throw IOException("no space")
            // 本物と同じく、文字にして読み戻せる形だけを残す。
            rows = if (items.isEmpty()) items else decodeOutbox(encodeOutbox(items), owner)
        }
    }

    private inner class Harness(val disk: Disk = Disk()) : SendQueue.Port {
        val job = Job()
        val written = CopyOnWriteArrayList<String>()
        val notified = CopyOnWriteArrayList<String>()
        val states = CopyOnWriteArrayList<Pair<String, State>>()
        val server = CopyOnWriteArrayList<String>()
        var sealer: suspend (OutgoingMessage) -> String = { "sealed-${it.id.value}" }
        var receipt: suspend (OutgoingMessage) -> Unit = { server += it.id.value }
        @Volatile var login = true
        @Volatile var online = true
        @Volatile var clock = 1_000_000L
        val queue =
            SendQueue(CoroutineScope(Dispatchers.Default + job), disk, this, { states += it.id.value to it.state }) { clock }

        override suspend fun seal(item: OutgoingMessage) = sealer(item)

        override suspend fun write(item: OutgoingMessage) {
            written += item.id.value
            receipt(item)
        }

        override fun connected() = online

        override suspend fun arrived(item: OutgoingMessage) = item.id.value in server

        override suspend fun notify(item: OutgoingMessage) {
            notified += item.id.value
        }

        override fun signedIn(owner: UserId) = login

        override fun report(where: String, failure: Throwable) = Unit

        suspend fun settled() = until { queue.idle() }
    }

    private suspend fun until(check: () -> Boolean) = withTimeout(8_000) { while (!check()) delay(5) }

    private fun message(id: String, room: String = "room", writtenAt: Long = 1_000_000L) =
        OutgoingMessage(MessageId(id), ConversationId(room), me, listOf(me, UserId("you")), """{"t":"text","b":"$id"}""", writtenAt)

    @Test
    fun aSlowMessageIsNotOvertakenButOtherConversationsGoOn() = runBlocking {
        val h = Harness()
        val gate = CompletableDeferred<Unit>()
        h.sealer = {
            if (it.id.value == "a1") gate.await()
            "x"
        }
        listOf(message("a1"), message("a2"), message("b1", "other"), message("a3")).forEach(h.queue::send)
        until { "b1" in h.written }
        assertEquals(listOf("b1"), h.written.toList())
        // 並んでいるだけのものも、もう端末にある。
        until { h.disk.rows.map { it.id.value }.containsAll(listOf("a1", "a2", "a3")) }
        gate.complete(Unit)
        h.settled()
        assertEquals(listOf("a1", "a2", "a3"), h.written.filter { it != "b1" })
        until { h.disk.rows.isEmpty() }
        assertEquals(setOf("a1", "a2", "a3", "b1"), h.notified.toSet())
        h.job.cancel()
    }

    @Test
    fun aLostConnectionWhileSealingIsRetried() = runBlocking {
        val h = Harness()
        var tries = 0
        h.sealer = { if (++tries < 3) throw IOException("synthetic") else "x" }
        h.queue.send(message("m"))
        h.settled()
        assertEquals(3, tries)
        assertEquals(State.Sent, h.states.last().second)
        h.job.cancel()
    }

    @Test
    fun aMessageLeftBehindByADeadProcessIsFinishedOnce() = runBlocking {
        val disk = Disk()
        val first = Harness(disk)
        first.receipt = { CompletableDeferred<Unit>().await() } // 返事が来ないまま、アプリが終わる。
        first.queue.send(message("m"))
        until { disk.rows.singleOrNull()?.handedOver == true }
        first.job.cancel()

        val second = Harness(disk)
        second.server += "m" // 実は届いていた。
        second.queue.resume(me)
        second.settled()
        assertEquals("届いていたものを書き直さない", emptyList<String>(), second.written.toList())
        until { disk.rows.isEmpty() }
        assertEquals(listOf("m"), second.notified.toList())
        second.job.cancel()
    }

    @Test
    fun aRewriteRefusedBecauseItAlreadyArrivedCountsAsSent() = runBlocking {
        val h = Harness()
        h.receipt = {
            h.server += it.id.value
            throw SendQueue.Refused(IOException("permission_denied"))
        }
        h.queue.send(message("m"))
        h.settled()
        assertEquals(State.Sent, h.states.last().second)
        h.job.cancel()
    }

    @Test
    fun oldDraftsWaitForThePersonInsteadOfGoingOutByThemselves() = runBlocking {
        val disk = Disk().apply { rows = listOf(message("old", writtenAt = 0L)) }
        val h = Harness(disk)
        h.queue.resume(me)
        h.settled()
        assertEquals(emptyList<String>(), h.written.toList())
        assertEquals(State.Failed, disk.rows.single().state)
        // 「再送」を押したら送る。
        h.queue.retry(MessageId("old"), me)
        until { h.written.toList() == listOf("old") }
        until { disk.rows.isEmpty() }
        h.job.cancel()
    }

    @Test
    fun signingOutKeepsTheDraftWithoutFailingIt() = runBlocking {
        val h = Harness()
        h.login = false
        h.queue.send(message("m"))
        h.settled()
        assertEquals(State.Waiting, h.disk.rows.single().state)
        assertEquals(emptyList<String>(), h.written.toList())
        h.job.cancel()
    }

    @Test
    fun aRefusedMessageStaysAsUnsent() = runBlocking {
        val h = Harness()
        h.receipt = { throw SendQueue.Refused(IOException("permission_denied")) }
        h.queue.send(message("m"))
        h.settled()
        assertEquals(State.Failed, h.disk.rows.single().state)
        assertEquals(emptyList<String>(), h.notified.toList())
        h.job.cancel()
    }

    @Test
    fun aFailedWriteIsFinishedBeforeTheNextOneStarts() = runBlocking {
        val h = Harness()
        var tries = 0
        h.receipt = {
            if (it.id.value == "a1" && ++tries < 2) throw IOException("synthetic")
            h.server += it.id.value
        }
        listOf(message("a1"), message("a2")).forEach(h.queue::send)
        h.settled()
        assertEquals(listOf("a1", "a2"), h.server.toList())
        h.job.cancel()
    }

    @Test
    fun nothingIsSealedOrHandedOverWhileOffline() = runBlocking {
        val h = Harness()
        var sealed = 0
        h.sealer = { "x".also { sealed++ } }
        h.online = false
        h.queue.send(message("m"))
        delay(700)
        assertEquals(0, sealed)
        assertEquals(false, h.disk.rows.single().handedOver)
        h.online = true
        h.settled()
        assertEquals(listOf("m"), h.server.toList())
        h.job.cancel()
    }

    @Test
    fun aMessageThatStayedOfflineTooLongWaitsForThePerson() = runBlocking {
        val h = Harness()
        h.online = false
        h.queue.send(message("m"))
        h.clock += SendQueue.RESUME_WITHIN_MS + 1
        h.settled()
        h.online = true
        delay(700)
        assertEquals(State.Failed, h.disk.rows.single().state)
        assertEquals(emptyList<String>(), h.written.toList())
        h.job.cancel()
    }

    @Test
    fun aFullDiskDoesNotStopSending() = runBlocking {
        val disk = Disk().apply { broken = true }
        val h = Harness(disk)
        h.queue.send(message("m"))
        h.settled()
        assertEquals(listOf("m"), h.server.toList())
        assertEquals(State.Sent, h.states.last().second)
        h.job.cancel()
    }

    @Test
    fun theOrderOfWritingSurvivesTheFile() = runBlocking {
        val disk = Disk().apply { rows = listOf(message("1", writtenAt = 1_000_000L), message("3", writtenAt = 1_000_002L), message("2", writtenAt = 1_000_001L)) }
        val h = Harness(disk)
        h.queue.resume(me)
        h.settled()
        assertEquals(listOf("1", "2", "3"), h.server.toList())
        h.job.cancel()
    }
}
