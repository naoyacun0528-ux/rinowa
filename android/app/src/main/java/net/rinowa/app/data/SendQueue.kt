package net.rinowa.app.data

import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import net.rinowa.app.core.model.ConversationId
import net.rinowa.app.core.model.MessageId
import net.rinowa.app.core.model.UserId

/** 送信待ちの1件。端末に控えるので、画面を閉じてもアプリが終わっても残る。 */
data class OutgoingMessage(
    val id: MessageId,
    val conversation: ConversationId,
    val owner: UserId,
    /** 読めるべき全員。書いた時点の参加者。 */
    val members: List<UserId>,
    /** 封をする前の中身（[MessageEnvelope]）。 */
    val envelope: String,
    val writtenAt: Long,
    /** 封をした本文。一度作ったら、やり直しでも同じものを使う。 */
    val sealed: String? = null,
    /** サーバーへの書き込みを始めた。やり直す前に、届いていないかを確かめる。 */
    val handedOver: Boolean = false,
    val state: State = State.Waiting,
    /** 相手に知らせない（通話の記録）。 */
    val silent: Boolean = false,
) {
    enum class State {
        Waiting,
        Sent,
        /** 自動ではもう送らない。「再送」で [Waiting] に戻る。 */
        Failed,
    }
}

/**
 * 送信の列。会話ごとに、書いた順に1件ずつ封をしてサーバーに預ける。
 *
 * 以前は会話の画面のスコープで送っていた。送信を押してすぐ戻ると、準備の途中で取り消され、
 * 書いたものがどこにも残らずに消えた。ここは画面より長く生き、書いたものは先に端末へ控える。
 */
