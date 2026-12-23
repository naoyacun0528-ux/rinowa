package net.rinowa.app.data

import com.google.firebase.Timestamp
import com.google.firebase.firestore.DocumentSnapshot
import com.google.firebase.firestore.FieldPath
import com.google.firebase.firestore.Query
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** 表示する一覧ごとの制御。取得件数を増やし続けず、カーソルで次のページを購読する。 */
class CursorPagination {
    internal data class Request(val pages: Int = 1, val retry: Int = 0)

    internal val request = MutableStateFlow(Request())
    val hasMore = MutableStateFlow(false)

    /**
     * 「続きを表示」を画面に出してよいか。サーバーが続きの存在を確かめたときだけ真。
     *
     * [hasMore] は、キャッシュだけの短いページで「ここで終わり」と決めつけないために、確認前も真になる。
     * それをそのまま画面に出すと、起動直後に一瞬だけボタンが見えて消える。
     */
    val showMore = MutableStateFlow(false)
    val loading = MutableStateFlow(true)
    val error = MutableStateFlow(false)

    fun loadMore() {
        if (loading.value) return
        if (error.value) {
            loading.value = true
            request.update { it.copy(retry = it.retry + 1) }
        } else if (hasMore.value) {
            loading.value = true
            request.update { it.copy(pages = it.pages + 1) }
        }
    }
}

internal data class CursorPage<T>(val documents: List<T>, val fromCache: Boolean)

internal typealias CursorDocuments = CursorPage<DocumentSnapshot>

/** 未確定のサーバー時刻にはローカル推定値を使い、確定時に境界を更新する。 */
internal fun Query.cursorDocuments(orderField: String, size: Long, control: CursorPagination) =
    cursorPages(
        control = control,
        size = size,
        id = DocumentSnapshot::getId,
        boundary = { row: DocumentSnapshot ->
            row.get(orderField, DocumentSnapshot.ServerTimestampBehavior.ESTIMATE) to row.id
        },
        comparator =
            compareByDescending<DocumentSnapshot> {
                    it.getTimestamp(orderField, DocumentSnapshot.ServerTimestampBehavior.ESTIMATE)
                        ?: Timestamp(0, 0)
                }
                .thenByDescending { it.id },
        report = { net.rinowa.app.crypto.CryptoProblems.record("pagination", it) },
        subscribe = { after, callback ->
            val base =
                orderBy(orderField, Query.Direction.DESCENDING)
                    .orderBy(FieldPath.documentId(), Query.Direction.DESCENDING)
            val query = (if (after == null) base else base.startAfter(after)).limit(size)
            val registration =
                query.addSnapshotListener(com.google.firebase.firestore.MetadataChanges.INCLUDE) {
                    snapshot,
                    error ->
                    if (snapshot != null)
                        StartupClock.mark(if (snapshot.metadata.isFromCache) "LISTEN_CACHE" else "LISTEN_SERVER")
                    callback(
                        snapshot?.let { CursorPage(it.documents, it.metadata.isFromCache) },
                        error,
                    )
                }
            AutoCloseable { registration.remove() }
        },
    )

