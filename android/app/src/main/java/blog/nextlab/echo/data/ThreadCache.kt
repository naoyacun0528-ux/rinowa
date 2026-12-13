package blog.nextlab.echo.data

import android.content.ContentValues
import android.content.Context
import android.content.SharedPreferences
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import blog.nextlab.echo.core.model.*
import blog.nextlab.echo.crypto.CryptoProblems
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.locks.ReentrantReadWriteLock
import kotlin.concurrent.read
import kotlin.concurrent.write
import kotlinx.collections.immutable.toPersistentList
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import org.json.JSONArray
import org.json.JSONObject

/** アカウントごとの、端末の中だけの会話のキャッシュ。OS のバックアップには含めない。 */
class ThreadCache(context: Context) {
    private val cipher = LocalDataCipher(context)
    // 普通の書き込みは読み取りと重なってよい。消すときは、読んでいる途中のものが閉じるのを待つ。
    private val diskReaders = ReentrantReadWriteLock()
    private val warm = WarmThreads()

    @Synchronized
    fun forgetWarm(owner: UserId) {
        warm.forget(owner)
        writes.discard { it.owner == owner }
        receiptMemory.keys.removeIf { it.startsWith("${owner.value}:") }
        viewedMemory.removeIf { it.startsWith("${owner.value}:") }
    }

    private val retirement = AccountRetirement(context)

    fun isRetired(owner: UserId) = retirement.retired(owner)

    /** メモリだけを見る。裏の書き込みが持つ SQLite のロックを取ってはいけない。 */
    fun peek(owner: UserId, conversation: ConversationId): List<Message>? =
        if (retirement.retired(owner)) null else warm.get(owner, conversation)

    // rename-ok: Introduced after the product rename; no former preference file exists.
    private val viewed =
        context.getSharedPreferences("rinowa_viewed_messages", Context.MODE_PRIVATE)
    private val viewedGate = Any()
    private val viewedMemory = BoundedMemoryCache<String, Set<String>>(200)
    // rename-ok: New read-position cache; there is no preference file from an older product name.
    private val receipts =
        context.getSharedPreferences("rinowa_read_positions", Context.MODE_PRIVATE)
    private val receiptGate = Any()
    private val receiptMemory = ConcurrentHashMap<String, Map<UserId, Long>>()

    fun peekReadPositions(owner: UserId, conversation: ConversationId): Map<UserId, Long> =
        if (retirement.retired(owner)) emptyMap()
        else receiptMemory["${owner.value}:${conversation.value}"].orEmpty()

    /** IO でだけ呼ぶ。開く前に、保存済みの会話と一緒に温めておく。 */
    fun loadReadPositions(owner: UserId, conversation: ConversationId): Map<UserId, Long> =
        synchronized(receiptGate) {
            if (retirement.retired(owner)) return emptyMap()
            val key = "${owner.value}:${conversation.value}"
            val saved = runCatching {
                val json = JSONObject(receipts.getString(key, "{}")!!)
                json
                    .keys()
                    .asSequence()
                    .associate { UserId(it) to json.optLong(it) }
                    .filterValues { it > 0 }
            }
                .onFailure { CryptoProblems.record("cache/read-positions", it) }
                .getOrDefault(emptyMap())
            mergeReadPositions(saved, receiptMemory[key].orEmpty()).also { receiptMemory[key] = it }
        }

    /** IO でだけ呼ぶ。退会のあとに遅れて来た書き込みも止める。 */
    fun saveReadPositions(
        owner: UserId,
        conversation: ConversationId,
        positions: Map<UserId, Long>,
    ) =
        retirement.writeIfActive(owner) {
            synchronized(receiptGate) {
                val key = "${owner.value}:${conversation.value}"
                val merged = mergeReadPositions(loadReadPositions(owner, conversation), positions)
                receiptMemory[key] = merged
                val json =
                    JSONObject().apply { merged.forEach { (user, at) -> put(user.value, at) } }
                val edit =
                    receipts
                        .edit()
                        .putString(key, json.toString())
                        .putLong("$key@touched", System.currentTimeMillis())
                dropOldConversations(receipts, edit, key) { receiptMemory.remove(it) }
                check(edit.commit())
            }
        }

