package net.rinowa.app.data

import java.io.IOException
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test

class CursorPaginationTest {
    private data class Row(val value: Int, val order: Int = value) {
        val id = value.toString()
    }

    private class Source {
        inner class Subscription(
            val after: Row?,
            val receive: (CursorPage<Row>?, Throwable?) -> Unit,
        ) : AutoCloseable {
            var closed = false

            override fun close() {
                closed = true
            }

            fun rows(vararg values: Int) = receive(CursorPage(values.map(::Row), false), null)

            fun fail() = receive(null, IOException("synthetic failure"))
        }

        val subscriptions = mutableListOf<Subscription>()
        val failures = mutableListOf<Throwable>()
        var immediate: ((Row?) -> CursorPage<Row>)? = null

        fun flow(control: CursorPagination) =
            cursorPages(
                control,
                2,
                Row::id,
                { it.order to it.id },
                compareByDescending<Row> { it.order }.thenByDescending { it.id },
                { failures.add(it) },
                { after, callback ->
                    Subscription(after, callback).also {
                        subscriptions.add(it)
                        immediate?.let { respond -> callback(respond(after), null) }
                    }
                },
            )
    }

    private suspend fun until(check: () -> Boolean) = withTimeout(2000) { while (!check()) yield() }

    @Test
    fun theLoadMoreButtonWaitsForTheServerToConfirmMoreRows() = runBlocking {
        val control = CursorPagination()
        val source = Source()
        var rows = emptyList<Int>()
        val job = launch { source.flow(control).collect { rows = it.documents.map(Row::value) } }
        try {
            until { source.subscriptions.size == 1 }
            val head = source.subscriptions[0]
            // 起動直後のキャッシュだけの短いページ。終わりとは決めつけないが、ボタンは出さない。
            head.receive(CursorPage(listOf(Row(6)), true), null)
            until { rows == listOf(6) }
            assertTrue(control.hasMore.value)
            assertFalse(control.showMore.value)
            // サーバーが短いページを確かめたら、続きは無い。
            head.receive(CursorPage(listOf(Row(6)), false), null)
            until { !control.hasMore.value }
            assertFalse(control.showMore.value)
            // サーバーが満杯のページを返したら、続きがありうるのでボタンを出す。
            head.rows(7, 6)
            until { control.showMore.value }
            assertTrue(control.hasMore.value)
        } finally {
            job.cancelAndJoin()
        }
    }

    @Test
    fun newHeadRetainsHistoryAndRejectsLateCancelledTail() = runBlocking {
        val control = CursorPagination()
        val source = Source()
        var rows = emptyList<Int>()
        val job = launch { source.flow(control).collect { rows = it.documents.map(Row::value) } }
        try {
            until { source.subscriptions.size == 1 }
            val head = source.subscriptions[0]
            head.rows(6, 5)
            until { rows == listOf(6, 5) && !control.loading.value }
            control.loadMore()
            until { source.subscriptions.size == 2 }
            val oldTail = source.subscriptions[1]
            assertEquals(Row(5), oldTail.after)
            oldTail.rows(4, 3)
            until { rows == listOf(6, 5, 4, 3) }
            head.rows(7, 6)
            until { source.subscriptions.size == 3 && 7 in rows }
            assertTrue(oldTail.closed)
            assertTrue(
                rows.containsAll(listOf(4, 3))
            ) // 新しい位置を読み込む間も、履歴を空にしない
            oldTail.rows(999, 998)
            yield()
            assertFalse(999 in rows)
            val replacement = source.subscriptions[2]
            assertEquals(Row(6), replacement.after)
            replacement.rows(5, 4)
            until { rows == listOf(7, 6, 5, 4) && !control.loading.value }
            assertEquals(rows.distinct(), rows)
        } finally {
            job.cancelAndJoin()
        }
        assertTrue(source.subscriptions.all { it.closed })
    }

    @Test
    fun unrelatedHeadEventsDoNotHideTailFailureOrDisableRetry() = runBlocking {
        val control = CursorPagination()
        val source = Source()
        var rows = emptyList<Int>()
        val job = launch { source.flow(control).collect { rows = it.documents.map(Row::value) } }
        try {
            until { source.subscriptions.size == 1 }
            val head = source.subscriptions[0]
            head.rows(6, 5)
            until { !control.loading.value }
            control.loadMore()
            until { source.subscriptions.size == 2 }
            val tail = source.subscriptions[1]
            tail.fail()
            assertTrue(control.error.value)
            assertFalse(control.loading.value)
            assertEquals(1, source.failures.size)
            head.rows(6, 5)
            yield()
            assertTrue(control.error.value)
            assertFalse(control.loading.value)
            assertEquals(1, source.failures.size)
            control.loadMore()
            until { source.subscriptions.size == 3 }
            assertTrue(tail.closed)
            source.subscriptions[2].rows()
            until { !control.error.value && !control.loading.value && rows == listOf(6, 5) }
            assertFalse(control.hasMore.value)
        } finally {
            job.cancelAndJoin()
        }
    }

