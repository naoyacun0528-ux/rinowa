package net.rinowa.app

import net.rinowa.app.auth.AuthForm
import net.rinowa.app.auth.AuthMode
import net.rinowa.app.backup.BackupArchive
import net.rinowa.app.core.model.UserId
import org.junit.Assert.*
import org.junit.Test

class RegistrationPolicyTest {
    @Test
    fun registrationRequiresStrongMatchingPasswordsAndKeepsOldLogin() {
        val form =
            AuthForm(
                mode = AuthMode.SignUp,
                email = "synthetic@example.test",
                password = "Valid123!",
                passwordAgain = "Valid123!",
            )
        assertTrue(form.canSubmit)
        assertFalse(form.copy(passwordAgain = "Other123!").canSubmit)
        assertFalse(form.copy(password = "12345678", passwordAgain = "12345678").canSubmit)
        assertFalse(form.copy(busy = true).canSubmit)
        assertTrue(AuthForm(email = "synthetic@example.test", password = "old123").canSubmit)
    }

    @Test
    fun keyBackupFieldRoundTripsAndOldArchivesStillOpen() {
        val encoded =
            BackupArchive.write(
                UserId("synthetic"),
                123,
                emptyList(),
                "synthetic-encrypted-key-export",
            )
        assertEquals("synthetic-encrypted-key-export", BackupArchive.read(encoded)?.roomKeys)
        assertNull(
            BackupArchive.read(BackupArchive.write(UserId("synthetic"), 123, emptyList()))?.roomKeys
        )
        assertNull(
            BackupArchive.read("""{"v":1,"owner":"synthetic","messages":[],"roomKeys":123}""")
        )
    }
}
