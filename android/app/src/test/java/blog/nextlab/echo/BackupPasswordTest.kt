package blog.nextlab.echo

import blog.nextlab.echo.backup.BackupCipher
import blog.nextlab.echo.backup.BackupPassword
import org.junit.Assert.*
import org.junit.Test

class BackupPasswordTest {
    @Test
    fun creationRequiresPrintableAsciiAndAllThreeCharacterClasses() {
        for (value in listOf("Abcd123!", "A12345678901234!", "Backup123!")) assertTrue(
            value,
            BackupPassword.valid(value),
        )
        for (value in
            listOf(
                "123456",
                "Abc123!",
                "A1234567890123456!",
                "abcd1234",
                "ABCDEFG!",
                "1234567!",
                "Backup123 ",
                "Ｂackup123!",
                "Backup123!\n",
            )) assertFalse(value, BackupPassword.valid(value))
    }

    @Test
    fun oldSixDigitBackupsRemainReadable() {
        val old = "483920".toCharArray()
        val data = byteArrayOf(1, 2, 3)
        assertArrayEquals(data, BackupCipher.open(BackupCipher.seal(data, old), old))
    }
}
