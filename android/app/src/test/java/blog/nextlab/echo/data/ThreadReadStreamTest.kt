package blog.nextlab.echo.data

import blog.nextlab.echo.core.model.Message
import blog.nextlab.echo.core.model.MessageContent
import blog.nextlab.echo.core.model.MessageId
import blog.nextlab.echo.core.model.MessageOpenFailure
import blog.nextlab.echo.core.model.MessageText
import blog.nextlab.echo.core.model.UserId
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import org.junit.Assert.*
import org.junit.Test

/** Firebaseの代役から本番の読み取り処理へ、到着順と障害を制御して入力する。 */
class ThreadReadStreamTest {
    private fun row(
        id: String,
        content: MessageContent = MessageContent.Text(MessageText("Synthetic $id")),
    ) = Message(MessageId(id), UserId("synthetic-peer"), content, 1, false, "Synthetic")

    private class Port(var saved: List<Message> = emptyList()) : ThreadReadPort {
        override val snapshots =
            MutableSharedFlow<ThreadSnapshot>(replay = 1, extraBufferCapacity = 8)
        val keys = MutableStateFlow(0)
        override val revisions = keys.map { Unit }
        val memory = mutableMapOf<MessageId, Message>()
        val forgotten = mutableListOf<MessageId>()
        val receipts = mutableListOf<MessageId>()
        val failures = mutableListOf<Throwable>()
        var opener: suspend (Message) -> Message = { it }
        var refresher: suspend () -> Unit = {}

        override suspend fun cached() = saved

        override fun remember(message: Message) {
            memory[message.id] = message
        }

        override fun remembered(message: Message): Message =
            memory[message.id]
                ?.takeIf {
                    message.content is MessageContent.Locked && it.senderId == message.senderId
                }
                ?.let { message.copy(content = it.content) } ?: message

        override fun forget(message: Message) {
            memory.remove(message.id)
            forgotten.add(message.id)
        }

        override fun visible(message: Message) = true

        override fun acknowledgeRetraction(message: Message) {
            receipts.add(message.id)
        }

        override suspend fun open(message: Message) = opener(message)

        override suspend fun refreshKeys() = refresher()

        override fun report(error: Throwable) {
            failures.add(error)
        }
    }

    @Test
    fun 不正な内容は待たずに表示状態へ返し鍵の再取得をしない() = runBlocking {
        val port = Port()
        var opens = 0
        var refreshes = 0
        port.opener = {
            opens++
            it.copy(content = MessageContent.Locked("synthetic", MessageOpenFailure.InvalidPayload))
        }
        port.refresher = { refreshes++ }
        val frames = mutableListOf<List<Message>>()
        val job = launch { readThread(port, attempts = 10, retryMs = 1).collect { frames.add(it) } }
        port.snapshots.emit(
            ThreadSnapshot(listOf(row("invalid", MessageContent.Locked("synthetic"))), false)
        )
        withTimeout(5000) {
            while (
                (frames.lastOrNull()?.singleOrNull()?.content as? MessageContent.Locked)?.reason !=
                    MessageOpenFailure.InvalidPayload
            ) yield()
        }
        kotlinx.coroutines.delay(30)
        assertEquals(1, opens)
        assertEquals(0, refreshes)
        port.snapshots.emit(ThreadSnapshot(listOf(row("readable")), false))
        withTimeout(5000) {
            while (frames.lastOrNull()?.singleOrNull()?.id?.value != "readable") yield()
        }
        assertTrue(job.isActive)
        job.cancelAndJoin()
    }

    @Test
    fun cachedHistoryAppearsBeforeNetworkAndPartialCacheCannotEraseIt() = runBlocking {
        val saved = row("saved")
        val port = Port(listOf(saved))
        val frames = mutableListOf<List<Message>>()
        val job = launch { readThread(port, attempts = 0).collect { frames.add(it) } }
        withTimeout(5000) { while (frames.isEmpty()) yield() }
        assertEquals(listOf(saved), frames.single())
        port.snapshots.emit(ThreadSnapshot(emptyList(), true))
        withTimeout(5000) { while (frames.size < 2) yield() }
        assertEquals(listOf(saved), frames.last())
        port.snapshots.emit(ThreadSnapshot(emptyList(), false))
        withTimeout(5000) { while (frames.last().isNotEmpty()) yield() }
        job.cancelAndJoin()
    }

