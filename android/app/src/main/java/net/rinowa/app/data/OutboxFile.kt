package net.rinowa.app.data

import android.content.Context
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import net.rinowa.app.core.model.ConversationId
import net.rinowa.app.core.model.MessageId
import net.rinowa.app.core.model.UserId
import org.json.JSONArray
import org.json.JSONObject

/** 送信待ちの控え。アカウントごとに1ファイルで、端末の鍵で封をして置く。本文と写真の鍵が入るため。 */
class OutboxFile(context: Context) : SendQueue.Store {
    private val cipher = LocalDataCipher(context)
    private val retirement = AccountRetirement(context)
    private val directory = File(context.filesDir, "outbox")

    private fun file(owner: UserId): File {
        val name =
            MessageDigest.getInstance("SHA-256").digest(owner.value.toByteArray()).joinToString("") {
                "%02x".format(it)
            }
        return File(directory, name)
    }

    private fun scope(owner: UserId) = "outbox:${owner.value}"

    @Synchronized
    override fun read(owner: UserId): List<OutgoingMessage> {
        val source = file(owner)
        if (!source.exists() || retirement.retired(owner)) return emptyList()
        return runCatching { decodeOutbox(cipher.open(source.readText(), scope(owner)), owner) }
            // 読めない控えのために、これから書くものまで送れなくしない。
            .onFailure { net.rinowa.app.crypto.CryptoProblems.record("outbox/read", it) }
            .getOrDefault(emptyList())
    }

    @Synchronized
    override fun write(owner: UserId, items: List<OutgoingMessage>) {
        val target = file(owner)
        if (items.isEmpty()) {
            target.delete()
            return
        }
        check(directory.mkdirs() || directory.isDirectory)
        val temporary = File(directory, target.name + ".writing")
        // 退会の消去と競合しても、消したあとに書き戻さない。
        retirement.writeIfActive(owner) {
            try {
                FileOutputStream(temporary).use { out ->
                    out.write(cipher.seal(encodeOutbox(items), scope(owner)).toByteArray(Charsets.UTF_8))
                    out.fd.sync()
                }
                check(temporary.renameTo(target)) { "outbox_save_failed" }
            } finally {
                temporary.delete()
            }
        }
    }

    @Synchronized
    fun erase(owner: UserId) {
        val target = file(owner)
        for (each in listOf(target, File(directory, target.name + ".writing")))
            check(each.delete() || !each.exists()) { "outbox_cleanup_failed" }
    }
}

internal fun encodeOutbox(items: List<OutgoingMessage>): String =
    JSONArray()
        .apply {
            for (item in items)
                put(
                    JSONObject()
                        .put("id", item.id.value)
                        .put("conversation", item.conversation.value)
                        .put("members", JSONArray(item.members.map { it.value }))
                        .put("envelope", item.envelope)
                        .put("writtenAt", item.writtenAt)
                        .apply { item.sealed?.let { put("sealed", it) } }
                        .put("handedOver", item.handedOver)
                        .put("state", item.state.name)
                        .put("silent", item.silent)
                )
        }
        .toString()

internal fun decodeOutbox(text: String, owner: UserId): List<OutgoingMessage> {
    val rows = JSONArray(text)
    return (0 until rows.length()).map { index ->
        val row = rows.getJSONObject(index)
        val members = row.getJSONArray("members")
        OutgoingMessage(
            id = MessageId(row.getString("id")),
            conversation = ConversationId(row.getString("conversation")),
            owner = owner,
            members = (0 until members.length()).map { UserId(members.getString(it)) },
            envelope = row.getString("envelope"),
            writtenAt = row.getLong("writtenAt"),
            sealed = row.optString("sealed").ifEmpty { null },
            handedOver = row.optBoolean("handedOver"),
            state = OutgoingMessage.State.valueOf(row.getString("state")),
            silent = row.optBoolean("silent"),
        )
    }
}