    fun markViewed(owner: UserId, conversation: ConversationId, ids: List<MessageId>) =
        retirement.writeIfActive(owner) {
            synchronized(viewedGate) {
                val key = "${owner.value}:${conversation.value}"
                val known = viewedIds(key)
                val retained = (known + ids.map { it.value }).toList().takeLast(1000).toSet()
                viewedMemory[key] = retained
                val edit =
                    viewed
                        .edit()
                        .putString(key, JSONArray(retained.toList()).toString())
                        .putLong("$key@touched", System.currentTimeMillis())
                dropOldConversations(viewed, edit, key) { viewedMemory.remove(it) }
                check(edit.commit())
            }
        }

    /**
     * 会話ごとの記録が200件を超えたら、古い会話から落とす。SharedPreferencesの列挙順には依存せず、
     * 「<キー>@touched」に書いた時刻で決める。書いた会話（[keep]）は落とさない。
     */
    private fun dropOldConversations(
        preferences: SharedPreferences,
        edit: SharedPreferences.Editor,
        keep: String,
        onDrop: (String) -> Unit,
    ) {
        val keys = (preferences.all.keys.filterNot { it.endsWith("@touched") } + keep).distinct()
        keys
            .filter { it != keep }
            .sortedBy { preferences.getLong("$it@touched", 0L) }
            .take((keys.size - MAX_REMEMBERED_CONVERSATIONS).coerceAtLeast(0))
            .forEach {
                edit.remove(it).remove("$it@touched")
                onDrop(it)
            }
    }

    fun wasViewed(owner: UserId, conversation: ConversationId, id: MessageId): Boolean =
        synchronized(viewedGate) {
            if (retirement.retired(owner)) return false
            return id.value in viewedIds("${owner.value}:${conversation.value}")
        }

    private fun viewedIds(key: String): Set<String> =
        viewedMemory[key]
            ?: run {
                val rows = JSONArray(viewed.getString(key, "[]"))
                (0 until rows.length())
                    .map { rows.getString(it) }
                    .toSet()
                    .also { viewedMemory[key] = it }
            }

    private data class Write(
        val owner: UserId,
        val conversation: ConversationId,
        val messages: List<Message>,
    )

    // 積むだけで返り、書くのは裏。失敗しても待ち行列は止まらない（以前の手書きの版は、1回の例外で止まった）。
    private val writes =
        DeferredCacheWrites<String, Write>(
            scope = CoroutineScope(SupervisorJob() + Dispatchers.IO),
            serialize = { action -> action() },
            write = { put(it.owner, it.conversation, it.messages) },
            onFailure = { CryptoProblems.record("cache/thread-write", it) },
        )

    fun schedule(owner: UserId, conversation: ConversationId, messages: List<Message>) =
        retirement.writeIfActive(owner) {
            // 鍵待ちだけのスナップショットで、既に読める本文を空配列に置き換えない。
            if (messages.isNotEmpty() && messages.all { it.content is MessageContent.Locked })
                return@writeIfActive
            warm.put(owner, conversation, messages)
            writes.schedule("${owner.value}:${conversation.value}", Write(owner, conversation, messages))
        }

    private val helper =
        object : SQLiteOpenHelper(context, "rinowa_threads.db", null, 2) {
                override fun onConfigure(db: SQLiteDatabase) {
                    db.enableSecureDeletion()
                }

                override fun onCreate(db: SQLiteDatabase) {
                    db.execSQL(
                        "CREATE TABLE threads(owner TEXT NOT NULL, conversation TEXT NOT NULL, body TEXT NOT NULL, touched INTEGER NOT NULL, PRIMARY KEY(owner,conversation))"
                    )
                }

