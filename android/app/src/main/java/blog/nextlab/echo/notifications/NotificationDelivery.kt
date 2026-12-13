package blog.nextlab.echo.notifications

import kotlinx.coroutines.withTimeoutOrNull

internal sealed interface NotificationBody {
    data class Ready(val body: String) : NotificationBody

    data object Pending : NotificationBody

    data object Suppressed : NotificationBody
}

/** 本文未着は再試行。取得中に読んだ・ログアウトした通知は表示しない。 */
internal suspend fun deliverNotification(
    eligible: () -> Boolean,
    bodyAllowed: () -> Boolean,
    lookup: suspend () -> NotificationBody,
    show: (body: String?, quiet: Boolean) -> Unit,
    waitForKeys: suspend () -> Unit,
): Boolean {
    if (!eligible()) return false
    if (!bodyAllowed()) {
        show("メッセージが届きました", false)
        return false
    }
    val result =
        withTimeoutOrNull(20_000L) {
            repeat(12) { attempt ->
                if (!eligible()) return@withTimeoutOrNull NotificationBody.Suppressed
                if (attempt > 0) waitForKeys()
                val latest = lookup()
                if (latest !is NotificationBody.Pending) return@withTimeoutOrNull latest
            }
            NotificationBody.Pending
        } ?: NotificationBody.Pending
    if (!eligible() || result is NotificationBody.Suppressed) return false
    if (!bodyAllowed()) {
        show("メッセージが届きました", false)
        return false
    }
    if (result is NotificationBody.Ready) {
        show(result.body, false)
        return false
    }
    // 鍵や本文が未着なら通知自体を待つ。本文なしの仮通知は作らない。
    return true
}
