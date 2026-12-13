package blog.nextlab.echo.media

import java.io.IOException
import java.io.InputStream
import java.nio.ByteBuffer
import java.nio.channels.ClosedChannelException
import java.nio.channels.SeekableByteChannel

/** 区間の長さを超えて読み込まず、短い応答も受け入れない。 */
internal fun readMediaRange(input: InputStream, from: Long, to: Long): ByteArray {
    val length = to - from + 1
    if (from < 0 || to < from || length !in 1..(4L shl 20)) throw IOException("invalid_media_range")
    val bytes = ByteArray(length.toInt())
    var read = 0
    while (read < bytes.size) {
        val count = input.read(bytes, read, bytes.size - read)
        if (count < 0) throw IOException("truncated_media_range")
        if (count == 0) {
            val one = input.read()
            if (one < 0) throw IOException("truncated_media_range")
            bytes[read++] = one.toByte()
        } else read += count
    }
    if (input.read() != -1) throw IOException("oversized_media_range")
    return bytes
}

/** Tinkの区間取得をHTTPから分離し、シーク・切断・破損を同じ経路で試験する。 */
internal class RangeChannel(
    private val size: Long,
    private val fetch: (Long, Long) -> ByteArray,
) : SeekableByteChannel {

    private var position = 0L
    private var open = true
    private var window: ByteArray = ByteArray(0)
    private var windowStart = -1L

    init {
        require(size >= 0)
    }

    private fun checkOpen() {
        if (!open) throw ClosedChannelException()
    }

    override fun read(destination: ByteBuffer): Int {
        checkOpen()
        if (!destination.hasRemaining()) return 0
        if (position >= size) return -1
        val want = minOf(destination.remaining().toLong(), size - position).toInt()
        if (want <= 0) return 0

        val held =
            windowStart >= 0 &&
                position >= windowStart &&
                position + want <= windowStart + window.size
        if (!held) {
            val from = position
            val to = minOf(size - 1, from + maxOf(want.toLong(), WINDOW) - 1)
            window = fetch(from, to)
            if (window.size.toLong() != to - from + 1)
                throw IOException("invalid_media_range_length")
            windowStart = from
        }

        val offset = (position - windowStart).toInt()
        val available = minOf(want, window.size - offset)
        if (available <= 0) return -1
        destination.put(window, offset, available)
        position += available
        return available
    }

    override fun position(): Long {
        checkOpen()
        return position
    }

    override fun position(newPosition: Long): SeekableByteChannel {
        checkOpen()
        require(newPosition >= 0) { "negative_media_position" }
        position = newPosition
        return this
    }

    override fun size(): Long {
        checkOpen()
        return size
    }

    override fun isOpen(): Boolean = open

    override fun close() {
        open = false
        window = ByteArray(0)
        windowStart = -1
    }

    // 見ている最中のファイルに書き込みは起きない。
    override fun write(source: ByteBuffer): Int = throw UnsupportedOperationException()

    override fun truncate(newSize: Long): SeekableByteChannel =
        throw UnsupportedOperationException()

    private companion object {
        /** 1区間＋その付随分。区間の読み取りが要求1回で済むように。 */
        const val WINDOW = (1L shl 20) + 4096
    }
}
