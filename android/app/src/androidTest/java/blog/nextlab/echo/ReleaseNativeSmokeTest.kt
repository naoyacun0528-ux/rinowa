package blog.nextlab.echo

import android.content.Context
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import java.io.File
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.matrix.rustcomponents.sdk.crypto.OlmMachine
import org.webrtc.MediaConstraints
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription

/** 縮小済み・デバッグ不可のリリース版で、対応する API の両端で走らせる。 */
@RunWith(AndroidJUnit4::class)
class ReleaseNativeSmokeTest {
    @Test
    fun protectedMatrixStoreKeepsIdentityAndRejectsLostPassword() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val owner = blog.nextlab.echo.core.model.UserId("synthetic-${UUID.randomUUID()}")
        val path = File(context.cacheDir, "protected-smoke-${UUID.randomUUID()}").apply { mkdirs() }
        try {
            val password =
                blog.nextlab.echo.crypto.CryptoStoreProtection.password(context, owner, path)
            assertNotNull(password)
            val keys =
                OlmMachine("@smoke:lowan.local", "SMOKE", path.absolutePath, password).use {
                    it.identityKeys()
                }
            val reopened =
                blog.nextlab.echo.crypto.CryptoStoreProtection.password(context, owner, path)
            assertEquals(password, reopened)
            OlmMachine("@smoke:lowan.local", "SMOKE", path.absolutePath, reopened).use {
                assertEquals(keys, it.identityKeys())
            }
            val wrapped = File(path, "store-password")
            assertFalse(wrapped.readText().contains(password!!))
            wrapped.writeText("invalid")
            assertThrows(IllegalStateException::class.java) {
                blog.nextlab.echo.crypto.CryptoStoreProtection.password(context, owner, path)
            }
            assertEquals("invalid", wrapped.readText())
        } finally {
            assertTrue(path.deleteRecursively())
        }
    }

    @Test
    fun mainActivityStarts() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            scenario.onActivity {
                assertFalse(it.isFinishing)
                assertFalse(it.isDestroyed)
            }
        }
    }

    @Test
    fun webRtcJniCreatesOffer() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        PeerConnectionFactory.initialize(
            PeerConnectionFactory.InitializationOptions.builder(context)
                .createInitializationOptions()
        )
        val factory = PeerConnectionFactory.builder().createPeerConnectionFactory()
        // 受け口はすべて代理で用意する。通信・カメラ・マイクには触れない。
        val observer =
            java.lang.reflect.Proxy.newProxyInstance(
                PeerConnection.Observer::class.java.classLoader,
                arrayOf(PeerConnection.Observer::class.java),
            ) { _, _, _ ->
                null
            } as PeerConnection.Observer
        val peer =
            factory.createPeerConnection(PeerConnection.RTCConfiguration(emptyList()), observer)
        assertNotNull(peer)
        val done = CountDownLatch(1)
        val failure = AtomicReference<String?>()
        try {
            peer!!.createDataChannel("smoke", org.webrtc.DataChannel.Init()).dispose()
            peer.createOffer(
                object : SdpObserver {
                    override fun onCreateSuccess(sdp: SessionDescription) {
                        if (sdp.description.isBlank()) failure.set("empty SDP")
                        done.countDown()
                    }

                    override fun onCreateFailure(reason: String) {
                        failure.set(reason)
                        done.countDown()
                    }

                    override fun onSetSuccess() = Unit

                    override fun onSetFailure(reason: String) = Unit
                },
                MediaConstraints(),
            )
            assertTrue("native SDP callback timed out", done.await(10, TimeUnit.SECONDS))
            assertNull(failure.get())
        } finally {
            peer?.dispose()
            factory.dispose()
        }
    }

    @Test
    fun matrixNativeStoreSurvivesReopen() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val path = File(context.cacheDir, "native-smoke-${UUID.randomUUID()}").apply { mkdirs() }
        try {
            val keys =
                OlmMachine("@smoke:lowan.local", "SMOKE", path.absolutePath, null).use { machine ->
                    assertEquals("SMOKE", machine.deviceId())
                    assertEquals(2, machine.identityKeys().size)
                    assertTrue(machine.outgoingRequests().isNotEmpty())
                    machine.exportRoomKeys("synthetic-test-password", 100000)
                    machine.identityKeys()
                }
            OlmMachine("@smoke:lowan.local", "SMOKE", path.absolutePath, null).use {
                assertEquals(keys, it.identityKeys())
            }
            assertNull(
                blog.nextlab.echo.crypto.CryptoStoreProtection.password(
                    context,
                    blog.nextlab.echo.core.model.UserId("synthetic-legacy"),
                    path,
                )
            )
        } finally {
            assertTrue(path.deleteRecursively())
        }
    }
}
