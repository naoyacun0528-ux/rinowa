package blog.nextlab.echo

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import blog.nextlab.echo.backup.AutomaticBackup
import blog.nextlab.echo.core.model.UserId
import blog.nextlab.echo.data.AccountRetirement
import java.util.UUID
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class BackupSecretStorageTest {
    @Test
    fun keystoreSecretIsBoundToTheOwner() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val owner = UserId("synthetic-${UUID.randomUUID()}")
        val other = UserId("synthetic-${UUID.randomUUID()}")
        val backup = AutomaticBackup(context)
        try {
            backup.enable(owner, "Synthetic123!")
            assertArrayEquals("Synthetic123!".toCharArray(), backup.secret(owner))
            assertNull(backup.secret(other))
            val raw =
                context
                    .getSharedPreferences("rinowa_backup_auto", Context.MODE_PRIVATE)
                    .getString(owner.value, null)
            assertFalse(raw.orEmpty().contains("Synthetic123!"))
            val retirement = AccountRetirement(context)
            retirement.retire(owner)
            assertTrue(retirement.pending().contains(owner))
            retirement.cancel(owner)
            assertFalse(retirement.retired(owner))
            assertFalse(retirement.pending().contains(owner))
            backup.disable(owner)
            assertNull(backup.secret(owner))
        } finally {
            backup.disable(owner)
            AccountRetirement(context).cancel(owner)
        }
    }
}
