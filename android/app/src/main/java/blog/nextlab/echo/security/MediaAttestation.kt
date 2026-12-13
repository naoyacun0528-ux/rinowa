package blog.nextlab.echo.security

import com.google.firebase.appcheck.FirebaseAppCheck

/** SDKが更新する検証トークンを再利用し、チャンクごとの追加通信を避ける。 */
object MediaAttestation {
    @Volatile private var value: com.google.firebase.appcheck.AppCheckToken? = null
    private var started = false

    @Synchronized
    fun start() {
        if (started) return
        val check = FirebaseAppCheck.getInstance()
        check.addAppCheckListener { value = it }
        started = true
        // 強制検証は配布経路の登録後に有効化する。準備失敗は本文を含めず記録する。
        check
            .getAppCheckToken(false)
            .addOnSuccessListener { value = it }
            .addOnFailureListener {
                blog.nextlab.echo.crypto.CryptoProblems.record("attestation/warm", it)
            }
    }

    fun cachedToken(): String? =
        value?.takeIf { it.expireTimeMillis > System.currentTimeMillis() + 30_000 }?.token
}
