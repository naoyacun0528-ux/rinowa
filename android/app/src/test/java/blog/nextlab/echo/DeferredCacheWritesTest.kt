package blog.nextlab.echo

import blog.nextlab.echo.data.DeferredCacheWrites
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test

class DeferredCacheWritesTest {
    @Test
    fun blockedStorageCannotBlockPresentationAndPendingUpdatesCoalesce() {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val started = CountDownLatch(1)
        val release = CountDownLatch(1)
        val presented = CountDownLatch(1)
        val completed = CountDownLatch(1)
        val stored = CopyOnWriteArrayList<Int>()
        val gate = Any()
        try {
            val queue =
                DeferredCacheWrites<String, Int>(
                    scope,
                    { synchronized(gate) { it() } },
                    {
                        if (it == 1) {
                            started.countDown()
                            check(release.await(5, TimeUnit.SECONDS))
                        }
                        stored += it
                        if (it == 3) completed.countDown()
                    },
                    { throw AssertionError(it) },
                )
            queue.schedule("thread", 1)
            assertTrue(started.await(2, TimeUnit.SECONDS))
            scope.launch {
                queue.schedule("thread", 2)
                queue.schedule("thread", 3)
                // メッセージの Flow と同じ順番。積んでから画面に出す。
                presented.countDown()
            }
            assertTrue(
                "UI must progress while the writer is blocked",
                presented.await(2, TimeUnit.SECONDS),
            )
            assertEquals(emptyList<Int>(), stored.toList())
            release.countDown()
            assertTrue(completed.await(2, TimeUnit.SECONDS))
            assertEquals(listOf(1, 3), stored.toList())
        } finally {
            release.countDown()
            scope.cancel()
        }
    }

    @Test
    fun deletionCancelsQueuedBodyBeforeItCanBeRecreated() {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val gate = Any()
        val stored = CopyOnWriteArrayList<Int>()
        val drained = CountDownLatch(1)
        try {
            val queue =
                DeferredCacheWrites<String, Int>(
                    scope,
                    {
                        synchronized(gate) {
                            it()
                            drained.countDown()
                        }
                    },
                    { stored += it },
                    { throw AssertionError(it) },
                )
            synchronized(gate) {
                queue.schedule("thread", 1)
                queue.discard { it == 1 }
                stored.clear() // データベースの削除と同じ区切り。
            }
            assertTrue(drained.await(2, TimeUnit.SECONDS))
            assertEquals(emptyList<Int>(), stored.toList())
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun failedCacheSaveDoesNotKillLaterWrites() {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val failed = CountDownLatch(1)
        val completed = CountDownLatch(1)
        try {
            val queue =
                DeferredCacheWrites<String, Int>(
                    scope,
                    { it() },
                    {
                        if (it == 1) throw IllegalStateException("Synthetic storage failure")
                        completed.countDown()
                    },
                    { failed.countDown() },
                )
            queue.schedule("thread", 1)
            assertTrue(failed.await(2, TimeUnit.SECONDS))
            queue.schedule("thread", 2)
            assertTrue(completed.await(2, TimeUnit.SECONDS))
        } finally {
            scope.cancel()
        }
    }
}
