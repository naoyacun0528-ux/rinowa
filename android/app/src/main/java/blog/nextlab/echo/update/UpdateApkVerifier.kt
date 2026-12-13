package blog.nextlab.echo.update

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import java.io.File
import java.security.MessageDigest

/**
 * 取得した APK を、Android に渡す前に確かめる。
 *
 * 最後に守るのは Android で、同じ署名でない更新は OS が断る。それでも自分で確かめるのは、断られる前に捨てるためと、
 * 「案内どおりのものか」を利用者に見せられる失敗として扱うため。
 */
object UpdateApkVerifier {

    /** ファイルの SHA-256（小文字16進）。全体をメモリに載せない。 */
    fun sha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                digest.update(buffer, 0, read)
            }
        }
        return hex(digest.digest())
    }

    fun hex(bytes: ByteArray): String = bytes.joinToString("") { "%02x".format(it.toInt() and 255) }

    /** 大きさとハッシュが、案内と同じか。 */
    fun matchesManifest(file: File, manifest: UpdateManifest): Boolean =
        file.length() == manifest.size && sha256(file).equals(manifest.sha256, ignoreCase = true)

    /** 署名者が1人以上いて、全員が同じか。 */
    fun sameSigners(own: Set<String>, candidate: Set<String>): Boolean =
        own.isNotEmpty() && candidate == own

    /**
     * Android に APK の中身を読ませ、パッケージ名・版・署名が、いまのアプリと案内に合うことを確かめる。
     * 署名が「同じ」であることを見る。鍵を入れ替える（ローテーション）ときは、ここを見直すこと。
     */
    fun verifyForInstall(context: Context, file: File, manifest: UpdateManifest): Result<Unit> =
        runCatching {
            val pm = context.packageManager
            val archive = archiveInfo(pm, file) ?: error("apk_unreadable")
            check(archive.packageName == context.packageName) { "wrong_package" }
            check(longVersionCode(archive) == manifest.versionCode.toLong()) { "wrong_version" }
            val own = signers(pm.getPackageInfo(context.packageName, signatureFlag()))
            check(sameSigners(own, signers(archive))) { "different_signature" }
        }

    @Suppress("DEPRECATION")
    private fun archiveInfo(pm: PackageManager, file: File) =
        pm.getPackageArchiveInfo(file.absolutePath, signatureFlag())

    @Suppress("DEPRECATION")
    private fun signatureFlag(): Int =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) PackageManager.GET_SIGNING_CERTIFICATES
        else PackageManager.GET_SIGNATURES

    @Suppress("DEPRECATION")
    private fun longVersionCode(info: android.content.pm.PackageInfo): Long =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.longVersionCode else info.versionCode.toLong()

    @Suppress("DEPRECATION")
    private fun signers(info: android.content.pm.PackageInfo): Set<String> {
        val certificates =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P)
                info.signingInfo?.apkContentsSigners?.toList().orEmpty()
            else info.signatures?.toList().orEmpty()
        return certificates
            .map { hex(MessageDigest.getInstance("SHA-256").digest(it.toByteArray())) }
            .toSet()
    }
}
