package blog.nextlab.echo.data

import blog.nextlab.echo.core.model.BuiltInStickers
import java.io.File

/** 退会対象の保存場所と設定キー。所有者の境界をIOから分離して検査する。 */
internal object AccountCleanupPlan {
    val scopedPreferences =
        listOf(
            "rinowa_onboarding",
            "rinowa_crypto",
            "echo_crypto",
            "rinowa_backup_auto",
            "rinowa_known_devices",
            "echo_known_devices",
            "rinowa_history_approvals",
            "rinowa_device_trust",
            "rinowa_device_verification",
        )
    val legacyPreferences =
        listOf(
            "rinowa_settings",
            "echo_settings",
            "rinowa_crypto",
            "echo_crypto",
            "rinowa.todevice",
        )

    private val builtInStickerFiles =
        BuiltInStickers.entries.mapTo(hashSetOf()) { it.fileName }

    fun ownsKey(owner: String, key: String): Boolean =
        key == owner || key == "device:$owner" || key == "saved:$owner" || key.startsWith("$owner:")

    fun cryptoDirectory(files: File, owner: String): File {
        require(
            owner.isNotBlank() &&
                owner != "." &&
                owner != ".." &&
                owner.none { it == '/' || it == '\\' || it.isISOControl() }
        )
        val root = File(files, "crypto").canonicalFile
        return File(root, owner).canonicalFile.also {
            check(it.parentFile == root && it != root) { "invalid_account_path" }
        }
    }

    /**
     * 退会時に端末へ残る平文のキャッシュ（復号済みの写真・動画、共有用一時ファイル、プロフィール写真、カスタムスタンプ）を消す。
     * 同梱スタンプだけは APK 資産の展開先なので残す。
     */
    fun erasePlaintextCaches(files: File, cache: File) {
        for (target in listOf(File(files, MediaRepository.DIR), File(cache, "share"), File(files, "avatars"))) {
            check(!target.exists() || target.deleteRecursively()) {
                "media_cache_cleanup_failed:${target.name}"
            }
        }
        val stickers = File(files, "stickers")
        if (stickers.isDirectory) {
            val entries = stickers.listFiles() ?: error("sticker_cleanup_unreadable")
            for (entry in entries) {
                if (entry.name in builtInStickerFiles) continue
                check(entry.deleteRecursively()) { "sticker_cleanup_failed" }
            }
        }
    }
}
