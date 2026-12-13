package blog.nextlab.echo.crypto

import org.json.JSONObject

/** SDKが封じた鍵の分割転送。異なる要求や矛盾した断片を混ぜて取り込まない。 */
internal class HistoryParts {
    private class Transfer(
        val total: Int,
        val password: String,
        val parts: MutableMap<Int, String> = mutableMapOf(),
    )

    private val transfers = linkedMapOf<String, Transfer>()

    fun clear() {
        transfers.clear()
    }

    fun accept(value: JSONObject, request: String): Pair<String, String>? {
        if (value.optString("request") != request) return null
        val id = value.optString("transfer")
        val total = value.opt("total") as? Int ?: return null
        val index = value.opt("index") as? Int ?: return null
        val password = value.optString("password")
        val part = value.optString("part")
        if (
            id.isEmpty() ||
                id.length > 100 ||
                total !in 1..LIMIT ||
                index !in 0 until total ||
                password.length != 64 ||
                part.length > CHUNK
        )
            return null
        val transfer =
            transfers[id]
                ?: Transfer(total, password).also {
                    if (transfers.size >= 3) transfers.remove(transfers.keys.first())
                    transfers[id] = it
                }
        if (transfer.total != total || transfer.password != password) return null
        if (transfer.parts[index]?.let { it != part } == true) {
            transfers.remove(id)
            return null
        }
        transfer.parts[index] = part
        if (transfer.parts.size != total) return null
        transfers.remove(id)
        return (0 until total).joinToString("") { transfer.parts.getValue(it) } to password
    }

    companion object {
        const val EVENT = "blog.nextlab.rinowa.history.v1"
        const val KIND = "history-sync-v1"
        const val CHUNK = 35000
        const val LIMIT = 256
    }
}
