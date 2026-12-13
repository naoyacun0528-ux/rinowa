package blog.nextlab.echo.direct

import java.nio.ByteBuffer
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.*

/** 実験用の作り物の通信だけ。送信の処理が終わっても、相手が受け取ったことにはならない。 */
class DirectProbe(private val transport: DirectTransport) {
    data class Receipt(val bytes: Int, val roundTripMs: Double)

    private data class Waiting(
        val endpoint: String,
        val packet: ByteArray,
        val done: CompletableDeferred<Unit>,
    )

    private val waiting = ConcurrentHashMap<String, Waiting>()
    val requests = java.util.concurrent.atomic.AtomicInteger()

    suspend fun measure(peer: AuthenticatedPeer, bytes: Int, timeoutMs: Long = 8_000): Receipt {
        require(bytes in 1..MAX_BYTES)
        val nonce = ByteArray(16).also { SecureRandom().nextBytes(it) }
        val packet =
            ByteBuffer.allocate(HEADER + bytes)
                .putInt(MAGIC)
                .put(0)
                .put(nonce)
                .putInt(bytes)
                .apply { repeat(bytes) { put(pattern(it)) } }
                .array()
        val key = key(nonce)
        val done = CompletableDeferred<Unit>()
        waiting[key] = Waiting(peer.endpointId, packet, done)
        val start = System.nanoTime()
        try {
            withTimeout(timeoutMs) {
                transport.send(peer, packet).getOrThrow()
                done.await()
            }
            return Receipt(bytes, (System.nanoTime() - start) / 1_000_000.0)
        } finally {
            waiting.remove(key)
        }
    }

    /** 上限つきの返事に入れるのはハッシュだけ。受け取った中身は入れない。 */
    suspend fun receive(payload: DirectPayload): Boolean {
        val bytes = payload.bytes
        if (bytes.size < HEADER || bytes.size > HEADER + MAX_BYTES) return false
        val input = ByteBuffer.wrap(bytes)
        if (input.int != MAGIC) return false
        val kind = input.get().toInt()
        val nonce = ByteArray(16).also { input.get(it) }
        val size = input.int
        if (size !in 1..MAX_BYTES) return false
        if (kind == 0) {
            if (
                bytes.size != HEADER + size ||
                    (0 until size).any { bytes[HEADER + it] != pattern(it) }
            )
                return false
            val response =
                ByteBuffer.allocate(HEADER + 32)
                    .putInt(MAGIC)
                    .put(1)
                    .put(nonce)
                    .putInt(size)
                    .put(MessageDigest.getInstance("SHA-256").digest(bytes))
                    .array()
            transport
                .send(
                    transport.trustForTesting(
                        PeerLink(payload.fromEndpointId, transport.capabilities.tier)
                    ),
                    response,
                )
                .getOrThrow()
            requests.incrementAndGet()
            return true
        }
        if (kind != 1 || bytes.size != HEADER + 32) return false
        val pending = waiting[key(nonce)] ?: return false
        if (pending.endpoint != payload.fromEndpointId || pending.packet.size != HEADER + size)
            return false
        if (
            !MessageDigest.isEqual(
                bytes.copyOfRange(HEADER, bytes.size),
                MessageDigest.getInstance("SHA-256").digest(pending.packet),
            )
        )
            return false
        pending.done.complete(Unit)
        return true
    }

    companion object {
        private const val MAGIC = 0x52445031 // RDP1。メッセージの形式とは別。
        private const val HEADER = 25
        const val MAX_BYTES = 16_384

        private fun pattern(index: Int) = ((index * 31 + 17) and 255).toByte()

        private fun key(nonce: ByteArray) = nonce.joinToString("") { "%02x".format(it) }
    }
}
