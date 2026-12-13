package blog.nextlab.echo.crypto

import android.content.Context
import android.util.AtomicFile
import android.util.Base64
import blog.nextlab.echo.core.model.UserId
import blog.nextlab.echo.data.LocalDataCipher
import java.io.File
import java.security.SecureRandom

/** 新規SDK保存庫のパスワードはKeystoreで保護する。既存の端末鍵は作り直さない。 */
internal object CryptoStoreProtection {
    fun password(context: Context, owner: UserId, store: File): String? {
        val file = AtomicFile(File(store, "store-password"))
        val cipher = LocalDataCipher(context)
        val scope = "crypto-store:${owner.value}"
        if (file.baseFile.exists() || File(store, "store-password.bak").exists()) {
            val sealed = file.openRead().use { it.bufferedReader().readText() }
            check(sealed.startsWith(LocalDataCipher.PREFIX)) { "invalid_store_password" }
            return cipher.open(sealed, scope)
        }
        // SDKの公開APIは既存Olmアカウント全体の再暗号化を提供しない。
        // 暗号化指定だけの後付けは既存データを読めなくするので、旧保存庫は保全する。
        if (
            store.listFiles().orEmpty().any {
                it.isFile && it.name != "store-password.new" && it.length() > 0L
            }
        )
            return null
        val random = ByteArray(32).also { SecureRandom().nextBytes(it) }
        val password =
            try {
                Base64.encodeToString(random, Base64.NO_WRAP)
            } finally {
                random.fill(0)
            }
        val output = file.startWrite()
        try {
            output.write(cipher.seal(password, scope).toByteArray(Charsets.UTF_8))
            file.finishWrite(output)
        } catch (error: Throwable) {
            file.failWrite(output)
            throw error
        }
        return password
    }
}
