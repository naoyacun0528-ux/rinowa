package blog.nextlab.echo.ui.chat

/** 実時間の窓で遅延を測る。60/90/120Hzで判定時間を変えない。 */
internal class ScrollFrameBudget {
    private var warmupNs = 100_000_000L
    private var sampledNs = 0L
    private var lateNs = 0L

    fun record(durationNs: Long, deadlineNs: Long): Boolean {
        if (deadlineNs <= 0 || durationNs < 0) return false
        val elapsed = maxOf(durationNs, deadlineNs)
        if (warmupNs > 0) {
            warmupNs -= elapsed
            return false
        }
        sampledNs += elapsed
        if (durationNs > deadlineNs + deadlineNs / 4) lateNs += elapsed
        if (sampledNs < 500_000_000L) return false
        val simplify = lateNs * 3 >= sampledNs
        sampledNs = 0L
        lateNs = 0L
        return simplify
    }
}