                override fun onUpgrade(db: SQLiteDatabase, old: Int, new: Int) {
                    // 未訪問の会話も含め、一度の更新で旧平文キャッシュを包み直す。
                    db.rawQuery("SELECT owner,conversation,body FROM threads", null).use { rows ->
                        while (rows.moveToNext()) {
                            val owner = rows.getString(0)
                            val conversation = rows.getString(1)
                            val body = rows.getString(2)
                            if (!body.startsWith(LocalDataCipher.PREFIX))
                                db.execSQL(
                                    "UPDATE threads SET body=? WHERE owner=? AND conversation=?",
                                    arrayOf(
                                        cipher.seal(body, "thread:$owner:$conversation"),
                                        owner,
                                        conversation,
                                    ),
                                )
                        }
                    }
                }
            }
            .apply { setWriteAheadLoggingEnabled(true) }

    fun load(owner: UserId, conversation: ConversationId): List<Message> =
        peek(owner, conversation) ?: loadDisk(owner, conversation)

    private fun loadDisk(owner: UserId, conversation: ConversationId): List<Message> =
        diskReaders.read {
            runCatching {
                    if (retirement.retired(owner)) return emptyList()
                    warm.get(owner, conversation)?.let {
                        return it
                    }
                    helper.readableDatabase
                        .rawQuery(
                            "SELECT body FROM threads WHERE owner=? AND conversation=?",
                            arrayOf(owner.value, conversation.value),
                        )
                        .use {
                            if (!it.moveToFirst()) return@use emptyList()
                            val stored = it.getString(0)
                            val rows =
                                JSONArray(
                                    cipher.open(
                                        stored,
                                        "thread:${owner.value}:${conversation.value}",
                                    )
                                )
                            recentThreadMessages(
                                    (0 until rows.length()).mapNotNull { index ->
                                        decode(rows.getJSONObject(index), owner)
                                    }
                                )
                                .let { ready ->
                                    var published = emptyList<Message>()
                                    retirement.writeIfActive(owner) {
                                        published = warm.seed(owner, conversation, ready)
                                        if (!stored.startsWith(LocalDataCipher.PREFIX))
                                            schedule(owner, conversation, ready)
                                    }
                                    published
                                }
                        }
                }
                .onFailure {
                    blog.nextlab.echo.crypto.CryptoProblems.record("cache/thread-read", it)
                }
                .getOrDefault(emptyList())
        }

    @Synchronized
    fun put(owner: UserId, conversation: ConversationId, messages: List<Message>) {
        if (retirement.retired(owner)) return
        if (messages.isNotEmpty() && messages.all { it.content is MessageContent.Locked }) return
        runCatching {
            val rows = JSONArray()
            recentThreadMessages(messages).forEach { rows.put(encode(it)) }
            var body = rows.toString()
            while (body.toByteArray().size > 4 * 1024 * 1024 && rows.length() > 0) {
                rows.remove(0)
                body = rows.toString()
            }
            body = cipher.seal(body, "thread:${owner.value}:${conversation.value}")
            val db = helper.writableDatabase
            check(
                db.insertWithOnConflict(
                    "threads",
                    null,
                    ContentValues().apply {
                        put("owner", owner.value)
                        put("conversation", conversation.value)
                        put("body", body)
                        put("touched", System.currentTimeMillis())
                    },
                    SQLiteDatabase.CONFLICT_REPLACE,
                ) != -1L
            ) {
                "thread_insert_failed"
            }
            // 実際のバイト数で数える。添付の説明やサムネイルも含める。
            db.execSQL(
                "DELETE FROM threads WHERE rowid IN (SELECT rowid FROM threads ORDER BY touched ASC LIMIT MAX(0,(SELECT COUNT(*) FROM threads)-32))"
            )
            while (
                db.rawQuery("SELECT COALESCE(SUM(length(CAST(body AS BLOB))),0) FROM threads", null)
                    .use {
                        it.moveToFirst()
                        it.getLong(0)
                    } > 32L * 1024 * 1024
            ) {
                db.execSQL(
                    "DELETE FROM threads WHERE rowid=(SELECT rowid FROM threads ORDER BY touched ASC LIMIT 1)"
                )
            }
            EntryTiming.count(EntryTiming.Stage.CACHE_WRITE_ROWS, rows.length())
        }
            .onFailure {
                EntryTiming.count(EntryTiming.Stage.CACHE_WRITE_FAIL, 1)
                blog.nextlab.echo.crypto.CryptoProblems.record("cache/thread-write", it)
            }
    }

