package blog.nextlab.echo.data

import kotlinx.coroutines.flow.channelFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** サーバーに問い合わせる前に、保存済みの情報を出す。更新は人ごとに別々に行う。 */
internal fun <K, V> cachedProfileUpdates(
    ids: Collection<K>,
    readCache: suspend (Collection<K>) -> Map<K, V>,
    readRemote: suspend (K) -> V?,
) = channelFlow {
    val unique = ids.distinct()
    var current = readCache(unique)
    send(current)
    val gate = Mutex()
    unique.forEach { id ->
        launch {
            val fresh = readRemote(id) ?: return@launch
            gate.withLock {
                current = current + (id to fresh)
                send(current)
            }
        }
    }
}
