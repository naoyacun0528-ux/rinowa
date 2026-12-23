package net.rinowa.app.crypto

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.withContext

/**
 * この端末がメールの認証コードで確認済みかを扱う。確認済みの端末だけが鍵を公開でき、アプリに入れる。
 *
 * [device] と [curve] はこの端末の ID と公開鍵。サーバーへ送るのはこの2つと、本人が打ったコードだけ。
 */
internal class DeviceTrustGate(
    private val store: DeviceTrustStore,
    private val verification: DeviceVerificationClient,
    private val device: String,
    private val curve: String,
    private val ed25519: String,
    private val proof: SignInProof,
) {
    val trust = MutableStateFlow(DeviceTrust.Checking)

    /** 確認済みかをサーバーに聞く。確認済みと分かった端末は、次の起動からは聞かない。 このアカウントで最初の端末は、守る相手がいないので、サーバーがその場で確認済みにする。 */
    suspend fun ensure() {
        if (trust.value == DeviceTrust.Trusted) return
        if (withContext(Dispatchers.IO) { store.trusted(device, curve) }) {
            trust.value = seal()
            return
        }
        trust.value = DeviceTrust.Checking
        trust.value =
            try {
                val reply = verification.statusWithSecret(device, curve, ed25519)
                if (reply.verified) {
                    remember(reply.secret)
                    seal()
                } else DeviceTrust.Needed
            } catch (cancelled: kotlinx.coroutines.CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                CryptoProblems.record("device/status", failure)
                DeviceTrust.Failed
            }
    }

    /** ログインの証明に、この端末の印を付ける。[sealSession] を参照。 */
    private suspend fun seal(): DeviceTrust =
        sealSession(proof, device, ::currentSecret) { verification.session(device, curve, it) }
            .also {
                if (it == DeviceTrust.Trusted) withContext(Dispatchers.IO) { store.rememberSession() }
            }

    /** 本人確認やログイン方法の追加で、証明が新しくなったあとに呼ぶ。 */
    suspend fun renewSession() {
        check(seal() == DeviceTrust.Trusted) { "device_session" }
    }

    private suspend fun remember(secret: String = "") =
        withContext(Dispatchers.IO) { store.remember(device, curve, secret) }

    private suspend fun currentSecret(): String =
        withContext(Dispatchers.IO) { store.secret(device, curve) }

    /**
     * 名前を伝え、サーバーでも確認済みかを聞く。
     *
     * 記録が無くなっていれば、鍵を公開できず、誰からも届かない端末になっている。記録が1台も無いアカウントでは、
     * ここで合言葉が新しく発行されるので、必ず保存する。
     */
    suspend fun recheck(): Boolean {
        val reply = verification.statusWithSecret(device, curve, ed25519)
        if (reply.verified && reply.secret.isNotEmpty()) remember(reply.secret)
        return reply.verified
    }

    /** [recheck] と同じ。つながらないときは、確認済みのまま使い続けてよい。 */
    suspend fun describe(): Boolean {
        try {
            // 圏外で開いた端末は、印をまだ確かめていない。ここで付ける。
            return recheck() && seal() != DeviceTrust.Needed
        } catch (cancelled: kotlinx.coroutines.CancellationException) {
            throw cancelled
        } catch (failure: Exception) {
            CryptoProblems.record("device/describe", failure)
            return true
        }
    }

    /** 別の端末から取り消された。覚えていた確認済みを忘れ、メールの確認に戻す。 */
    suspend fun forget() {
        trust.value = DeviceTrust.Needed
        withContext(Dispatchers.IO) { store.forget(device, curve) }
    }

    suspend fun list(): List<TrustedDevice> = verification.list(device, curve, currentSecret())

    suspend fun revoke(target: String): Boolean =
        verification.revoke(device, curve, target, currentSecret())

    suspend fun unregisterPush(pushDevice: String): Boolean =
        verification.unregisterPush(device, curve, pushDevice, currentSecret())

    /**
     * 端末の記録を消せる状態か。何かを消し始める前に呼ぶ。
     * 前回の退会が途中で止まっていると、この端末の記録ごと消えている。聞き直せば、サーバーが登録し直す。
     */
    suspend fun canErase(): Boolean = canList() || (recheck() && canList())

    private suspend fun canList(): Boolean =
        try {
            list()
            true
        } catch (refused: DeviceVerificationException) {
            if (refused.status != 403) throw refused
            false
        }

    /** 退会の最後。[reauthenticated] は、本人確認の直後の証明。 */
    suspend fun deleteAccount(reauthenticated: String) =
        verification.deleteAccount(device, curve, currentSecret(), reauthenticated)

    /** 登録メールへコードを送らせる。返すのは次に送れるまでの秒数。 */
    suspend fun sendCode(): Int = verification.request(device, curve)

    suspend fun submitCode(code: String): CodeCheck {
        val reply = verification.verifyWithSecret(device, curve, code.trim(), ed25519)
        if (reply.result is CodeCheck.Verified) {
            remember(reply.secret)
            trust.value = seal()
        }
        return reply.result
    }
}
