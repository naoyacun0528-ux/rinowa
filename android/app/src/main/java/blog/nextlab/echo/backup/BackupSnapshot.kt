package blog.nextlab.echo.backup

import android.content.Context
import blog.nextlab.echo.core.model.UserId
import blog.nextlab.echo.data.AccountRetirement
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest

/** パスワードで暗号化済みの、全体の保存データ。画面用の上限つきキャッシュは使わない。 */
class BackupSnapshot(context: Context) {
    private val directory = File(context.noBackupFilesDir, "backup-snapshot")
    private val retirement = AccountRetirement(context)

    private fun file(owner: UserId) =
        File(
            directory,
            MessageDigest.getInstance("SHA-256").digest(owner.value.toByteArray()).joinToString(
                ""
            ) {
                "%02x".format(it)
            } + ".backup",
        )

    @Synchronized
    fun read(owner: UserId): ByteArray? =
        if (retirement.retired(owner)) null else file(owner).takeIf { it.isFile }?.readBytes()

    @Synchronized
    fun save(owner: UserId, sealed: ByteArray) =
        retirement.writeIfActive(owner) {
            check(directory.mkdirs() || directory.isDirectory)
            val target = file(owner)
            val temp = File(directory, target.name + ".writing")
            try {
                FileOutputStream(temp).use {
                    it.write(sealed)
                    it.flush()
                    it.fd.sync()
                }
                check(temp.renameTo(target)) { "backup_snapshot_save_failed" }
            } finally {
                temp.delete()
            }
        }

    @Synchronized
    fun erase(owner: UserId) {
        val target = file(owner)
        for (path in listOf(target, File(directory, target.name + ".writing"))) check(
            path.delete() || !path.exists()
        )
    }
}
