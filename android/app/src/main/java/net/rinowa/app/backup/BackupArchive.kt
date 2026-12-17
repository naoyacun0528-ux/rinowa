package net.rinowa.app.backup

import net.rinowa.app.core.model.ConversationId
import net.rinowa.app.core.model.MessageContent
import net.rinowa.app.core.model.MessageId
import net.rinowa.app.core.model.UserId
import net.rinowa.app.data.MessageEnvelope
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/**
 * バックアップに何が入り、どう書かれるか。
 *
 * 入るのはメッセージで、メディアは入らない。写真や動画は保管庫から取り直せるが、 メッセージは開く鍵が消えたらどこからも戻らない。なので書庫は会話と、 **その中のメディアへの参照**（id
 * と鍵）を運び、バイト列は運ばない。すでにサーバーに ある動画で他人の15GBを埋めるのは割に合わないし、それこそ人がバックアップを 切る理由になる。
 *
 * 中身を MessageEnvelope で書くのは、メッセージ自身が通るのと同じ形式だから。 符号化器も復号器もテストも1組で済み、写真が復元を生き延びる理由は送信を生き延びる
 * 理由とまったく同じになる。同じものに形式を2つ作れば必ずずれ、そのずれは 誰かが復元する日にだけ現れる。
 *
 * 版の番号は書いて確認する。新しいビルドが書いたファイルは、半分読まずに拒否する。 会話の部分的な復元は、何も戻らないより悪い（うまくいったように見えるから）。
 */
object BackupArchive {

    const val VERSION = 1

    /** 復号済みのメッセージ1件。書き戻される形。 */
    class Entry(
        val conversationId: ConversationId,
        val messageId: MessageId,
        val senderId: UserId,
        val sentAtMs: Long,
        val content: MessageContent,
    )

    /** 会話1つの書き出し結果。[skipped] は、この端末で読めずに入れなかった件数。 */
    class Exported(val entries: List<Entry>, val skipped: Int)

    class Parsed(
        val version: Int,
        val owner: UserId,
        val createdAtMs: Long,
        val entries: List<Entry>,
        val roomKeys: String? = null,
    )

    fun write(
        owner: UserId,
        createdAtMs: Long,
        entries: List<Entry>,
        roomKeys: String? = null,
    ): String {
        val array = JSONArray()
        for (entry in entries) {
            array.put(
                JSONObject()
                    .put(CONVERSATION, entry.conversationId.value)
                    .put(MESSAGE, entry.messageId.value)
                    .put(SENDER, entry.senderId.value)
                    .put(SENT_AT, entry.sentAtMs)
                    // 封の中身をそのまま。MessageEnvelope を参照。
                    .put(CONTENT, MessageEnvelope.seal(entry.content))
            )
        }

        return JSONObject()
            .put(VERSION_KEY, VERSION)
            .put(OWNER, owner.value)
            .put(CREATED_AT, createdAtMs)
            .put(MESSAGES, array)
            .apply { if (roomKeys != null) put("roomKeys", roomKeys) }
            .toString()
    }

    /**
     * 書庫を読む。このビルドが解せるものでなければ null。
     *
     * 必須項目の欠落・型違い・不正な1件・重複も、書庫全体を拒否する。 復元する人にとってはどれも同じ意味で、このファイルはここでは使えない。
     */
    fun read(json: String): Parsed? {
        val root =
            try {
                JSONObject(json)
            } catch (_: JSONException) {
                // swallow-ok: パーサーは不正書庫をnullで拒否し、復元画面が利用者に知らせる。
                return null
            }

        val version = (root.opt(VERSION_KEY) as? Number)?.toLong() ?: return null
        if (version <= 0 || version > VERSION) return null
        if (root.opt(VERSION_KEY)?.toString() != version.toString()) return null
        val owner = identifier(root, OWNER) ?: return null
        val createdAt = timestamp(root, CREATED_AT) ?: return null
        val messages = root.optJSONArray(MESSAGES) ?: return null
        if (messages.length() > 200_000) return null
        if (
            root.has("roomKeys") &&
                (root.opt("roomKeys") !is String || root.optString("roomKeys").length > 16_000_000)
        )
            return null

        val entries = ArrayList<Entry>(messages.length())
        val seen = HashSet<Pair<String, String>>()
        for (i in 0 until messages.length()) {
            val item = messages.optJSONObject(i) ?: return null
            val envelope = item.opt(CONTENT) as? String ?: return null
            val content = MessageEnvelope.open(envelope) ?: return null
            val conversation = identifier(item, CONVERSATION) ?: return null
            val message = identifier(item, MESSAGE) ?: return null
            val sender = identifier(item, SENDER) ?: return null
            val sentAt = timestamp(item, SENT_AT) ?: return null
            if (!seen.add(conversation to message)) return null
            entries.add(
                Entry(
                    ConversationId(conversation),
                    MessageId(message),
                    UserId(sender),
                    sentAt,
                    content,
                )
            )
        }

        return Parsed(
            version = version.toInt(),
            owner = UserId(owner),
            createdAtMs = createdAt,
            entries = entries,
            roomKeys = root.optString("roomKeys").takeIf { it.isNotEmpty() },
        )
    }

    private fun identifier(root: JSONObject, key: String): String? =
        (root.opt(key) as? String)?.takeIf {
            it.isNotBlank() && it.length <= 1500 && it.none { ch -> ch == '/' || ch.isISOControl() }
        }

    private fun timestamp(root: JSONObject, key: String): Long? {
        val value = root.opt(key)
        if (value !is Int && value !is Long) return null
        return (value as Number).toLong().takeIf { it >= 0 }
    }

    private const val VERSION_KEY = "v"
    private const val OWNER = "owner"
    private const val CREATED_AT = "at"
    private const val MESSAGES = "messages"
    private const val CONVERSATION = "c"
    private const val MESSAGE = "m"
    private const val SENDER = "s"
    private const val SENT_AT = "t"
    private const val CONTENT = "e"
}
