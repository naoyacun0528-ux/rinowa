package blog.nextlab.echo.data

/** ディスクを読めていない間は閉じる。メインスレッドの参照はメモリだけで答える。 */
internal class RetirementFence {
    @Volatile private var retired: Set<String>? = null
    val ready: Boolean
        get() = retired != null

    fun blocked(hash: String): Boolean = retired?.contains(hash) ?: true

    @Synchronized
    fun initialize(load: () -> Set<String>) {
        if (retired == null) retired = load().toSet()
    }

    @Synchronized
    fun mark(hash: String) {
        check(ready)
        retired = retired!! + hash
    }

    @Synchronized
    fun cancel(hash: String) {
        check(ready)
        retired = retired!! - hash
    }
}
