package blog.nextlab.echo

import blog.nextlab.echo.backup.BackupRetention
import blog.nextlab.echo.backup.DriveAppData
import org.junit.Assert.*
import org.junit.Test

class BackupRetentionTest {
    @Test
    fun keepsDailyGenerationsAndRecentCopiesWithoutDeletingLegacyArchives() {
        val items =
            (1..10).flatMap { day ->
                (0..5).map { copy ->
                    val at = day * 86_400_000L + copy * 1000L
                    DriveAppData.Item("$day-$copy", "rinowa-v1-$at.backup", at, 100)
                }
            } +
                listOf(
                    DriveAppData.Item("legacy", "rinowa-123.backup", 1, 100),
                    DriveAppData.Item("unknown-time", "rinowa-v1-1.backup", 0, 100),
                )
        val stale = BackupRetention.stale(items).map { it.id }.toSet()
        assertFalse("legacy" in stale)
        assertFalse("unknown-time" in stale)
        for (id in
            listOf("10-5", "10-4", "10-3", "9-5", "8-5", "7-5", "6-5", "5-5", "4-5")) assertFalse(
            id in stale
        )
        assertTrue("10-2" in stale)
        assertTrue("3-5" in stale)
    }
}
