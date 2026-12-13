package blog.nextlab.echo.direct

import kotlinx.coroutines.*
import org.json.JSONObject

/**
 * Direct-2 の試作。SDK の身元と経路の結び付けができるまで、本番の会話にはつながない。
 */
internal class DirectRouteExperiment(
    private val scope: CoroutineScope,
    private val cloudCommit: suspend (Envelope) -> Unit,
    private val directReceipt: suspend (PeerLink, Envelope) -> Boolean,
    // 経路の trustForTesting() は、この方針の正しい実装にはならない。
    private val authorize: suspend (PeerLink, Envelope) -> Boolean = { _, _ -> false },
    private val outcome: (Outcome) -> Unit = {},
    private val budgetMs: Long = 1000,
) {
    class Envelope(val conversation: String, val messageId: String, val ciphertext: String) {
        init {
            require(
                conversation.isNotBlank() &&
                    conversation.length <= 128 &&
                    messageId.isNotBlank() &&
                    messageId.length <= 128
            )
            require(ciphertext.toByteArray().size <= 65_536)
            val value =
                try {
                    JSONObject(ciphertext)
                }
                // JSONの文法不正も、他の封筒検証と同じ入力エラーとして返す。
                catch (error: org.json.JSONException) {
                    throw IllegalArgumentException("invalid_direct_envelope", error)
                }
            require(
                value.optString("algorithm") == "m.megolm.v1.aes-sha2" &&
                    value.optString("ciphertext").isNotEmpty()
            )
            require(
                value.optString("session_id").isNotEmpty() &&
                    value.optString("sender_key").isNotEmpty()
            )
        }

        override fun toString() = "DirectEnvelope(bytes=${ciphertext.toByteArray().size})"
    }

    enum class Outcome {
        Rejected,
        Received,
        TimedOut,
        Failed,
    }

    /** クラウドでの確定は Direct を待たない。クラウドへの書き込みに失敗したら、同じIDでやり直す。 */
    suspend fun commit(envelope: Envelope, peer: PeerLink? = null): Result<Unit> {
        if (peer != null)
            scope.launch {
                val result =
                    try {
                        withTimeout(budgetMs) {
                            if (!authorize(peer, envelope)) Outcome.Rejected
                            else if (directReceipt(peer, envelope)) Outcome.Received
                            else Outcome.Failed
                        }
                    } catch (_: TimeoutCancellationException) {
                        Outcome.TimedOut
                    } catch (error: CancellationException) {
                        throw error
                    } catch (_: Exception) {
                        Outcome.Failed
                    }
                outcome(result)
            }
        return try {
            cloudCommit(envelope)
            Result.success(Unit)
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            Result.failure(error)
        }
    }
}

/** 抑えるのは、重複して届いたときの演出だけ。クラウドの時刻・既読・取り消しは必ず反映する。 */
internal class DirectArrivalWindow(private val owner: String, private val limit: Int = 2048) {
    private val seen = LinkedHashSet<Pair<String, String>>()
    private var retired = false

    init {
        require(limit in 1..4096)
    }

    @Synchronized
    fun firstArrival(account: String, conversation: String, id: String): Boolean {
        if (retired || account != owner) return false
        val fresh = seen.add(conversation to id)
        while (seen.size > limit) seen.remove(seen.first())
        return fresh
    }

    @Synchronized
    fun retire() {
        retired = true
        seen.clear()
    }
}
