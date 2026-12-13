package blog.nextlab.echo

import blog.nextlab.echo.data.*
import java.io.IOException
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test

class AccountErasureSequenceTest {
    @Test
    fun `each failed erasure retains marker and other parts are still attempted`() = runBlocking {
        for (bad in ErasurePart.entries) {
            var marked = false
            var completed = false
            val attempted = mutableListOf<ErasurePart>()
            try {
                eraseAccountSequence(
                    { marked = true },
                    {},
                    ErasurePart.entries.map { part ->
                        ErasureStep(part) {
                            attempted += part
                            if (part == bad) throw IOException("synthetic")
                        }
                    },
                    { completed = true },
                )
                fail("failed erase must be reported")
            } catch (_: IOException) {
                /* 試験で挿入した失敗を確認する。 */
            }
            assertTrue(marked)
            assertFalse(completed)
            assertEquals(ErasurePart.entries, attempted)
        }
    }

    @Test
    fun `failed identity shutdown never deletes a live crypto store`() = runBlocking {
        var deleted = false
        var completed = false
        try {
            eraseAccountSequence(
                {},
                { throw IOException("synthetic shutdown") },
                listOf(ErasureStep(ErasurePart.CRYPTO) { deleted = true }),
                { completed = true },
            )
            fail("shutdown failure must escape")
        } catch (_: IOException) {
            /* 期待した停止失敗。 */
        }
        assertFalse(deleted)
        assertFalse(completed)
    }

    @Test
    fun `restart repeats idempotent cleanup and leaves another owner untouched`() = runBlocking {
        val disk = ErasurePart.entries.associateWith { mutableSetOf("owner", "other") }
        var first = true
        var pending = false
        fun steps() =
            ErasurePart.entries.map { part ->
                ErasureStep(part) {
                    if (part == ErasurePart.CRYPTO && first) {
                        first = false
                        throw IOException("synthetic")
                    }
                    disk.getValue(part).remove("owner")
                }
            }
        try {
            eraseAccountSequence({ pending = true }, {}, steps(), { pending = false })
            fail()
        } catch (_: IOException) {
            /* 次の起動で同じ永続印を読み直す。 */
        }
        assertTrue(pending)
        eraseAccountSequence({ pending = true }, {}, steps(), { pending = false })
        assertFalse(pending)
        assertTrue(disk.values.all { it == setOf("other") })
    }

    @Test
    fun `cancellation after marking still completes local erasure`() = runBlocking {
        val entered = CompletableDeferred<Unit>()
        val resume = CompletableDeferred<Unit>()
        var completed = false
        val job = launch {
            eraseAccountSequence(
                {
                    entered.complete(Unit)
                    resume.await()
                },
                {},
                listOf(ErasureStep(ErasurePart.CRYPTO) {}),
                { completed = true },
            )
        }
        entered.await()
        job.cancel()
        resume.complete(Unit)
        job.join()
        assertTrue(completed)
    }
}
