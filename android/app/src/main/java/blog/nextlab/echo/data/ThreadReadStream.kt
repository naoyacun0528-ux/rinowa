package blog.nextlab.echo.data

import blog.nextlab.echo.core.model.Message
import blog.nextlab.echo.core.model.MessageContent
import blog.nextlab.echo.core.model.waitingForKey
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.transformLatest

internal data class ThreadSnapshot(val messages: List<Message>, val fromCache: Boolean)

/** 通信・保存・鍵の到着を差し替えられる読み取り口。本文を診断へ渡す口は持たない。 */
internal interface ThreadReadPort {
    val snapshots: Flow<ThreadSnapshot>
    val revisions: Flow<Unit>

    suspend fun cached(): List<Message>

    fun remember(message: Message)

    fun remembered(message: Message): Message

    fun forget(message: Message)

    fun visible(message: Message): Boolean

    fun acknowledgeRetraction(message: Message)

    suspend fun open(message: Message): Message

    suspend fun refreshKeys()

    fun report(error: Throwable)
}

/** キャッシュ→新着→復号を一つの購読で扱い、古い復号の完了で新しい状態を戻さない。 */
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
internal fun readThread(
    port: ThreadReadPort,
    attempts: Int = 10,
    retryMs: Long = 500,
    now: () -> Long = System::currentTimeMillis,
): Flow<List<Message>> = flow {
    val liveAfter = now()
    val cached = port.cached()
    cached
        .filter { it.content !is MessageContent.Retracted && it.content !is MessageContent.Locked }
        .forEach(port::remember)
    if (cached.isNotEmpty()) emit(cached.filter(port::visible))
    var presented = cached.isNotEmpty()
    var retained = cached
    emitAll(
        port.snapshots
            .map { snapshot ->
                mergeCachedThread(retained, snapshot.messages, snapshot.fromCache).also {
                    retained = it
                }
            }
            .combine(port.revisions) { snapshot, _ -> snapshot }
            .transformLatest { snapshot ->
                snapshot.filter { it.content is MessageContent.Retracted }.forEach(port::forget)
                val visible = snapshot.filter(port::visible)
                var opened = visible.map(port::remembered)
                if (presented || opened.none { it.content.waitingForKey })
                    emit(opened.filter { !it.content.waitingForKey })
                visible
                    .filter { it.content is MessageContent.Retracted }
                    .forEach(port::acknowledgeRetraction)
                suspend fun publish(rows: List<Message>) {
                    if (rows.isNotEmpty()) presented = true
                    emit(rows)
                }
                opened = openHistoryBatch(opened, liveAfter, port::open, ::publish)
                var retried = 0
                while (opened.any { it.content.waitingForKey } && retried++ < attempts) {
                    delay(retryMs)
                    try {
                        port.refreshKeys()
                    } catch (error: Exception) {
                        if (error is CancellationException) throw error
                        // 一時的な通信断で購読自体を終了しない。次の鍵到着でも再開できる。
                        port.report(error)
                    }
                    opened = openHistoryBatch(opened, liveAfter, port::open, ::publish)
                }
                if (opened.any { it.content.waitingForKey }) emit(opened)
            }
    )
}
