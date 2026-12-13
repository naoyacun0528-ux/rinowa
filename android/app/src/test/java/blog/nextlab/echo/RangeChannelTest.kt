package blog.nextlab.echo

import blog.nextlab.echo.media.*
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.channels.ClosedChannelException
import org.junit.Assert.*
import org.junit.Test

class RangeChannelTest {
    @Test
    fun `seek uses one held window and never returns another position bytes`() {
        val bytes = ByteArray(3 shl 20) { (it % 251).toByte() }
        val ranges = mutableListOf<LongRange>()
        val channel =
            RangeChannel(bytes.size.toLong()) { from, to ->
                ranges += from..to
                bytes.copyOfRange(from.toInt(), to.toInt() + 1)
            }
        channel.position(100)
        val first = ByteBuffer.allocate(20)
        assertEquals(20, channel.read(first))
        assertArrayEquals(bytes.copyOfRange(100, 120), first.array())
        channel.position(150)
        assertEquals(20, channel.read(ByteBuffer.allocate(20)))
        assertEquals(1, ranges.size)
        channel.position(2L shl 20)
        assertEquals(20, channel.read(ByteBuffer.allocate(20)))
        assertEquals(2, ranges.size)
        channel.position(bytes.size.toLong())
        assertEquals(-1, channel.read(ByteBuffer.allocate(1)))
        assertEquals(0, channel.read(ByteBuffer.allocate(0)))
        assertThrows(IllegalArgumentException::class.java) { channel.position(-1) }
        channel.close()
        assertThrows(ClosedChannelException::class.java) { channel.read(ByteBuffer.allocate(1)) }
        assertThrows(ClosedChannelException::class.java) { channel.position(0) }
    }

    @Test
    fun `short oversized and endless range bodies are rejected without whole body buffering`() {
        assertArrayEquals(
            byteArrayOf(1, 2, 3),
            readMediaRange(ByteArrayInputStream(byteArrayOf(1, 2, 3)), 7, 9),
        )
        assertThrows(IOException::class.java) {
            readMediaRange(ByteArrayInputStream(byteArrayOf(1, 2)), 7, 9)
        }
        assertThrows(IOException::class.java) {
            readMediaRange(ByteArrayInputStream(ByteArray(1000000)), 7, 9)
        }
        assertThrows(IOException::class.java) {
            readMediaRange(ByteArrayInputStream(byteArrayOf()), 0, Long.MAX_VALUE)
        }
        assertThrows(IOException::class.java) {
            RangeChannel(100) { _, _ -> byteArrayOf(1) }.read(ByteBuffer.allocate(20))
        }
    }

    @Test
    fun `real Tink random access rejects a corrupted final segment`() {
        val folder = java.nio.file.Files.createTempDirectory("synthetic-media-range").toFile()
        try {
            val plain =
                File(folder, "plain").apply {
                    writeBytes(ByteArray((2 shl 20) + 77) { (it % 251).toByte() })
                }
            val sealed = File(folder, "sealed")
            val key = MediaCipher.newKey()
            MediaCipher.seal(plain, sealed, key)
            var ciphertext = sealed.readBytes()
            fun source() =
                RangeChannel(ciphertext.size.toLong()) { from, to ->
                    ciphertext.copyOfRange(from.toInt(), to.toInt() + 1)
                }
            MediaCipher.openSeekable(source(), key).use { opened ->
                opened.position((1L shl 20) + 5)
                val buffer = ByteBuffer.allocate(50)
                assertEquals(50, opened.read(buffer))
                assertArrayEquals(
                    plain.readBytes().copyOfRange((1 shl 20) + 5, (1 shl 20) + 55),
                    buffer.array(),
                )
            }
            ciphertext[ciphertext.lastIndex] = (ciphertext.last().toInt() xor 1).toByte()
            assertThrows(IOException::class.java) {
                MediaCipher.openSeekable(source(), key).use { opened ->
                    opened.position(plain.length() - 1)
                    opened.read(ByteBuffer.allocate(1))
                }
            }
        } finally {
            assertTrue(folder.deleteRecursively())
        }
    }
}
