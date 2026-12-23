package net.rinowa.app.crypto

import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withTimeoutOrNull

/** いまのログインの証明と、それに入っている端末の印。 */
internal interface SignInProof {
    /** 証明に入っている端末ID。印が無ければ空。証明を読めなければ投げる。 */
    suspend fun device(): String

    /** サーバーがくれた、印入りの証明でログインし直す。 */
    suspend fun use(token: String)
}

internal class FirebaseSignInProof(private val auth: FirebaseAuth) : SignInProof {
    override suspend fun device(): String =
        checkNotNull(auth.currentUser) { "signed_out" }
            .getIdToken(false)
            .await()
            .claims["device"] as? String ?: ""

    override suspend fun use(token: String) {
        auth.signInWithCustomToken(token).await()
    }
}

/**
 * ログインの証明を、この端末の印が入ったものに替える。もう入っていれば何もしない。
 *
 * パスワードや Google で直接ログインした証明からは、どのアカウントかしか分からない。印は、合言葉を持つ
 * 確認済みの端末にだけサーバーが付ける。証明を更新しても残るが、ログインし直したときと、退会などの
 * 本人確認のあとは消える。無いと、Rules はこの端末の読み書きを全部断る。
 */
internal suspend fun sealSession(
    proof: SignInProof,
    device: String,
    secret: suspend () -> String,
    report: (String, Exception) -> Unit = CryptoProblems::record,
    open: suspend (secret: String) -> String,
): DeviceTrust {
    val marked =
        try {
            withTimeoutOrNull(READ_PROOF_MS) { proof.device() }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (failure: Exception) {
            report("device/proof", failure)
            null
        }
    // 圏外などで読めない。前に替えてあれば印は残っているので、手元の情報で開く。
    if (marked == null || marked == device) return DeviceTrust.Trusted
    val known = secret()
    if (known.isEmpty()) return DeviceTrust.Needed
    return try {
        proof.use(open(known))
        DeviceTrust.Trusted
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (failure: Exception) {
        report("device/session", failure)
        // 403 は、取り消されたか、合言葉が違う。メールの確認からやり直せば戻れる。
        if (failure is DeviceVerificationException && failure.status == 403) DeviceTrust.Needed
        else DeviceTrust.Failed
    }
}

private const val READ_PROOF_MS = 5_000L
