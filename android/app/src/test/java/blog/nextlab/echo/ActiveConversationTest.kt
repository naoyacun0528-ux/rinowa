package blog.nextlab.echo

import blog.nextlab.echo.notifications.ActiveConversation
import org.junit.After
import org.junit.Assert.*
import org.junit.Test

class ActiveConversationTest {
    private val owner = Any()

    @After
    fun reset() {
        ActiveConversation.release(owner)
        ActiveConversation.setForeground(false)
    }

    @Test
    fun sameChatRecompositionAndStaleScreenDisposalCannotClearCurrentDestination() {
        val old = Any()
        ActiveConversation.setForeground(true)
        ActiveConversation.select(old, "chat")
        ActiveConversation.select(owner, "chat")
        ActiveConversation.release(old)
        assertTrue(ActiveConversation.isOpen("chat"))
        var posted = false
        ActiveConversation.postUnlessOpen("chat") { posted = true }
        assertFalse(posted)
    }

    @Test
    fun backgroundNotifiesAndResumeSuppressesWithoutReenteringTheChat() {
        ActiveConversation.select(owner, "chat")
        ActiveConversation.setForeground(false)
        var posted = false
        ActiveConversation.postUnlessOpen("chat") { posted = true }
        assertTrue(posted)
        ActiveConversation.setForeground(true)
        assertTrue(ActiveConversation.isOpen("chat"))
    }

    @Test
    fun navigationAllowsOtherChatsAndLeavingTheConversation() {
        ActiveConversation.setForeground(true)
        ActiveConversation.select(owner, "A")
        assertFalse(ActiveConversation.isOpen("B"))
        ActiveConversation.select(owner, "B")
        assertFalse(ActiveConversation.isOpen("A"))
        assertTrue(ActiveConversation.isOpen("B"))
        ActiveConversation.select(owner, null)
        assertFalse(ActiveConversation.isOpen("B"))
    }
}