class SendQueue(
    private val scope: CoroutineScope,
    private val store: Store,
    private val port: Port,
    /** 1件の状態が変わった。画面の行はこれで変わる。 */
    private val changed: (OutgoingMessage) -> Unit,
    private val now: () -> Long = System::currentTimeMillis,
) {
    /** 端末の控え。 */
    interface Store {
        fun read(owner: UserId): List<OutgoingMessage>

        fun write(owner: UserId, items: List<OutgoingMessage>)
    }

    interface Port {
        /** 封をする。まだできなければ投げる（待ってやり直す）。 */
        suspend fun seal(item: OutgoingMessage): String

        /**
         * サーバーに書き、受け取られたら返る。端末の中に積んで後回しにしてはいけない。
         * やり直しても通らないなら [Refused] を投げる。
         */
        suspend fun write(item: OutgoingMessage)

        fun connected(): Boolean

        /** この1件が、もうサーバーにあるか。 */
        suspend fun arrived(item: OutgoingMessage): Boolean

        suspend fun notify(item: OutgoingMessage)

        fun signedIn(owner: UserId): Boolean

        fun report(where: String, failure: Throwable)
    }

    /** この会話には書けない。やり直しても同じ。 */
    class Refused(cause: Throwable) : Exception(cause)

    private val lanes = ConcurrentHashMap<ConversationId, Mutex>()
    private val active = ConcurrentHashMap.newKeySet<MessageId>()
    private val disk = Mutex()

    fun send(item: OutgoingMessage) {
        if (!active.add(item.id)) return
        val waiting = item.copy(state = OutgoingMessage.State.Waiting)
        changed(waiting)
        // 列の順番は呼ばれた順。最初の中断までをこの場で走らせて、順番を決める。
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            // 順番を待つ間にアプリが終わっても残るように、列に並ぶ前に控える。
            val kept = async { keep(waiting) }
            try {
                lanes.computeIfAbsent(waiting.conversation) { Mutex() }.withLock {
                    kept.await()
                    handOver(waiting)
                }
            } catch (cancelled: CancellationException) {
                active.remove(waiting.id)
                throw cancelled
            } catch (failure: Exception) {
                port.report("send/queue", failure)
                settle(waiting, OutgoingMessage.State.Failed)
            }
        }
    }

    /**
     * 封をして、サーバーが受け取るまで。会話の列はその間ずっと持つ。
     *
     * 先に手を放すと、1件目が書き直しになったときに2件目が先に届く。圏外の間は封もしない。
     * 待っている間に相手が新しい端末を使い始めると、その端末では読めないものになる。
     */
    private suspend fun handOver(item: OutgoingMessage) {
        if (item.handedOver && arrivedOrFalse(item)) return finish(item)
        var current = item
        var pause = FIRST_PAUSE_MS
        while (true) {
            if (!port.signedIn(current.owner)) {
                // ログアウトした。控えは残るので、次にログインしたときに続ける。
                active.remove(current.id)
                return
            }
            if (now() - current.writtenAt > RESUME_WITHIN_MS)
                return settle(current, OutgoingMessage.State.Failed)
            if (!port.connected()) {
                delay(OFFLINE_CHECK_MS)
                pause = FIRST_PAUSE_MS
                continue
            }
            try {
                if (current.sealed == null) {
                    current = current.copy(sealed = port.seal(current))
                    keep(current)
                }
                if (!current.handedOver) {
                    current = current.copy(handedOver = true)
                    keep(current)
                }
                port.write(current)
                return finish(current)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                // 届いていて、返事だけ失われたとき。同じ id の書き直しは断られる。
                if (current.handedOver && arrivedOrFalse(current)) return finish(current)
                port.report("send/deliver", failure)
                if (failure is Refused) return settle(current, OutgoingMessage.State.Failed)
                delay(pause)
                pause = (pause * 2).coerceAtMost(LONGEST_PAUSE_MS)
            }
        }
    }

    private suspend fun arrivedOrFalse(item: OutgoingMessage): Boolean =
        try {
            port.arrived(item)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (failure: Exception) {
            port.report("send/arrived", failure)
            false
        }

    /** 知らせるのは列の外で。通知のサーバーが遅くても、次の1件を止めない。 */
    private suspend fun finish(item: OutgoingMessage) {
        settle(item, OutgoingMessage.State.Sent)
        scope.launch { announce(item) }
    }

    private suspend fun settle(item: OutgoingMessage, state: OutgoingMessage.State) {
        val settled = item.copy(state = state)
        keep(settled)
        active.remove(item.id)
        changed(settled)
    }

    /** 相手に知らせて、控えから外す。知らせるのに失敗しても、届いたことは変わらない。 */
    private suspend fun announce(item: OutgoingMessage) {
        var pause = FIRST_PAUSE_MS
        while (!item.silent && now() - item.writtenAt < RESUME_WITHIN_MS && port.signedIn(item.owner)) {
            try {
                port.notify(item)
                break
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                port.report("send/notify", failure)
                delay(pause)
                pause = (pause * 2).coerceAtMost(LONGEST_PAUSE_MS)
            }
        }
        update(item.owner) { rows -> rows.filterNot { it.id == item.id } }
    }

    /** 失敗した1件を、もう一度。いま書いたものとして扱う。 */
    fun retry(id: MessageId, owner: UserId) {
        scope.launch {
            disk.withLock { store.read(owner) }.firstOrNull { it.id == id }?.let { send(it.copy(writtenAt = now())) }
        }
    }

    /**
     * 閉じている間に止まった分の続き。
     *
     * 書いてから時間の経ったものは勝手に送らない。何時間も前の話が、開き直したときに突然届くと困る。
     * 書き込みを始めていたものだけは、もう届いていないかを確かめる。
     */
    suspend fun resume(owner: UserId) {
        // 控える仕事は並んで走るので、続けて書いたものは入れ替わって残ることがある。書いた順に戻す。
        for (item in disk.withLock { store.read(owner) }.sortedBy { it.writtenAt }) {
            if (item.id in active) continue
            when (item.state) {
                OutgoingMessage.State.Sent -> {
                    changed(item)
                    if (active.add(item.id))
                        scope.launch { try { announce(item) } finally { active.remove(item.id) } }
                }
                OutgoingMessage.State.Failed -> changed(item)
                OutgoingMessage.State.Waiting ->
                    if (item.handedOver || now() - item.writtenAt < RESUME_WITHIN_MS) send(item)
                    else settle(item, OutgoingMessage.State.Failed)
            }
        }
    }

    /** まだ動いているものがあるか。 */
    fun idle(): Boolean = active.isEmpty()

    private suspend fun keep(item: OutgoingMessage) =
        update(item.owner) { rows ->
            if (rows.any { it.id == item.id }) rows.map { if (it.id == item.id) item else it }
            else rows + item
        }

    /** 控えを書き直す。空き容量が無いなどで書けなくても、送るほうは続ける。 */
    private suspend fun update(owner: UserId, change: (List<OutgoingMessage>) -> List<OutgoingMessage>) =
        try {
            disk.withLock { store.write(owner, change(store.read(owner))) }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (failure: Exception) {
            port.report("send/keep", failure)
        }

    companion object {
        /** 書いてからこの時間までは、自動で送り続ける。Web と同じ。 */
        const val RESUME_WITHIN_MS = 10 * 60_000L
        private const val OFFLINE_CHECK_MS = 500L
        private const val FIRST_PAUSE_MS = 1_000L
        private const val LONGEST_PAUSE_MS = 30_000L
    }
}
