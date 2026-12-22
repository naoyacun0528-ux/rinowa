package net.rinowa.app.data

import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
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

        override fun read(owner: UserId) = rows

        override fun write(owner: UserId, items: List<OutgoingMessage>) {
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
        var receipt: (OutgoingMessage) -> Deferred<Unit> = {
            server += it.id.value
            CompletableDeferred(Unit)
        }
        var login = true
        var clock = 1_000_000L
        val queue =
            SendQueue(CoroutineScope(Dispatchers.Default + job), disk, this, { states += it.id.value to it.state }) { clock }

        override suspend fun seal(item: OutgoingMessage) = sealer(item)

        override fun write(item: OutgoingMessage): Deferred<Unit> {
            written += item.id.value
            return receipt(item)
        }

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
        first.receipt = { CompletableDeferred() } // 返事が来ないまま、アプリが終わる。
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
            CompletableDeferred<Unit>().apply { completeExceptionally(IOException("permission_denied")) }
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
        h.receipt = { CompletableDeferred<Unit>().apply { completeExceptionally(IOException("permission_denied")) } }
        h.queue.send(message("m"))
        h.settled()
        assertEquals(State.Failed, h.disk.rows.single().state)
        assertEquals(emptyList<String>(), h.notified.toList())
        h.job.cancel()
    }
}
