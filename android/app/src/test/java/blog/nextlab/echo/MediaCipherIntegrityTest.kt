package blog.nextlab.echo

import blog.nextlab.echo.media.MediaCipher
import java.nio.ByteBuffer
import java.nio.file.Files
import org.junit.Assert.*
import org.junit.Test

class MediaCipherIntegrityTest {
    @Test
    fun streamingCipherRejectsTamperingWrongKeyAndTruncationAndSeeksAcrossSegments() {
        val directory = Files.createTempDirectory("rinowa-media-test").toFile()
        try {
            val sealed = directory.resolve("sealed")
            val key = ByteArray(32) { it.toByte() }
            val bytes = ByteArray(2_097_105) { (it % 251).toByte() }
            MediaCipher.seal(bytes, sealed, key)
            assertArrayEquals(bytes, MediaCipher.open(sealed, key).use { it.readBytes() })
            for (position in listOf(0, 1_048_520, 1_048_521, bytes.size - 100)) {
                sealed.inputStream().channel.use { source ->
                    MediaCipher.openSeekable(source, key).use { channel ->
                        channel.position(position.toLong())
                        val buffer = ByteBuffer.allocate(100)
                        while (buffer.hasRemaining() && channel.read(buffer) >= 0) {}
                        assertArrayEquals(
                            bytes.copyOfRange(position, position + 100),
                            buffer.array(),
                        )
                    }
                }
            }
            fun rejected() = runCatching {
                MediaCipher.open(sealed, key).use { it.readBytes() }
            }.isFailure
            assertTrue(
                runCatching { MediaCipher.open(sealed, ByteArray(32)).use { it.readBytes() } }
                    .isFailure
            )
            val encrypted = sealed.readBytes()
            sealed.writeBytes(encrypted.copyOf(encrypted.size - 1))
            assertTrue(rejected())
            encrypted[encrypted.lastIndex] = (encrypted.last().toInt() xor 1).toByte()
            sealed.writeBytes(encrypted)
            assertTrue(rejected())
        } finally {
            directory.listFiles()?.forEach { it.delete() }
            directory.delete()
        }
    }
}