    /** 退会の記録を確定させたあとで呼ぶ。読み書きのすべてと順番に行う。 */
    @Synchronized
    fun erase(owner: UserId) = diskReaders.write {
        warm.forget(owner)
        synchronized(receiptGate) {
            receiptMemory.keys.removeIf { it.startsWith("${owner.value}:") }
            val edit = receipts.edit()
            receipts.all.keys
                .filter { it.startsWith("${owner.value}:") }
                .forEach { edit.remove(it) }
            check(edit.commit())
        }
        writes.discard { it.owner == owner }
        helper.writableDatabase.delete("threads", "owner=?", arrayOf(owner.value))
        synchronized(viewedGate) {
            viewedMemory.removeIf { it.startsWith("${owner.value}:") }
            val edit = viewed.edit()
            viewed.all.keys.filter { it.startsWith("${owner.value}:") }.forEach { edit.remove(it) }
            check(edit.commit())
        }
        helper.writableDatabase.execSQL("VACUUM")
        // secure_delete はページを消すが、古い版のページは WAL からも追い出す必要がある。
        helper.writableDatabase.rawQuery("PRAGMA wal_checkpoint(TRUNCATE)", null).use {
            check(it.moveToFirst() && it.getInt(0) == 0) { "thread_checkpoint_failed" }
        }
    }

    private fun encode(message: Message) =
        JSONObject()
            .put("id", message.id.value)
            .put("sender", message.senderId.value)
            .put("at", message.timestampMs)
            .put("name", message.senderName)
            .put("status", message.status.name)
            .put("retracted", message.content is MessageContent.Retracted)
            .apply {
                message.retractedSeenBy?.let {
                    put("retractedSeenBy", JSONArray(it.map { user -> user.value }))
                }
            }
            .put(
                "envelope",
                if (message.content is MessageContent.Retracted) ""
                else MessageEnvelope.seal(message.content),
            )
            .put(
                "reactions",
                JSONArray(
                    message.reactions.map {
                        JSONObject()
                            .put("index", it.paletteIndex)
                            .put("count", it.count)
                            .put("mine", it.mine)
                    }
                ),
            )
            .apply {
                message.replyTo?.let {
                    put(
                        "reply",
                        JSONObject()
                            .put("id", it.messageId.value)
                            .put("name", it.senderName)
                            .put("excerpt", it.excerpt.value),
                    )
                }
            }

    private fun decode(value: JSONObject, owner: UserId): Message? = runCatching {
        val sender = UserId(value.getString("sender"))
        val content =
            if (value.optBoolean("retracted")) MessageContent.Retracted
            else MessageEnvelope.open(value.getString("envelope")) ?: return null
        val reply = value.optJSONObject("reply")
        val reactions = value.optJSONArray("reactions") ?: JSONArray()
        Message(
            MessageId(value.getString("id")),
            sender,
            content,
            value.getLong("at"),
            sender == owner,
            value.optString("name"),
            MessageStatus.valueOf(value.getString("status")),
            reply?.let {
                ReplyPreview(
                    MessageId(it.getString("id")),
                    it.getString("name"),
                    MessageText(it.getString("excerpt")),
                )
            },
            (0 until reactions.length())
                .map {
                    reactions.getJSONObject(it).let { row ->
                        Reaction(row.getInt("index"), row.getInt("count"), row.getBoolean("mine"))
                    }
                }
                .toPersistentList(),
            value.optJSONArray("retractedSeenBy")?.let { rows ->
                (0 until rows.length()).map { UserId(rows.getString(it)) }.toPersistentList()
            },
        )
    }
        .onFailure { blog.nextlab.echo.crypto.CryptoProblems.record("cache/thread-decode", it) }
        .getOrNull()

    private companion object {
        const val MAX_REMEMBERED_CONVERSATIONS = 200
    }
}
