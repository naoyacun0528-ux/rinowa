package blog.nextlab.echo.data

import blog.nextlab.echo.core.model.UserId
import blog.nextlab.echo.core.model.UserProfile

/** この表示用の手がかりを使えるのは、今ログインしているアカウントだけ。 */
internal class WarmProfiles {
    private var owner: UserId? = null
    private var generation = 0L

    class Ticket internal constructor(val owner: UserId, val generation: Long)

    private val rows = LinkedHashMap<UserId, UserProfile>(16, 0.75f, true)

    @Synchronized
    fun ticket(account: UserId?): Ticket? {
        if (account == null) return null
        if (account != owner) {
            rows.clear()
            owner = account
            generation++
        }
        return Ticket(account, generation)
    }

    @Synchronized
    fun get(account: UserId?, ids: Collection<UserId>): Map<UserId, UserProfile> {
        if (account == null || account != owner) return emptyMap()
        return ids.distinct().mapNotNull { id -> rows[id]?.let { id to it } }.toMap()
    }

    @Synchronized
    fun put(ticket: Ticket?, profiles: Map<UserId, UserProfile>) {
        if (ticket == null || ticket.owner != owner || ticket.generation != generation) return
        rows.putAll(profiles)
        while (rows.size > 256) rows.remove(rows.keys.first())
    }

    @Synchronized
    fun forget(account: UserId) {
        if (account == owner) {
            rows.clear()
            owner = null
            generation++
        }
    }
}
