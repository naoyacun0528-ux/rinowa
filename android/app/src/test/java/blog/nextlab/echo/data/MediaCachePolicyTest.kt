package blog.nextlab.echo.data

import java.nio.file.Files
import org.junit.Assert.*
import org.junit.Test

class MediaCachePolicyTest {
    private val mb = 1024L * 1024
    private val gb = 1024 * mb

    @Test
    fun smallerOrFullerDevicesKeepLessMedia() {
        assertEquals(200 * mb, mediaCacheBytes(256 * gb, 80 * gb))
        assertEquals(60 * mb, mediaCacheBytes(128 * gb, 20 * gb))
        assertEquals(30 * mb, mediaCacheBytes(32 * gb, 4 * gb))
        assertEquals(0, mediaCacheBytes(128 * gb, gb - 1))
        assertEquals(16 * mb, mediaCacheBytes(1600 * mb, 1100 * mb))
    }

    @Test
    fun capacityShrinkEvictsOldCopiesButProtectsActiveAndUnfinishedFiles() {
        val dir = Files.createTempDirectory("synthetic-media-cache").toFile()
        try {
            val now = System.currentTimeMillis()
            val old =
                dir.resolve("a".repeat(64)).apply {
                    writeBytes(ByteArray(8))
                    setLastModified(now - 600_000)
                }
            val active =
                dir.resolve("b".repeat(64)).apply {
                    writeBytes(ByteArray(8))
                    setLastModified(now - 600_000)
                }
            val recent = dir.resolve("c".repeat(64)).apply { writeBytes(ByteArray(8)) }
            val staged =
                dir.resolve("d".repeat(64) + ".part").apply {
                    writeBytes(ByteArray(8))
                    setLastModified(now - 600_000)
                }
            MediaBudget.prune(dir, 0, setOf(active.name), now)
            assertFalse(old.exists())
            assertTrue(active.exists())
            assertTrue(recent.exists())
            assertTrue(staged.exists())
            MediaBudget.prune(dir, 0, emptySet(), now + 180_000)
            assertFalse(active.exists())
            assertFalse(recent.exists())
            assertTrue(staged.exists())
        } finally {
            dir.listFiles()?.forEach { it.delete() }
            dir.delete()
        }
    }
}
