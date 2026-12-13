package blog.nextlab.echo

import blog.nextlab.echo.data.AccountCleanupPlan
import java.io.File
import org.junit.Assert.*
import org.junit.Test

class AccountCleanupPlanTest {
    @Test
    fun cleanupCannotReachAnotherAccountOrParent() {
        val files = File(System.getProperty("java.io.tmpdir"), "synthetic-account-boundary")
        assertEquals(
            File(files, "crypto/owner").canonicalFile,
            AccountCleanupPlan.cryptoDirectory(files, "owner"),
        )
        for (unsafe in
            listOf("", ".", "..", "../neighbor", "owner/child", "owner\\child", "owner\n")) {
            assertThrows("reject $unsafe", IllegalArgumentException::class.java) {
                AccountCleanupPlan.cryptoDirectory(files, unsafe)
            }
        }
        for (key in
            listOf(
                "owner",
                "device:owner",
                "saved:owner",
                "owner:device",
                "owner:peer:fingerprint",
            )) assertTrue(AccountCleanupPlan.ownsKey("owner", key))
        for (key in
            listOf(
                "owner2",
                "device:owner2",
                "saved:owner2",
                "owner2:device",
                "deviceId",
                "other:owner",
            )) assertFalse(AccountCleanupPlan.ownsKey("owner", key))
    }

    @Test
    fun plaintextCachesAreErasedWhileBuiltInStickersRemain() {
        val root =
            java.nio.file.Files.createTempDirectory("rinowa-cleanup-test").toFile()
        try {
            val files = File(root, "files")
            val cache = File(root, "cache")
            val mediaFile = File(files, "media/${"a".repeat(64)}").apply {
                parentFile?.mkdirs()
                writeText("synthetic-photo")
            }
            val sharedFile = File(cache, "share/shared.jpg").apply {
                parentFile?.mkdirs()
                writeText("synthetic-share")
            }
            val avatarFile = File(files, "avatars/${"b".repeat(64)}.webp").apply {
                parentFile?.mkdirs()
                writeText("synthetic-avatar")
            }
            val builtInName = blog.nextlab.echo.core.model.BuiltInStickers.entries.first().fileName
            val builtInSticker = File(files, "stickers/$builtInName").apply {
                parentFile?.mkdirs()
                writeText("built-in")
            }
            val customSticker = File(files, "stickers/custom_123.webp").apply {
                parentFile?.mkdirs()
                writeText("custom")
            }

            AccountCleanupPlan.erasePlaintextCaches(files, cache)

            assertFalse("media cache should be deleted", mediaFile.exists())
            assertFalse("shared photo cache should be deleted", sharedFile.exists())
            assertFalse("avatar cache should be deleted", avatarFile.exists())
            assertFalse("custom sticker cache should be deleted", customSticker.exists())
            assertTrue("built-in sticker should be preserved", builtInSticker.exists())
        } finally {
            root.deleteRecursively()
        }
    }
}
