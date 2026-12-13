package blog.nextlab.echo

import android.content.Context
import android.net.Uri
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSpec
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import blog.nextlab.echo.media.*
import java.io.File
import java.io.IOException
import java.nio.channels.SeekableByteChannel
import java.util.UUID
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Media3が実際に呼ぶDataSource経路。通信や個人の動画を使わずシークと認証を検査する。 */
@UnstableApi
@RunWith(AndroidJUnit4::class)
class EncryptedMediaSourceTest {
    @Test
    fun seekEndCloseAndTamperUseProductionDataSource() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val directory =
            File(context.cacheDir, "synthetic-video-${UUID.randomUUID()}").apply { mkdirs() }
        try {
            val bytes = ByteArray((2 shl 20) + 77) { (it % 251).toByte() }
            val plain = File(directory, "plain").apply { writeBytes(bytes) }
            val sealed = File(directory, "sealed")
            val key = MediaCipher.newKey()
            MediaCipher.seal(plain, sealed, key)
            fun channel(): SeekableByteChannel = sealed.inputStream().channel
            val source = EncryptedMediaSource(::channel, key)
            val position = (1L shl 20) + 5
            assertEquals(
                50L,
                source.open(
                    DataSpec.Builder()
                        .setUri(Uri.parse("fixture:video"))
                        .setPosition(position)
                        .setLength(50)
                        .build()
                ),
            )
            val output = ByteArray(50)
            assertEquals(50, source.read(output, 0, 50))
            assertArrayEquals(bytes.copyOfRange(position.toInt(), position.toInt() + 50), output)
            assertEquals(C.RESULT_END_OF_INPUT, source.read(output, 0, 1))
            source.close()
            assertNull(source.uri)
            assertThrows(IOException::class.java) { source.read(output, 0, 1) }
            assertThrows(IOException::class.java) {
                source.open(
                    DataSpec.Builder()
                        .setUri(Uri.parse("fixture:video"))
                        .setPosition(bytes.size.toLong() + 1)
                        .build()
                )
            }
            // 最後の認証タグを変更し、ファイルの長さは維持する。
            val broken = sealed.readBytes()
            broken[broken.lastIndex] = (broken.last().toInt() xor 2).toByte()
            sealed.writeBytes(broken)
            assertThrows(IOException::class.java) {
                source.open(
                    DataSpec.Builder()
                        .setUri(Uri.parse("fixture:video"))
                        .setPosition(bytes.size.toLong() - 1)
                        .build()
                )
                source.read(output, 0, 1)
            }
            source.close()
        } finally {
            assertTrue(directory.deleteRecursively())
        }
    }
}
