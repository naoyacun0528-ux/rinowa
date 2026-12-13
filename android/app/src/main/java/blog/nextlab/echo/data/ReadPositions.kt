package blog.nextlab.echo.data

import blog.nextlab.echo.core.model.*

/** 確かめた相手の既読の位置は戻らない。欠けた・古い更新で消えることはない。 */
fun mergeReadPositions(known: Map<UserId, Long>, incoming: Map<UserId, Long>): Map<UserId, Long> =
    known.toMutableMap().apply {
        incoming.forEach { (user, through) ->
            if (through > 0) put(user, maxOf(get(user) ?: 0L, through))
        }
    }

fun applyReadPositions(
    list: List<Message>,
    others: List<UserId>,
    positions: Map<UserId, Long>,
): List<Message> {
    if (others.isEmpty()) return list
    val through = others.minOf { positions[it] ?: 0L }
    return list.map { row ->
        if (
            through > 0 &&
                row.isOutgoing &&
                row.timestampMs > 0 &&
                row.timestampMs <= through &&
                row.status != MessageStatus.Sending &&
                row.status != MessageStatus.Failed
        )
            row.copy(status = MessageStatus.Read)
        else row
    }
}
