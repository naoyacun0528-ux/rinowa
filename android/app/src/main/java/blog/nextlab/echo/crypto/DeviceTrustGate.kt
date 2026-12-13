package blog.nextlab.echo.crypto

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
    private val ed25519: String = "",
) {
    val trust = MutableStateFlow(DeviceTrust.Checking)

    /** 確認済みかをサーバーに聞く。確認済みと分かった端末は、次の起動からは聞かない。 このアカウントで最初の端末は、守る相手がいないので、サーバーがその場で確認済みにする。 */
    suspend fun ensure() {
        if (trust.value == DeviceTrust.Trusted) return
        if (withContext(Dispatchers.IO) { store.trusted(device, curve) }) {
            trust.value = DeviceTrust.Trusted
            return
        }
        trust.value = DeviceTrust.Checking
        trust.value =
            try {
                if (verification.status(device, curve, ed25519)) DeviceTrust.Trusted
                else DeviceTrust.Needed
            } catch (cancelled: kotlinx.coroutines.CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                CryptoProblems.record("device/status", failure)
                DeviceTrust.Failed
            }
        if (trust.value == DeviceTrust.Trusted) remember()
    }

    private suspend fun remember() = withContext(Dispatchers.IO) { store.remember(device, curve) }

    /** 一覧に出す名前だけをサーバーへ伝える。失敗しても使い続けてよい（次の起動でまた伝える）。 */
    suspend fun describe() {
        try {
            verification.status(device, curve, ed25519)
        } catch (cancelled: kotlinx.coroutines.CancellationException) {
            throw cancelled
        } catch (failure: Exception) {
            CryptoProblems.record("device/describe", failure)
        }
    }

    /** 別の端末から取り消された。覚えていた確認済みを忘れ、メールの確認に戻す。 */
    suspend fun forget() {
        trust.value = DeviceTrust.Needed
        withContext(Dispatchers.IO) { store.forget(device, curve) }
    }

    suspend fun list(): List<TrustedDevice> = verification.list(device, curve)

    suspend fun revoke(target: String): Boolean = verification.revoke(device, curve, target)

    /** 登録メールへコードを送らせる。返すのは次に送れるまでの秒数。 */
    suspend fun sendCode(): Int = verification.request(device, curve)

    suspend fun submitCode(code: String): CodeCheck {
        val result = verification.verify(device, curve, code.trim(), ed25519)
        if (result is CodeCheck.Verified) {
            trust.value = DeviceTrust.Trusted
            remember()
        }
        return result
    }
}
