package blog.nextlab.echo

import blog.nextlab.echo.ui.chat.retryReadReceipt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class ReadReceiptRetryTest {
    @Test
    fun retriesTransientFailureWithoutAnotherMessage() = runBlocking {
        var calls = 0
        val pauses = mutableListOf<Long>()
        assertTrue(
            retryReadReceipt(
                send = {
                    if (++calls < 3) Result.failure(IllegalStateException())
                    else Result.success(Unit)
                },
                failed = {},
                pause = { pauses += it },
            )
        )
        assertEquals(3, calls)
        assertEquals(listOf(1_000L, 2_000L), pauses)
    }

    @Test
    fun stopsAfterFiveFailures() = runBlocking {
        var calls = 0
        assertFalse(
            retryReadReceipt(
                send = {
                    calls++
                    Result.failure(IllegalStateException())
                },
                failed = {},
                pause = {},
            )
        )
        assertEquals(5, calls)
    }

    @Test
    fun cancellationIsNotDeliveryFailure() = runBlocking {
        try {
            retryReadReceipt(
                send = { Result.failure(CancellationException()) },
                failed = { fail("reported cancellation") },
                pause = {},
            )
            fail("cancellation was swallowed")
        } catch (_: CancellationException) {}
        try {
            cancellableResult { throw CancellationException() }
            fail("repository swallowed cancellation")
        } catch (_: CancellationException) {}
    }
}
