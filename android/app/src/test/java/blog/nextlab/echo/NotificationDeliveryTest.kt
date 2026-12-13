package blog.nextlab.echo

import blog.nextlab.echo.notifications.NotificationBody
import blog.nextlab.echo.notifications.deliverNotification
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class NotificationDeliveryTest {
    @Test
    fun pendingBodyNeverCreatesPlaceholderAndLaterRetryAlertsWithPlaintext() = runBlocking {
        var available = false
        val shown = mutableListOf<Pair<String?, Boolean>>()
        suspend fun attempt() =
            deliverNotification(
                { true },
                { true },
                {
                    if (available) NotificationBody.Ready("synthetic body")
                    else NotificationBody.Pending
                },
                { body, quiet -> shown += body to quiet },
                {},
            )
        assertTrue(attempt())
        assertTrue(attempt())
        assertTrue(shown.isEmpty())
        available = true
        assertFalse(attempt())
        assertEquals(listOf("synthetic body" to false), shown)
    }

    @Test
    fun coldStartKeyDelayCanResolveWithinSameJobWithoutEmptyNotification() = runBlocking {
        var waits = 0
        val shown = mutableListOf<String?>()
        assertFalse(
            deliverNotification(
                { true },
                { true },
                {
                    if (waits >= 6) NotificationBody.Ready("ready after startup")
                    else NotificationBody.Pending
                },
                { body, _ -> shown += body },
                { waits++ },
            )
        )
        assertEquals(listOf("ready after startup"), shown)
    }

    @Test
    fun openedConversationOrNewerMessageSuppressesLateOldNotification() = runBlocking {
        var current = true
        var shows = 0
        assertFalse(
            deliverNotification(
                { current },
                { true },
                {
                    current = false
                    NotificationBody.Ready("old synthetic body")
                },
                { _, _ -> shows++ },
                {},
            )
        )
        assertEquals(0, shows)
    }

    @Test
    fun disablingBodyDuringLookupNeverExposesItsPlaintext() = runBlocking {
        var allowed = true
        val shown = mutableListOf<String?>()
        assertFalse(
            deliverNotification(
                { true },
                { allowed },
                {
                    allowed = false
                    NotificationBody.Ready("must stay private")
                },
                { body, _ -> shown += body },
                {},
            )
        )
        assertEquals(listOf("メッセージが届きました"), shown)
    }

    @Test
    fun intentionallyHiddenBodyDoesNotWaitForKeys() = runBlocking {
        var lookups = 0
        val shown = mutableListOf<String?>()
        assertFalse(
            deliverNotification(
                { true },
                { false },
                {
                    lookups++
                    NotificationBody.Pending
                },
                { body, _ -> shown += body },
                {},
            )
        )
        assertEquals(0, lookups)
        assertEquals(listOf("メッセージが届きました"), shown)
    }

    @Test
    fun retractedOrWrongMessageDoesNotCreateGenericNotificationOrRetry() = runBlocking {
        var shows = 0
        assertFalse(
            deliverNotification(
                { true },
                { true },
                { NotificationBody.Suppressed },
                { _, _ -> shows++ },
                {},
            )
        )
        assertEquals(0, shows)
    }
}
