package blog.nextlab.echo.ui.chat

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay

/** 一時的な通信障害だけを有限回再試行。画面のCoroutineが終われば即座に止まる。 */
internal suspend fun retryReadReceipt(
    send: suspend () -> Result<Unit>,
    failed: (Throwable) -> Unit,
    pause: suspend (Long) -> Unit = { delay(it) },
): Boolean {
    repeat(5) { attempt ->
        val result = send()
        if (result.isSuccess) return true
        val error = result.exceptionOrNull()!!
        if (error is CancellationException) throw error
        failed(error)
        if (attempt < 4) pause(1_000L shl attempt)
    }
    return false
}
