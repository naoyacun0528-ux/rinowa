package blog.nextlab.echo

import android.os.Handler
import android.os.HandlerThread
import android.view.Surface
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.EGLSurfaceTexture
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import blog.nextlab.echo.media.EncryptedMediaSource
import blog.nextlab.echo.media.MediaCipher
import java.io.File
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** 合成MP4を本番の復号DataSourceからExoPlayerへ渡し、実デコードとシークを確かめる。 */
@UnstableApi
@RunWith(AndroidJUnit4::class)
class EncryptedMediaPlaybackTest {
    @Test
    fun encryptedVideoRendersAfterSeekAndReachesEnd() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val directory =
            File(context.cacheDir, "synthetic-playback-${UUID.randomUUID()}").apply { mkdirs() }
        val key = MediaCipher.newKey()
        var player: ExoPlayer? = null
        var texture: EGLSurfaceTexture? = null
        var surface: Surface? = null
        val renderThread = HandlerThread("synthetic-video-render").apply { start() }
        val renderHandler = Handler(renderThread.looper)
        val ready = CountDownLatch(1)
        val frame = CountDownLatch(1)
        val ended = CountDownLatch(1)
        val failure = AtomicReference<PlaybackException?>()
        try {
            val plain = File(directory, "plain.mp4")
            instrumentation.context.assets.open("synthetic-seek.mp4").use { input ->
                plain.outputStream().use(input::copyTo)
            }
            val sealed = File(directory, "encrypted")
            MediaCipher.seal(plain, sealed, key)
            // Media3のEGL実装に画像の消費も任せる。未消費のSurfaceTextureは数フレームで詰まる。
            val initialized = CountDownLatch(1)
            val initializationError = AtomicReference<Exception?>()
            renderHandler.post {
                try {
                    texture =
                        EGLSurfaceTexture(renderHandler) { frame.countDown() }
                            .apply {
                                init(EGLSurfaceTexture.SECURE_MODE_NONE)
                            }
                    surface = Surface(texture!!.surfaceTexture)
                } catch (error: Exception) {
                    initializationError.set(error)
                } finally {
                    initialized.countDown()
                }
            }
            assertTrue("描画先を作れる", initialized.await(20, TimeUnit.SECONDS))
            assertNull("EGLの初期化に失敗しない", initializationError.get())
            instrumentation.runOnMainSync {
                player =
                    ExoPlayer.Builder(context).build().apply {
                        setVideoSurface(surface)
                        addListener(
                            object : Player.Listener {
                                override fun onPlaybackStateChanged(state: Int) {
                                    if (state == Player.STATE_READY) ready.countDown()
                                    if (state == Player.STATE_ENDED) ended.countDown()
                                }

                                override fun onPlayerError(error: PlaybackException) {
                                    failure.set(error)
                                    ready.countDown()
                                    frame.countDown()
                                    ended.countDown()
                                }
                            }
                        )
                        val source =
                            ProgressiveMediaSource.Factory {
                                    EncryptedMediaSource({ sealed.inputStream().channel }, key)
                                }
                                .createMediaSource(
                                    MediaItem.fromUri("https://fixture.invalid/synthetic.mp4")
                                )
                        setMediaSource(source)
                        prepare()
                    }
            }
            assertTrue("再生準備が完了する", ready.await(20, TimeUnit.SECONDS))
            assertNull("復号・形式解析に失敗しない", failure.get())
            instrumentation.runOnMainSync {
                assertTrue("合成動画の長さを読める", player!!.duration in 5900L..6100L)
                player!!.seekTo(3500)
                player!!.play()
            }
            assertTrue("シーク後の映像をデコードする", frame.await(15, TimeUnit.SECONDS))
            assertTrue("最後まで再生できる", ended.await(15, TimeUnit.SECONDS))
            assertNull("シーク後の復号にも失敗しない", failure.get())
        } finally {
            instrumentation.runOnMainSync {
                player?.release()
                surface?.release()
            }
            val released = CountDownLatch(1)
            renderHandler.post {
                try {
                    texture?.release()
                } finally {
                    released.countDown()
                }
            }
            assertTrue("描画資源を解放する", released.await(10, TimeUnit.SECONDS))
            renderThread.quitSafely()
            key.fill(0)
            assertTrue(directory.deleteRecursively())
        }
    }
}
