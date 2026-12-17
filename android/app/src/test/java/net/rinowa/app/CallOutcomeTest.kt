package net.rinowa.app

import net.rinowa.app.calls.CallEndReason
import net.rinowa.app.calls.outcomeOf
import net.rinowa.app.core.model.CallOutcome
import org.junit.Assert.assertEquals
import org.junit.Test

class CallOutcomeTest {
    @Test
    fun aConnectedCallIsCompletedHoweverItEnded() {
        for (reason in listOf(null, CallEndReason.Hangup, CallEndReason.Declined, CallEndReason.Failed))
            assertEquals(CallOutcome.Completed, outcomeOf(reason, connected = true))
    }

    @Test
    fun anUnansweredCallKeepsTheReason() {
        assertEquals(CallOutcome.Declined, outcomeOf(CallEndReason.Declined, connected = false))
        assertEquals(CallOutcome.Declined, outcomeOf(CallEndReason.Busy, connected = false))
        assertEquals(CallOutcome.Failed, outcomeOf(CallEndReason.Failed, connected = false))
        assertEquals(CallOutcome.Missed, outcomeOf(CallEndReason.Hangup, connected = false))
        assertEquals(CallOutcome.Missed, outcomeOf(null, connected = false))
    }
}
