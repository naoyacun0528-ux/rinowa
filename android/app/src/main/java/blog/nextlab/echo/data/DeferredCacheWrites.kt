package blog.nextlab.echo.data

import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch

/** 積むときはデータベースのロックを取らない。キャッシュが遅くても表示を待たせない。 */
internal class DeferredCacheWrites<K : Any, V : Any>(
    scope: CoroutineScope,
    private val serialize: (() -> Unit) -> Unit,
    private val write: (V) -> Unit,
    private val onFailure: (Throwable) -> Unit,
) {
    private val pending = ConcurrentHashMap<K, V>()
    private val wake = Channel<Unit>(Channel.CONFLATED)

    init {
        scope.launch {
            for (ignored in wake) serialize {
                for ((key, value) in pending.entries.toList()) {
                    if (pending.remove(key, value))
                        runCatching { write(value) }.onFailure(onFailure)
                }
            }
        }
    }

    fun schedule(key: K, value: V) {
        pending[key] = value
        wake.trySend(Unit)
    }

    /** データベースの削除と同じロックの中で呼ぶ。 */
    fun discard(predicate: (V) -> Boolean) {
        pending.entries.removeIf { predicate(it.value) }
    }
}
