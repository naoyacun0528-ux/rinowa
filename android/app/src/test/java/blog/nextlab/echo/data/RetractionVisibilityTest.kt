package blog.nextlab.echo.data

import org.junit.Assert.*
import org.junit.Test

class RetractionVisibilityTest {
    @Test
    fun delayedReceiptKeepsMarkOnTheDeviceThatDisplayedTheBody() {
        assertTrue(retractionVisible("reader", "sender", emptyList(), true))
        assertFalse(retractionVisible("unread", "sender", emptyList(), false))
    }

    @Test
    fun unreadRecipientDoesNotGainAMarkWhenAnotherGroupMemberReads() {
        assertFalse(retractionVisible("unread", "sender", listOf("reader"), false))
        assertTrue(retractionVisible("reader", "sender", listOf("reader"), false))
        assertTrue(retractionVisible("sender", "sender", listOf("reader"), false))
        assertFalse(retractionVisible("sender", "sender", emptyList(), true))
    }

    @Test
    fun legacyMarksRemainCompatible() {
        assertTrue(retractionVisible("reader", "sender", null, false))
    }
}
