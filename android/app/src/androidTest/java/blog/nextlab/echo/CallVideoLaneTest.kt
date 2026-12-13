package blog.nextlab.echo

import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import blog.nextlab.echo.calls.IceCandidateData
import blog.nextlab.echo.calls.WebRtcSession
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** 手元の作り物の相手だけ。カメラ・画面共有の許可・アカウント・会話の中身は使わない。 */
@RunWith(AndroidJUnit4::class)
class CallVideoLaneTest {
    @Test
    fun audioCallReservesVideoAndRepeatedChecksKeepNativeSenderAlive() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<android.content.Context>()
        val connectedA = CompletableDeferred<Unit>()
        val connectedB = CompletableDeferred<Unit>()
        lateinit var a: WebRtcSession
        lateinit var b: WebRtcSession
        a =
            WebRtcSession(
                context,
                emptyList(),
                onLocalCandidate = {
                    b.addRemoteCandidate(
                        IceCandidateData(it.sdp, it.sdpMid.orEmpty(), it.sdpMLineIndex)
                    )
                },
                onConnected = { connectedA.complete(Unit) },
                onClosed = {},
            )
        b =
            WebRtcSession(
                context,
                emptyList(),
                onLocalCandidate = {
                    a.addRemoteCandidate(
                        IceCandidateData(it.sdp, it.sdpMid.orEmpty(), it.sdpMLineIndex)
                    )
                },
                onConnected = { connectedB.complete(Unit) },
                onClosed = {},
            )
        try {
            assertTrue(a.start())
            assertTrue(b.start())
            assertNull(a.localVideo)
            assertNull(b.localVideo)
            val offer = a.createOffer()
            assertTrue(
                "offer reserves video sender",
                offer.substringAfter("m=video").contains("a=sendrecv"),
            )
            b.setRemoteDescription("offer", offer)
            val answer = b.createAnswer()
            assertTrue(
                "answer reserves video sender",
                answer.substringAfter("m=video").contains("a=sendrecv"),
            )
            a.setRemoteDescription("answer", answer)
            withTimeout(15_000) {
                connectedA.await()
                connectedB.await()
            }
            repeat(20) {
                assertTrue(a.canShareScreen)
                assertTrue(b.canShareScreen)
            }
            assertNull(a.localVideo)
            assertNull(b.localVideo)
        } finally {
            a.close()
            b.close()
        }
    }
}