    /** つなぎ直すと、まず端末の控えが返る。それを「つながった」と数えると、断られ続けている間ボタンが点滅する。 */
    @Test
    fun aCachedPageAfterAFailureDoesNotPretendTheConnectionIsBack() = runBlocking {
        val control = CursorPagination()
        val source = Source()
        var rows = emptyList<Int>()
        val job = launch { source.flow(control).collect { rows = it.documents.map(Row::value) } }
        try {
            until { source.subscriptions.size == 1 }
            source.subscriptions[0].fail()
            control.loadMore()
            until { source.subscriptions.size == 2 }
            source.subscriptions[1].receive(CursorPage(listOf(Row(1)), true), null)
            until { rows == listOf(1) }
            assertTrue("控えが返っただけでは、失敗は消えない", control.error.value)
            source.subscriptions[1].rows(1)
            until { !control.error.value }
        } finally {
            job.cancelAndJoin()
        }
    }

    @Test
    fun firstPageFailureCanRetryAndShortPageStopsFurtherRequests() = runBlocking {
        val control = CursorPagination()
        val source = Source()
        var rows = emptyList<Int>()
        val job = launch { source.flow(control).collect { rows = it.documents.map(Row::value) } }
        try {
            until { source.subscriptions.size == 1 }
            source.subscriptions[0].fail()
            assertTrue(control.error.value)
            control.loadMore()
            until { source.subscriptions.size == 2 }
            assertNull(source.subscriptions[1].after)
            source.subscriptions[1].rows(1)
            until { rows == listOf(1) && !control.loading.value }
            assertFalse(control.error.value)
            assertFalse(control.hasMore.value)
            control.loadMore()
            yield()
            assertEquals(2, source.subscriptions.size)
        } finally {
            job.cancelAndJoin()
        }
    }

    @Test
    fun synchronousCallbacksCloseEveryRegistrationAndFetchAnEmptyFinalPageOnlyOnce() = runBlocking {
        val control = CursorPagination()
        val source =
            Source().apply {
                immediate = { after ->
                    CursorPage(if (after == null) listOf(Row(2), Row(1)) else emptyList(), false)
                }
            }
        var rows = emptyList<Int>()
        val job = launch { source.flow(control).collect { rows = it.documents.map(Row::value) } }
        try {
            until { rows == listOf(2, 1) && !control.loading.value }
            repeat(10) { control.loadMore() }
            until { source.subscriptions.size == 2 && !control.loading.value }
            assertFalse(control.hasMore.value)
            repeat(10) { control.loadMore() }
            yield()
            assertEquals(2, source.subscriptions.size)
            assertEquals(listOf(2, 1), rows)
        } finally {
            job.cancelAndJoin()
        }
        assertTrue(source.subscriptions.all { it.closed })
    }

    @Test
    fun aShortCachedHeadCannotEraseHistoryOrProveThereAreNoMoreRows() = runBlocking {
        val control = CursorPagination()
        val source = Source()
        var rows = emptyList<Int>()
        val job = launch { source.flow(control).collect { rows = it.documents.map(Row::value) } }
        try {
            until { source.subscriptions.size == 1 }
            val head = source.subscriptions[0]
            head.rows(6, 5)
            until { !control.loading.value }
            control.loadMore()
            until { source.subscriptions.size == 2 }
            val tail = source.subscriptions[1]
            tail.rows(4, 3)
            until { rows == listOf(6, 5, 4, 3) }
            head.receive(CursorPage(listOf(Row(6)), true), null)
            yield()
            assertTrue(rows.containsAll(listOf(6, 5, 4, 3)))
            assertFalse(tail.closed)
            assertTrue(control.hasMore.value)
            head.rows(7, 6)
            until { source.subscriptions.size == 3 }
            source.subscriptions.last().rows(5, 4)
            until { rows == listOf(7, 6, 5, 4) && !control.loading.value }
        } finally {
            job.cancelAndJoin()
        }
    }

    @Test
    fun confirmedTimestampMovementReplacesTheBoundaryAndRejectsOldResults() = runBlocking {
        val control = CursorPagination()
        val source = Source()
        var rows = emptyList<Int>()
        val job = launch { source.flow(control).collect { rows = it.documents.map(Row::value) } }
        try {
            until { source.subscriptions.size == 1 }
            val head = source.subscriptions[0]
            head.rows(6, 5)
            until { !control.loading.value }
            control.loadMore()
            until { source.subscriptions.size == 2 }
            val oldTail = source.subscriptions[1]
            oldTail.rows(4, 3)
            until { rows.size == 4 }
            head.receive(CursorPage(listOf(Row(6, 10), Row(5, 9)), false), null)
            until { source.subscriptions.size == 3 }
            assertEquals(Row(5, 9), source.subscriptions.last().after)
            oldTail.rows(999, 998)
            source.subscriptions.last().rows(4)
            until { !control.loading.value && rows == listOf(6, 5, 4) }
            assertEquals(listOf(6, 5, 4), rows)
            assertFalse(control.hasMore.value)
        } finally {
            job.cancelAndJoin()
        }
    }
}