/** 境界変更中は保存済みの続きも保持し、解除済み購読の遅延結果を世代番号で拒否する。 */
internal fun <T> cursorPages(
    control: CursorPagination,
    size: Long,
    id: (T) -> String,
    boundary: (T) -> Any?,
    comparator: Comparator<T>,
    report: (Throwable) -> Unit,
    subscribe: (T?, (CursorPage<T>?, Throwable?) -> Unit) -> AutoCloseable,
) =
    callbackFlow<CursorPage<T>> {
        data class Slot<V>(
            var rows: List<V> = emptyList(),
            var generation: Int = 0,
            var boundary: Any? = null,
            var afterBoundary: Any? = null,
            var ready: Boolean = false,
            var confirmed: Boolean = false,
            var registration: AutoCloseable? = null,
        )
        val gate = Any()
        val slots = mutableListOf<Slot<T>>()
        var wanted = 1
        var stopped = false
        var failed = 0
        val failures = mutableSetOf<Int>()
        var attempts = 0L
        var retained = emptyList<T>()
        fun ordered(rows: List<T>): List<T> = rows.distinctBy(id).sortedWith(comparator)
        fun publish(fromCache: Boolean) {
            val complete = slots.size >= wanted && slots.take(wanted).all { it.ready }
            val confirmed = slots.size >= wanted && slots.take(wanted).all { it.confirmed }
            val current = slots.take(wanted).flatMap { it.rows }
            val rows = if (confirmed) ordered(current) else ordered(current + retained)
            retained = rows
            control.loading.value = !complete && !control.error.value
            val tail = slots.lastOrNull()
            control.hasMore.value =
                tail?.ready == true && (!tail.confirmed || tail.rows.size.toLong() == size)
            control.showMore.value =
                tail?.ready == true && tail.confirmed && tail.rows.size.toLong() == size
            trySend(CursorPage(rows, fromCache || !confirmed))
        }
        fun stopAfter(index: Int) {
            failures.removeAll { it > index }
            control.error.value = failures.isNotEmpty()
            while (slots.size > index + 1) {
                slots.removeAt(slots.lastIndex).registration?.close()
            }
        }
        lateinit var listen: (Int, T?) -> Unit
        listen = { index, after ->
            while (slots.size <= index) slots.add(Slot())
            val slot = slots[index]
            slot.registration?.close()
            val generation = ++slot.generation
            slot.ready = false
            slot.confirmed = false
            slot.afterBoundary = after?.let(boundary)
            // subscribeがその場で結果を返しても、未設定のregistrationを「未購読」と
            // 誤認しない。解除された世代が後から返すハンドルも確実に閉じる。
            val placeholder = AutoCloseable {}
            slot.registration = placeholder
            val registration =
                subscribe(
                    after,
                    callback@{ snapshot, error ->
                        synchronized(gate) {
                            if (
                                stopped ||
                                    slots.getOrNull(index) !== slot ||
                                    slot.generation != generation
                            )
                                return@callback
                            if (error != null) {
                                report(error)
                                failed = index
                                failures.add(index)
                                control.error.value = true
                                control.loading.value = false
                                // 切れた購読は自分では戻らない。押されるのを待たずにつなぎ直す。
                                val wait = reconnectDelayMs(++attempts)
                                launch {
                                    delay(wait)
                                    synchronized(gate) {
                                        if (!stopped && slot.generation == generation && index in failures)
                                            listen(index, slots.getOrNull(index - 1)?.rows?.lastOrNull())
                                    }
                                }
                                return@callback
                            }
                            if (snapshot == null) return@callback
                            // つながったと数えるのは、サーバーが答えたときだけ。つなぎ直すと、まず端末の控えが返る。
                            // それで失敗を消すと、断られ続けている間「再読み込み」が点滅し、待ち時間も延びない。
                            if (!snapshot.fromCache) {
                                failures.remove(index)
                                attempts = 0
                                control.error.value = failures.isNotEmpty()
                            }
                            wanted = control.request.value.pages
                            val boundary = snapshot.documents.lastOrNull()?.let(boundary)
                            slot.rows = snapshot.documents
                            slot.boundary = boundary
                            slot.ready = true
                            slot.confirmed = !snapshot.fromCache
                            if (slot.confirmed && slot.rows.size.toLong() < size) {
                                stopAfter(index)
                                wanted = minOf(wanted, index + 1)
                            } else if (
                                slot.rows.size.toLong() == size &&
                                    index + 1 < wanted &&
                                    (slots.getOrNull(index + 1)?.afterBoundary != boundary ||
                                        slots.getOrNull(index + 1)?.registration == null)
                            ) {
                                // 同期callbackが届く前に古い続きの購読を全て無効化する。
                                for (tail in slots.drop(index + 1)) {
                                    tail.generation++
                                    tail.registration?.close()
                                    tail.registration = null
                                    tail.ready = false
                                    tail.confirmed = false
                                }
                                listen(index + 1, slot.rows.last())
                            }
                            publish(snapshot.fromCache)
                        }
                    },
                )
            if (stopped || slots.getOrNull(index) !== slot || slot.generation != generation) {
                registration.close()
            } else {
                slot.registration = registration
            }
        }
        val requests = launch {
            var retry = 0
            control.request.collect { request ->
                synchronized(gate) {
                    if (stopped) return@synchronized
                    wanted = request.pages
                    if (request.retry != retry) {
                        retry = request.retry
                        listen(failed, slots.getOrNull(failed - 1)?.rows?.lastOrNull())
                    } else if (slots.isEmpty()) listen(0, null)
                    else if (
                        slots.size < wanted &&
                            slots.last().ready &&
                            slots.last().rows.size.toLong() == size
                    ) {
                        control.loading.value = true
                        listen(slots.size, slots.last().rows.last())
                    }
                }
            }
        }
        awaitClose {
            synchronized(gate) {
                stopped = true
                slots.forEach { it.registration?.close() }
            }
            requests.cancel()
        }
    }
