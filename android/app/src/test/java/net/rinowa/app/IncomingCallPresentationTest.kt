package net.rinowa.app

import net.rinowa.app.calls.IncomingCallPresentation
import net.rinowa.app.calls.incomingCallPresentation
import org.junit.Assert.assertEquals
import org.junit.Test

class IncomingCallPresentationTest {
    @Test
    fun foregroundHasOnlyInAppAnswerSurface() {
        assertEquals(IncomingCallPresentation.InApp, incomingCallPresentation(true, true, false))
    }

    @Test
    fun anotherAppIsNeverTakenOver() {
        assertEquals(IncomingCallPresentation.HeadsUp, incomingCallPresentation(false, true, false))
    }

    @Test
    fun screenOffOrLockedOverridesStaleActivityVisibility() {
        for (foreground in listOf(false, true)) {
            assertEquals(
                IncomingCallPresentation.FullScreen,
                incomingCallPresentation(foreground, false, false),
            )
            assertEquals(
                IncomingCallPresentation.FullScreen,
                incomingCallPresentation(foreground, false, true),
            )
            assertEquals(
                IncomingCallPresentation.FullScreen,
                incomingCallPresentation(foreground, true, true),
            )
        }
    }
}