    @Test
    fun retractionCancelsSlowDecryptionAndCannotResurrectCachedBody() = runBlocking {
        val port = Port()
        val decrypting = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        var cancelled = false
        port.opener = { message ->
            decrypting.complete(Unit)
            try {
                release.await()
                message.copy(content = MessageContent.Text(MessageText("Synthetic late")))
            } finally {
                cancelled = true
            }
        }
        val frames = mutableListOf<List<Message>>()
        val job = launch { readThread(port, attempts = 0).collect { frames.add(it) } }
        port.snapshots.emit(
            ThreadSnapshot(listOf(row("message", MessageContent.Locked("synthetic"))), false)
        )
        withTimeout(5000) { decrypting.await() }
        val retracted = row("message", MessageContent.Retracted)
        port.snapshots.emit(ThreadSnapshot(listOf(retracted), false))
        withTimeout(5000) { while (frames.lastOrNull() != listOf(retracted)) yield() }
        release.complete(Unit)
        repeat(5) { yield() }
        assertTrue(cancelled)
        assertEquals(listOf(retracted.id), port.forgotten)
        assertEquals(listOf(retracted.id), port.receipts)
        assertTrue(frames.flatten().none { it.content is MessageContent.Text })
        job.cancelAndJoin()
    }

    @Test
    fun aFailedKeyFetchDoesNotKillSubscriptionAndKeyArrivalReopensWithoutNewSnapshot() =
        runBlocking {
            val port = Port()
            var refreshes = 0
            port.refresher = {
                refreshes++
                throw IOException("synthetic network failure")
            }
            var ready = false
            port.opener = {
                if (ready) it.copy(content = MessageContent.Text(MessageText("Synthetic opened")))
                else it
            }
            val frames = mutableListOf<List<Message>>()
            val job = launch {
                readThread(port, attempts = 1, retryMs = 1).collect { frames.add(it) }
            }
            port.snapshots.emit(
                ThreadSnapshot(listOf(row("message", MessageContent.Locked("synthetic"))), false)
            )
            withTimeout(5000) { while (port.failures.isEmpty()) yield() }
            ready = true
            port.keys.value++
            withTimeout(5000) {
                while (frames.lastOrNull()?.singleOrNull()?.content !is MessageContent.Text) yield()
            }
            assertTrue(job.isActive)
            assertEquals(1, refreshes)
            assertTrue(port.failures.single() is IOException)
            assertEquals(
                "Synthetic opened",
                (frames.last().single().content as MessageContent.Text).body.value,
            )
            job.cancelAndJoin()
        }

    @Test
    fun savedReadableBodySurvivesAnUnopenedNewerSnapshotUntilActualRetraction() = runBlocking {
        val saved = row("message")
        val port = Port(listOf(saved))
        val frames = mutableListOf<List<Message>>()
        val job = launch { readThread(port, attempts = 0).collect { frames.add(it) } }
        withTimeout(5000) { while (frames.isEmpty()) yield() }
        port.snapshots.emit(
            ThreadSnapshot(listOf(saved.copy(content = MessageContent.Locked("synthetic"))), false)
        )
        withTimeout(5000) { while (frames.size < 2) yield() }
        assertEquals(saved.content, frames.last().single().content)
        val retracted = saved.copy(content = MessageContent.Retracted)
        port.snapshots.emit(ThreadSnapshot(listOf(retracted), false))
        withTimeout(5000) { while (frames.lastOrNull() != listOf(retracted)) yield() }
        assertFalse(port.memory.containsKey(saved.id))
        job.cancelAndJoin()
    }
}
