package blog.nextlab.echo

import blog.nextlab.echo.calls.CallKind
import blog.nextlab.echo.ui.chat.CallPermissions
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CallPermissionsTest {
    @Test
    fun grantedPermissionAnswersImmediatelyWithoutAnotherDialog() {
        var answered = 0
        var prompts = 0
        val permissions = CallPermissions({}, { true }, { true }, { prompts++ }, { prompts++ })
        permissions.then(CallKind.Audio) { answered++ }
        permissions.then(CallKind.Video) { answered++ }
        assertEquals(2, answered)
        assertEquals(0, prompts)
        assertFalse(permissions.busy)
    }

    @Test
    fun repeatedTapDuringPermissionPromptCannotReplaceAnswerAndDenialAllowsRetry() {
        var result: (() -> Unit)? = null
        var granted = false
        var prompts = 0
        var answered = 0
        var denied = 0
        val permissions =
            CallPermissions({ result = it }, { granted }, { false }, { prompts++ }, { prompts++ })
        permissions.then(CallKind.Video, onDenied = { denied++ }) { answered++ }
        repeat(6) { permissions.then(CallKind.Audio) { answered += 100 } }
        assertTrue(permissions.busy)
        assertEquals(1, prompts)
        result!!()
        assertEquals(1, denied)
        assertEquals(0, answered)
        assertFalse(permissions.busy)
        permissions.then(CallKind.Video) { answered++ }
        granted = true
        result!!()
        assertEquals(1, answered)
        assertEquals(2, prompts)
        assertFalse(permissions.busy)
    }
}
