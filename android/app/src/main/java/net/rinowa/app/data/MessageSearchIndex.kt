package net.rinowa.app.data

import android.content.Context
import net.rinowa.app.core.model.ConversationId
import net.rinowa.app.core.model.UserId
import net.rinowa.app.crypto.CryptoProblems
import java.io.File
import java.security.MessageDigest
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/** 検索に掛かる1通。本文のあるメッセージだけ。 */
data class SearchRow(val id: String, val sender: String, val sentAt: Long, val text: String)

/** [MessageRepository.searchable] が読んできたもの。 */
class SearchBatch(
    val rows: List<SearchRow>,
    /** まだ鍵が無くて開けなかった id。次の機会に読み直す。 */
    val pending: List<String>,
    /** 前回より後に送信を取り消された id。 */
    val gone: Set<String>,
    val through: Long,
)

/**
 * 検索のための、復号済み本文の控え。
 *
 * サーバーは本文を読めないので、検索は端末の中でするしかない。会話ごとに1ファイルで、
 * 端末の鍵で封をして置く。初回だけ全部読み、2回目からは新着と取り消しの分だけ読む。
 *
 * 容量は写真・動画と同じ仕組みで抑える（[MediaBudget]）。上限は空き容量から決まり、超えたら
 * 長く使っていない会話から捨てる。捨てた会話は、次に検索したときに読み直す。
 */
class MessageSearchIndex(context: Context, private val owner: UserId) {
    private val context = context.applicationContext
    private class State(
        val rows: List<SearchRow>,
        val pending: List<String>,
        val through: Long,
        val checkedAt: Long,
    )

    private val cipher = LocalDataCipher(context)
    private val directory = directory(context, owner)

    private fun file(conversation: ConversationId) = File(directory, hash(conversation.value))

    private fun scope(conversation: ConversationId) = "search:${owner.value}:${conversation.value}"

    private fun load(conversation: ConversationId): State {
        val file = file(conversation)
        if (!file.isFile) return State(emptyList(), emptyList(), 0, 0)
        return runCatching {
                val json = JSONObject(cipher.open(file.readText(), scope(conversation)))
                val rows = json.getJSONArray("rows")
                val pending = json.getJSONArray("pending")
                State(
                    (0 until rows.length()).map {
                        val row = rows.getJSONObject(it)
                        SearchRow(row.getString("i"), row.getString("s"), row.getLong("t"), row.getString("b"))
                    },
                    (0 until pending.length()).map { pending.getString(it) },
                    json.getLong("through"),
                    json.getLong("checked"),
                )
            }
            .onFailure { CryptoProblems.record("search/read", it) }
            // 読めない控えは、最初から作り直す。
            .getOrDefault(State(emptyList(), emptyList(), 0, 0))
    }

    private fun save(conversation: ConversationId, state: State) {
        directory.mkdirs()
        val rows = JSONArray()
        state.rows.forEach {
            rows.put(JSONObject().put("i", it.id).put("s", it.sender).put("t", it.sentAt).put("b", it.text))
        }
        val body =
            JSONObject()
                .put("rows", rows)
                .put("pending", JSONArray(state.pending))
                .put("through", state.through)
                .put("checked", state.checkedAt)
        val staged = File(directory, file(conversation).name + ".part")
        staged.writeText(cipher.seal(body.toString(), scope(conversation)))
        check(staged.renameTo(file(conversation))) { "search_index_write_failed" }
    }

    /** 端末にある分だけ。通信しない。 */
    suspend fun stored(conversation: ConversationId): List<SearchRow> =
        withContext(Dispatchers.IO) { load(conversation).rows }

    /** 上限を超えた分を捨てる。写真と動画の枠の4分の1まで。 */
    suspend fun trim() =
        withContext(Dispatchers.IO) {
            MediaBudget.prune(directory, MediaBudget.bytesFor(context) / 4)
        }

    /** 新着と取り消しを取り込んだ結果。つながらなければ、端末にある分を返す。 */
    suspend fun refresh(conversation: ConversationId, messages: MessageRepository): List<SearchRow> =
        withContext(Dispatchers.IO) {
            val old = load(conversation)
            // 端末の時計が少し進んでいても、取り消しを聞き漏らさない。
            val checkedAt = System.currentTimeMillis() - 5 * 60_000
            try {
                val retry = old.pending.take(100)
                val batch = messages.searchable(conversation, owner, old.through, retry, old.checkedAt)
                val rows =
                    (old.rows + batch.rows)
                        .associateBy { it.id }
                        .values
                        .filter { it.id !in batch.gone }
                        .sortedBy { it.sentAt }
                val pending = (old.pending.drop(retry.size) + batch.pending - batch.gone).distinct()
                save(conversation, State(rows, pending, batch.through, checkedAt))
                rows
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                CryptoProblems.record("search/refresh", error)
                old.rows
            }
        }

    companion object {
        private fun hash(value: String) =
            MessageDigest.getInstance("SHA-256")
                .digest(value.toByteArray())
                .joinToString("") { "%02x".format(it) }

        private fun directory(context: Context, owner: UserId) =
            File(context.filesDir, "search/" + hash(owner.value))

        fun erase(context: Context, owner: UserId) {
            val directory = directory(context, owner)
            check(!directory.exists() || directory.deleteRecursively()) { "search_cleanup_failed" }
        }
    }
}
