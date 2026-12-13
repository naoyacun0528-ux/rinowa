package blog.nextlab.echo.data

/** 読んだ順で残す上限付きキャッシュ。写真の参照と否定キャッシュを無制限に抱えない。 */
internal class BoundedMemoryCache<K, V>(
    private val capacity: Int,
    private val payloadBudget: Long = Long.MAX_VALUE,
    private val weight: (V) -> Long = { 1L },
) {
    private data class Entry<V>(val value: V, val bytes: Long)

    private val entries = LinkedHashMap<K, Entry<V>>(16, 0.75f, true)
    private var bytes = 0L

    init {
        require(capacity > 0 && payloadBudget > 0)
    }

    @Synchronized operator fun get(key: K): V? = entries[key]?.value

    @Synchronized
    operator fun set(key: K, value: V) {
        val entry = Entry(value, weight(value).coerceAtLeast(1))
        bytes -= entries.remove(key)?.bytes ?: 0
        entries[key] = entry
        bytes += entry.bytes
        while (entries.size > capacity || bytes > payloadBudget) remove(entries.keys.first())
    }

    @Synchronized fun remove(key: K): V? = entries.remove(key)?.also { bytes -= it.bytes }?.value

    @Synchronized
    fun removeIf(predicate: (K) -> Boolean) {
        entries.keys.filter(predicate).forEach(::remove)
    }

    @Synchronized
    fun clear() {
        entries.clear()
        bytes = 0L
    }
}
