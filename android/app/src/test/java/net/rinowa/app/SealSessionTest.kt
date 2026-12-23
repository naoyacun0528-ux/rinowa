package net.rinowa.app

import java.io.IOException
import kotlinx.coroutines.runBlocking
import net.rinowa.app.crypto.DeviceTrust
import net.rinowa.app.crypto.DeviceVerificationException
import net.rinowa.app.crypto.SignInProof
import net.rinowa.app.crypto.sealSession
import org.junit.Assert.*
import org.junit.Test

/** 端末の印の無い証明を、印入りに替えること。替えられないときに、入れてよい端末と確認の要る端末を取り違えないこと。 */
class SealSessionTest {
    private class Proof(var mark: () -> String) : SignInProof {
        val used = mutableListOf<String>()

        override suspend fun device() = mark()

        override suspend fun use(token: String) {
            used += token
        }
    }

    private fun seal(proof: Proof, secret: String = "s", open: (String) -> String = { "token-$it" }) = runBlocking {
        sealSession(proof, "DEV", { secret }, { _, _ -> }) { open(it) }
    }

    @Test
    fun aProofWithoutTheMarkIsExchangedOnce() {
        val plain = Proof { "" }
        assertEquals(DeviceTrust.Trusted, seal(plain))
        assertEquals(listOf("token-s"), plain.used)
        val marked = Proof { "DEV" }
        assertEquals(DeviceTrust.Trusted, seal(marked) { error("もう印がある") })
        assertEquals(emptyList<String>(), marked.used)
        val other = Proof { "OTHER" }
        assertEquals(DeviceTrust.Trusted, seal(other))
        assertEquals(listOf("token-s"), other.used)
    }

    @Test
    fun aDeviceWithoutTheSecretGoesBackToTheMailCheck() {
        assertEquals(DeviceTrust.Needed, seal(Proof { "" }, secret = ""))
        assertEquals(DeviceTrust.Needed, seal(Proof { "" }) { throw DeviceVerificationException(403) })
    }

    @Test
    fun aBadConnectionIsNotMistakenForARevokedDevice() {
        assertEquals(DeviceTrust.Failed, seal(Proof { "" }) { throw IOException("synthetic") })
        assertEquals(DeviceTrust.Failed, seal(Proof { "" }) { throw DeviceVerificationException(503) })
        assertEquals("証明を読めないだけなら、手元の情報で開く", DeviceTrust.Trusted, seal(Proof { throw IOException("offline") }))
    }
}
