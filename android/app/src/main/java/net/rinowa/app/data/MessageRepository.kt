@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package net.rinowa.app.data

import net.rinowa.app.backup.BackupArchive
import net.rinowa.app.backup.RestoredMessages
import net.rinowa.app.cancellableResult
import net.rinowa.app.core.model.ConversationId
import net.rinowa.app.core.model.Message
import net.rinowa.app.core.model.MessageContent
import net.rinowa.app.core.model.MessageId
import net.rinowa.app.core.model.MessageStatus
import net.rinowa.app.core.model.ReplyPreview
import net.rinowa.app.core.model.UserId
import net.rinowa.app.core.model.UserProfile
import net.rinowa.app.core.model.previewText
import net.rinowa.app.crypto.CryptoProblems
import com.google.firebase.firestore.DocumentSnapshot
import com.google.firebase.firestore.FieldPath
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.FirebaseFirestoreException
import com.google.firebase.firestore.Query
import com.google.firebase.firestore.SetOptions
import java.util.Date
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext

/**
 * 1つの会話の中のメッセージ。
 *
 * 本文は書いたら変えられない。firestore.rules が許す更新は自分のリアクションだけで、 本文・送信者・時刻は対象外。クライアントの行儀ではなくサーバ側で決まっている。
 */
class MessageRepository(
    private val db: FirebaseFirestore,
    /**
     * 本文を Megolm イベントにする。できなければ null。
     *
     * null は平文で送る合図では**ない**。暗号化に失敗したら送信を失敗させる （黙って平文に落ちるアプリは、暗号を破れる相手に平文をただで渡す）。 プロパティ自体が null
     * なのは別の話で、Firebase の無いビルド。
     */
    private val encrypt: (suspend (ConversationId, UserId, List<UserId>, String) -> String?)? =
        null,
    /** 開く。鍵がまだ来ていなければ null。 */
    private val decrypt: (suspend (ConversationId, UserId, UserId, String) -> String?)? = null,
    /** 復元したバックアップの内容。鍵で開けなかったときだけ見る。 */
    private val restored: RestoredMessages? = null,
    private val threadCache: ThreadCache? = null,
    private val messageCache: MessageCache? = null,
    private val refreshKeys: (suspend (UserId) -> Unit)? = null,
    /** 参加者の端末を見張り始める。新しい端末に気づかずに封をしないため。 */
    private val watchMembers: (suspend (UserId, List<UserId>) -> Unit)? = null,
    outboxStore: SendQueue.Store? = null,
    private val sendScope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO),
    private val notifyPeers: suspend (OutgoingMessage) -> Unit = {},
    private val signedIn: (UserId) -> Boolean = { true },
    private val connected: () -> Boolean = { true },
    /** 送信待ちが増えた。アプリが閉じられても続きができるように、外で手配する。 */
    private val onQueued: (UserId) -> Unit = {},
) {
    private data class Opened(
        val sender: UserId,
        val content: MessageContent,
        val reply: ReplyPreview? = null,
    )

    private data class Pending(
        val conversation: ConversationId,
        val owner: UserId,
        val message: Message,
    )

    private val opened =
        BoundedMemoryCache<String, Opened>(4096, 8L * 1024 * 1024) {
            MessageEnvelope.seal(it.content, it.reply).length.toLong() * 2 + 256
        }
    private val pending = MutableStateFlow<List<Pending>>(emptyList())
    private val keysRevision = MutableStateFlow(0L)
    val keyChanges: kotlinx.coroutines.flow.StateFlow<Long> = keysRevision

    fun keysChanged() {
        keysRevision.update { it + 1 }
    }

    private val cacheGate = Any()

    private fun remember(owner: UserId, key: String, value: Opened) =
        synchronized(cacheGate) {
            if (threadCache?.isRetired(owner) != true) opened[key] = value
        }

    fun forget(owner: UserId) =
        synchronized(cacheGate) {
            threadCache?.forgetWarm(owner)
            opened.removeIf { it.startsWith("${owner.value}:") }
            pending.update { rows -> rows.filterNot { it.owner == owner } }
        }

    private fun cacheKey(conversation: ConversationId, owner: UserId, id: MessageId) =
        "${owner.value}:${conversation.value}:${id.value}"

    /**
     * この端末から出る本文が封をされているか。
     *
     * 通知に本文を載せてよいかの判断に使う。push は自前の PHP と Google を通るので、 載せると2つのサーバーに平文を渡すことになる。
     */
    val encrypts: Boolean
        get() = encrypt != null

    private fun messages(id: ConversationId) =
        db.collection(RinowaDb.Conversations.COLLECTION)
            .document(id.value)
            .collection(RinowaDb.Messages.COLLECTION)

    private val backupExport = MessageBackupExport(::messages, decrypt, restored)

    /** 件数をまとめて確かめ、古いメッセージの取り消しや削除も見つける。 */
    suspend fun backupCheckpoint(conversationId: ConversationId): String =
        backupExport.checkpoint(conversationId)

    /** バックアップ用に、会話の全メッセージを開いて返す（[MessageBackupExport]）。 */
    /**
     * 検索の控えのための読み出し。[after] より新しい分、[retry] の id、
     * [retractedAfter] より後に取り消された id だけを読む。
     */
    suspend fun searchable(
        conversationId: ConversationId,
        me: UserId,
        after: Long,
        retry: List<String>,
        retractedAfter: Long,
    ): SearchBatch {
        val server = com.google.firebase.firestore.Source.SERVER
        fun at(millis: Long) = com.google.firebase.Timestamp(java.util.Date(millis))
        val documents = mutableListOf<com.google.firebase.firestore.DocumentSnapshot>()
        var request =
            messages(conversationId)
                .orderBy(RinowaDb.Messages.SENT_AT)
                .startAfter(at(after))
                .limit(500)
        while (true) {
            val page = request.get(server).await()
            documents += page.documents
            if (page.size() < 500) break
            request = request.startAfter(page.documents.last())
        }
        var through = after
        for (document in documents) {
            document.getTimestamp(RinowaDb.Messages.SENT_AT)?.let {
                through = maxOf(through, it.toDate().time)
            }
        }
        for (id in retry) {
            val document = messages(conversationId).document(id).get(server).await()
            if (document.exists()) documents += document
        }
        val gone =
            messages(conversationId)
                .whereGreaterThan(RinowaDb.Messages.RETRACTED_AT, at(retractedAfter))
                .get(server)
                .await()
                .documents
                .map { it.id }
                .toSet()

        val rows = mutableListOf<SearchRow>()
        val pending = mutableListOf<String>()
        for (document in documents) {
            val message = document.toMessage(me, emptyMap(), false) ?: continue
            if (message.content is MessageContent.Retracted) continue
            when (val content = message.opened(conversationId, me).content) {
                is MessageContent.Text ->
                    rows +=
                        SearchRow(document.id, message.senderId.value, message.timestampMs, content.body.value)
                is MessageContent.Locked -> pending += document.id
                else -> Unit
            }
        }
        return SearchBatch(rows, pending, gone, through)
    }

    suspend fun exportAll(conversationId: ConversationId, me: UserId): BackupArchive.Exported =
        backupExport.exportAll(conversationId, me)

    fun newMessageId(conversation: ConversationId) = MessageId(messages(conversation).document().id)

    /** 最初の描画に間に合わせる。画面のスレッドでディスクや通信は使わない。 */
    fun cachedMessages(conversation: ConversationId, owner: UserId): List<Message> =
        threadCache?.peek(owner, conversation).orEmpty().filter {
            visibleRetraction(it, conversation, owner)
        }

    fun cachedReads(conversation: ConversationId, owner: UserId) =
        threadCache?.peekReadPositions(owner, conversation).orEmpty()

    suspend fun loadReads(conversation: ConversationId, owner: UserId) =
        withContext(Dispatchers.IO) {
            threadCache?.loadReadPositions(owner, conversation).orEmpty()
        }

    suspend fun saveReads(
        conversation: ConversationId,
        owner: UserId,
        positions: Map<UserId, Long>,
    ) =
        withContext(Dispatchers.IO) {
            cancellableResult { threadCache?.saveReadPositions(owner, conversation, positions) }
                .onFailure {
                    net.rinowa.app.crypto.CryptoProblems.record("cache/read-positions", it)
                }
        }

    fun cacheDisplayed(conversation: ConversationId, owner: UserId, rows: List<Message>) {
        threadCache?.schedule(owner, conversation, rows)
    }

    /** IO で、保存済みの最近の履歴だけを読む。起動時に全部の会話を取りに行かない。 */
    suspend fun warmRecentThreads(owner: UserId, conversations: List<ConversationId>) =
        withContext(Dispatchers.IO) {
            for (id in conversations.take(WarmThreads.CAPACITY)) {
                kotlinx.coroutines.currentCoroutineContext().ensureActive()
                threadCache?.loadReadPositions(owner, id)
                threadCache?.load(owner, id)
            }
        }

    fun markViewed(conversation: ConversationId, owner: UserId, rows: List<Message>) {
        threadCache?.markViewed(
            owner,
            conversation,
            rows
                .filter {
                    it.content !is MessageContent.Locked &&
                        it.content !is MessageContent.Retracted &&
                        !it.isPending &&
                        it.status != MessageStatus.Failed
                }
                .map { it.id },
        )
    }

    private fun visibleRetraction(message: Message, conversation: ConversationId, owner: UserId) =
        message.content !is MessageContent.Retracted ||
            retractionVisible(
                owner.value,
                message.senderId.value,
                message.retractedSeenBy?.map { it.value },
                threadCache?.wasViewed(owner, conversation, message.id) == true,
            )

    /** まず最新のページを出す。前のページは、求められたときに位置を指定して読む。 */
    fun observe(
        conversationId: ConversationId,
        me: UserId,
        profiles: Map<UserId, UserProfile>,
        pagination: CursorPagination = CursorPagination(),
    ): Flow<List<Message>> =
        readThread(
                object : ThreadReadPort {
                    override val snapshots =
                        messages(conversationId)
                            .cursorDocuments(RinowaDb.Messages.SENT_AT, PAGE_SIZE, pagination)
                            .map { snapshot ->
                                EntryTiming.count(
                                    if (snapshot.fromCache) EntryTiming.Stage.LOCAL_SNAPSHOT_ROWS
                                    else EntryTiming.Stage.REMOTE_SNAPSHOT_ROWS,
                                    snapshot.documents.size,
                                )
                                ThreadSnapshot(
                                    snapshot.documents.asReversed().mapNotNull {
                                        it.toMessage(me, profiles, it.metadata.hasPendingWrites())
                                    },
                                    snapshot.fromCache,
                                )
                            }
                    override val revisions =
                        (restored?.revision ?: MutableStateFlow(0)).combine(keysRevision) { _, _ ->
                            Unit
                        }

                    override suspend fun cached(): List<Message> =
                        EntryTiming.measure(EntryTiming.Stage.DISK_THREAD) {
                                withContext(Dispatchers.IO) {
                                    threadCache?.load(me, conversationId).orEmpty()
                                }
                            }
                            .also { EntryTiming.count(EntryTiming.Stage.CACHE_ROWS, it.size) }

                    override fun remember(message: Message) {
                        remember(
                            me,
                            cacheKey(conversationId, me, message.id),
                            Opened(message.senderId, message.content, message.replyTo),
                        )
                    }

                    override fun remembered(message: Message): Message {
                        val known = opened[cacheKey(conversationId, me, message.id)]
                        return if (
                            message.content is MessageContent.Locked &&
                                known?.sender == message.senderId
                        )
                            message.copy(
                                content = known.content,
                                replyTo = known.reply ?: message.replyTo,
                            )
                        else message
                    }

                    override fun forget(message: Message) {
                        opened.remove(cacheKey(conversationId, me, message.id))
                    }

                    override fun visible(message: Message) =
                        threadCache?.isRetired(me) != true &&
                            visibleRetraction(message, conversationId, me)

                    override fun acknowledgeRetraction(message: Message) {
                        if (
                            !message.isOutgoing &&
                                message.retractedSeenBy != null &&
                                message.retractedSeenBy?.contains(me) == false &&
                                threadCache?.wasViewed(me, conversationId, message.id) == true
                        ) {
                            // サーバー確定を待って後続の復号を止めない。
                            messages(conversationId)
                                .document(message.id.value)
                                .update("retractedSeenBy", FieldValue.arrayUnion(me.value))
                                .addOnFailureListener {
                                    CryptoProblems.record("messages/retraction-receipt", it)
                                }
                        }
                    }

                    override suspend fun open(message: Message) = message.opened(conversationId, me)

                    override suspend fun refreshKeys() {
                        refreshKeys?.invoke(me)
                    }

                    override fun report(error: Throwable) {
                        CryptoProblems.record("messages/key-refresh", error)
                    }
                }
            )
            .map { remote ->
                val confirmed =
                    remote
                        .filter {
                            it.status != MessageStatus.Sending &&
                                it.content !is MessageContent.Locked
                        }
                        .map { it.id }
                        .toSet()
                if (
                    pending.value.any {
                        it.owner == me &&
                            it.conversation == conversationId &&
                            it.message.id in confirmed
                    }
                ) {
                    pending.update { list ->
                        list.filterNot {
                            it.owner == me &&
                                it.conversation == conversationId &&
                                it.message.id in confirmed
                        }
                    }
                }
                remote
            }
            .combine(pending) { remote, local ->
                val mine = local.filter { it.owner == me && it.conversation == conversationId }
                val rows =
                    remote
                        .map { message ->
                            mine
                                .firstOrNull { it.message.id == message.id }
                                ?.let {
                                    if (message.content is MessageContent.Locked)
                                        message.copy(content = it.message.content)
                                    else message
                                } ?: message
                        }
                        .toMutableList()
                for (item in mine) if (rows.none { it.id == item.message.id })
                    rows.add(item.message)
                val byId = rows.associateBy { it.id }
                rows
                    .map { message ->
                        val reply = message.replyTo ?: return@map message
                        val original =
                            byId[reply.messageId]?.content
                                ?: opened[cacheKey(conversationId, me, reply.messageId)]?.content
                        if (original != null && original !is MessageContent.Locked)
                            message.copy(replyTo = reply.copy(excerpt = original.previewText()))
                        else message
                    }
                    .sortedBy { it.timestampMs }
            }
            .map { list ->
                if (list.isNotEmpty()) EntryTiming.current()?.mark(EntryTiming.Stage.READY_EMIT)
                list
                    .lastOrNull {
                        it.content !is MessageContent.Locked &&
                            !it.isPending &&
                            it.status != MessageStatus.Failed
                    }
                    ?.let { latest ->
                        messageCache?.schedule(
                            me,
                            MessageCache.Entry(
                                conversationId.value,
                                latest.id.value,
                                latest.senderId.value,
                                latest.timestampMs,
                                "opened",
                                latest.content.previewText().value,
                            ),
                        )
                    }
                list
            }
            .flowOn(Dispatchers.IO)

    /**
     * 1件開く。開けなければ封のまま返す。
     *
     * 鍵より先にメッセージが着くのは普通のことなので、失敗扱いにはしない。
     */
    private suspend fun Message.opened(conversationId: ConversationId, me: UserId): Message {
        val locked = content as? MessageContent.Locked ?: return this
        val cached = opened[cacheKey(conversationId, me, id)]
        if (cached != null && cached.sender == senderId)
            return copy(content = cached.content, replyTo = cached.reply ?: replyTo)
        val open = decrypt ?: return this
        val plaintext =
            open(conversationId, me, senderId, locked.ciphertext)
                ?: return restored?.contentFor(me, conversationId, id)?.let { copy(content = it) }
                    ?: this
        // 出てくるのは本文ではなく content 一式（写真とその鍵、通話記録など）。
        val decoded = withOpenedPayload(plaintext)
        if (decoded.content is MessageContent.Locked) return decoded
        val content = decoded.content
        val reply = decoded.replyTo
        if (threadCache?.isRetired(me) != true)
            remember(me, cacheKey(conversationId, me, id), Opened(senderId, content, reply))
        return decoded
    }

    /**
     * 通知に出すための、最新1件の本文。
     *
     * push には本文を載せていないので、鍵を持っているこの端末が取りに行って復号する。 開けないとき（鍵が未着、圏外）は Pending。呼び出し側は復号後まで通知を待つ。
     */
    suspend fun newestForNotification(
        conversationId: ConversationId,
        me: UserId,
        messageId: String? = null,
    ): NotificationLookup {
        var suppressed = false
        val message =
            newestRecord(
                conversationId,
                me,
                com.google.firebase.firestore.Source.SERVER,
                messageId,
                onSuppressed = { suppressed = true },
            )
        return if (suppressed) NotificationLookup.Suppressed
        else message?.let(NotificationLookup::Ready) ?: NotificationLookup.Pending
    }

    sealed interface NotificationLookup {
        data class Ready(val message: Newest) : NotificationLookup

        data object Suppressed : NotificationLookup

        data object Pending : NotificationLookup
    }

    suspend fun newestBody(conversationId: ConversationId, me: UserId): String? =
        newestBody(conversationId, me, com.google.firebase.firestore.Source.SERVER)

    /**
     * 一覧に出すための、最新1件の本文。
     *
     * **サーバーに聞かない。** 通知と違って、一覧は1件前の内容でも困らない。 新しいものが届けば会話のフローが流れて描き直される。
     *
     * ここを Source.SERVER のまま通知と共有していたとき、一覧を開くたびに 会話の数だけ往復していた。10件あれば10往復。それが「起動してから一覧が
     * 開くまで数秒」の正体で、**圏外では中身がまったく出なかった**。
     */
    suspend fun newestBodyCached(conversationId: ConversationId, me: UserId): String? =
        newestBody(conversationId, me, com.google.firebase.firestore.Source.DEFAULT)

    /**
     * 一覧の写しに入れるための、最新1件。
     *
     * [newestBodyCached] と同じものを、**どのメッセージのいつの本文か**ごと返す。 写しは新しいものが来たら捨てる必要があり、本文だけでは新旧が判定できない。
     */
    suspend fun newestForCache(conversationId: ConversationId, me: UserId): Newest? {
        val source = com.google.firebase.firestore.Source.DEFAULT
        val recent =
            messages(conversationId).orderBy(RinowaDb.Messages.SENT_AT, Query.Direction.DESCENDING)
        var document =
            cancellableResult { recent.limit(1).get(source).await() }
                .onFailure { net.rinowa.app.crypto.CryptoProblems.record("messages/newest", it) }
                .getOrNull()
                ?.documents
                ?.firstOrNull() ?: return null
        fun visible(row: DocumentSnapshot): Boolean {
            val message = row.toMessage(me, emptyMap(), false) ?: return false
            return visibleRetraction(message, conversationId, me)
        }
        if (!visible(document))
            document =
                cancellableResult { recent.limit(PAGE_SIZE).get(source).await() }
                    .onFailure {
                        net.rinowa.app.crypto.CryptoProblems.record(
                            "messages/newest-visible",
                            it,
                        )
                    }
                    .getOrNull()
                    ?.documents
                    ?.firstOrNull(::visible) ?: return null
        if (document.contains("retractedAt"))
            return Newest(
                document.id,
                UserId(document.getString("senderId") ?: return null),
                document.getTimestamp("sentAt")?.toDate()?.time ?: 0L,
                "retracted",
                MessageContent.Retracted.previewText().value,
            )
        return newestRecord(conversationId, me, source, candidate = document)
    }

    /** [newestForCache] が返すもの。 */
    class Newest(
        val messageId: String,
        val senderId: UserId,
        val sentAt: Long,
        val kind: String,
        val body: String,
    )

    private suspend fun newestBody(
        conversationId: ConversationId,
        me: UserId,
        source: com.google.firebase.firestore.Source,
    ): String? = newestRecord(conversationId, me, source)?.body

    private suspend fun newestRecord(
        conversationId: ConversationId,
        me: UserId,
        source: com.google.firebase.firestore.Source,
        messageId: String? = null,
        onSuppressed: () -> Unit = {},
        candidate: DocumentSnapshot? = null,
    ): Newest? {
        val document =
            candidate
                ?: cancellableResult {
                    if (!messageId.isNullOrBlank())
                        messages(conversationId).document(messageId).get(source).await()
                    else
                        messages(conversationId)
                            .orderBy(RinowaDb.Messages.SENT_AT, Query.Direction.DESCENDING)
                            .limit(1)
                            // 通知は明示的にサーバーから読む。
                            //
                            // push は必ずメッセージより先に着く。既定のままだとローカルキャッシュが
                            // 答えて、通知が常に1件前の内容になる（それぞれは正常に見える）。
                            .get(source)
                            .await()
                            .documents
                            .firstOrNull()
                }
                    .onFailure { android.util.Log.w("Rinowa/push", "newest message failed", it) }
                    .getOrNull()
                ?: return null

        if (!document.exists()) return null
        if (document.contains("retractedAt")) {
            onSuppressed()
            return null
        }
        val senderId = document.getString(RinowaDb.Messages.SENDER_ID)?.let(::UserId) ?: return null
        val kind = document.getString(RinowaDb.Messages.KIND) ?: return null

        val body =
            when (kind) {
                RinowaDb.Messages.KIND_TEXT -> document.getString(RinowaDb.Messages.TEXT)

                RinowaDb.Messages.KIND_ENC -> {
                    val cipher = document.getString(RinowaDb.Messages.CIPHERTEXT) ?: return null
                    // 一覧・トークで開いた同じ1件は、通知でも同じ写しを使う。
                    // サーバーの取り消しと送信者は上で確認済み。古い別の本文は使わない。
                    val id = MessageId(document.id)
                    val key = cacheKey(conversationId, me, id)
                    val known = opened[key]?.takeIf { it.sender == senderId }
                    val disk =
                        if (known == null)
                            withContext(Dispatchers.IO) { threadCache?.load(me, conversationId) }
                                ?.firstOrNull { it.id == id && it.senderId == senderId }
                        else null
                    val cached =
                        (known?.content ?: disk?.content)?.takeIf {
                            it !is MessageContent.Locked && it !is MessageContent.Retracted
                        }
                    val plaintext =
                        if (cached == null) {
                            decrypt?.invoke(conversationId, me, senderId, cipher)
                                ?: run {
                                    refreshKeys?.invoke(me)
                                    decrypt?.invoke(conversationId, me, senderId, cipher)
                                }
                        } else null
                    val content =
                        cached
                            ?: plaintext?.let(MessageEnvelope::open)
                            ?: restored?.contentFor(me, conversationId, id)
                            ?: return null
                    remember(
                        me,
                        key,
                        Opened(
                            senderId,
                            content,
                            known?.reply
                                ?: disk?.replyTo
                                ?: plaintext?.let(MessageEnvelope::openReply),
                        ),
                    )
                    // 写真の通知は「写真」。鍵やハッシュを出しても意味がない。
                    content.previewText().value
                }

                RinowaDb.Messages.KIND_IMAGE -> "写真"
                RinowaDb.Messages.KIND_STICKER -> "スタンプ"
                else -> null
            } ?: return null

        val newest =
            Newest(
                messageId = document.id,
                senderId = senderId,
                // 時刻が読めなければ写しに入れない。**新旧を判定できない行を持つと、
                // 古い1行を出し続ける写しになる。** 出せないより悪い。
                sentAt =
                    document.getTimestamp(RinowaDb.Messages.SENT_AT)?.toDate()?.time ?: return null,
                kind = kind,
                body = body,
            )
        withContext(Dispatchers.IO) {
            messageCache?.put(
                me,
                listOf(
                    MessageCache.Entry(
                        conversationId.value,
                        newest.messageId,
                        newest.senderId.value,
                        newest.sentAt,
                        newest.kind,
                        newest.body,
                    )
                ),
            )
        }
        return newest
    }

    /** 送信の列。会話の画面より長く生きる。 */
    val outbox: SendQueue? =
        outboxStore?.let { SendQueue(sendScope, it, OutboxPort(), ::showOutgoing) }

    /**
     * メッセージを送信の列に預ける。画面にはすぐ「送信中」で出る。
     *
     * 封をする・サーバーに書く・相手に知らせるのは [SendQueue] が最後まで受け持つ。
     */
    fun send(
        conversationId: ConversationId,
        sender: UserId,
        content: MessageContent,
        replyTo: ReplyPreview?,
        /** 読めるべき全員。画面がすでに持っているので、ここで読み直さない。 */
        members: List<UserId>,
        silent: Boolean = false,
    ) {
        if (threadCache?.isRetired(sender) == true) return
        outbox?.send(
            OutgoingMessage(
                id = newMessageId(conversationId),
                conversation = conversationId,
                owner = sender,
                members = members,
                envelope = MessageEnvelope.seal(content.trimmed(), replyTo),
                writtenAt = System.currentTimeMillis(),
                silent = silent,
            )
        ) ?: return
        onQueued(sender)
    }

    fun retry(id: MessageId, owner: UserId) {
        outbox?.retry(id, owner)
        onQueued(owner)
    }

    suspend fun watchMembers(me: UserId, members: List<UserId>) {
        watchMembers?.invoke(me, members)
    }

    /** 送信の列で変わった1件を、画面の行にする。 */
    private fun showOutgoing(item: OutgoingMessage) {
        val opened = MessageEnvelope.openWithReply(item.envelope) ?: return
        val row =
            Pending(
                item.conversation,
                item.owner,
                Message(
                    item.id,
                    item.owner,
                    opened.content,
                    item.writtenAt,
                    true,
                    "自分",
                    when (item.state) {
                        OutgoingMessage.State.Waiting -> MessageStatus.Sending
                        OutgoingMessage.State.Sent -> MessageStatus.Sent
                        OutgoingMessage.State.Failed -> MessageStatus.Failed
                    },
                    opened.reply,
                ),
            )
        synchronized(cacheGate) {
            if (threadCache?.isRetired(item.owner) == true) return
            pending.update { rows ->
                val known = rows.any { it.owner == item.owner && it.message.id == item.id }
                when {
                    known -> rows.map { if (it.owner == item.owner && it.message.id == item.id) row else it }
                    // サーバーから同じ1件がもう届いていて、画面の行は片付いている。
                    item.state == OutgoingMessage.State.Sent -> rows
                    else -> rows + row
                }
            }
        }
    }

    private inner class OutboxPort : SendQueue.Port {
        override suspend fun seal(item: OutgoingMessage): String =
            EntryTiming.measure(EntryTiming.Stage.SEND_ENCRYPT) {
                // 暗号化できなければ送らない。平文には落とさない。
                encrypt?.invoke(item.conversation, item.owner, item.members, item.envelope)
                    ?: error("not_ready_to_seal")
            }

        override fun connected() = connected.invoke()

        override suspend fun write(item: OutgoingMessage) {
            val opened = checkNotNull(MessageEnvelope.openWithReply(item.envelope))
            // サーバーから同じ1件が返ってくる前に、手元の復号済みの写しを置いておく。
            remember(
                item.owner,
                cacheKey(item.conversation, item.owner, item.id),
                Opened(item.owner, opened.content, opened.reply),
            )
            // メッセージと一覧の1行を、1回の書き込みにまとめる。別々だと、間で切れたときに
            // 「届いているのに一覧だけ古い」になる。
            //
            // batch ではなくトランザクションを使う。batch は圏外だと端末の中に積まれ、何時間もあとに
            // 電波が戻ったとき、本人の知らないうちに送られてしまう。
            try {
                EntryTiming.measure(EntryTiming.Stage.SEND_WRITE) {
                    kotlinx.coroutines.withTimeoutOrNull(WRITE_TIMEOUT_MS) {
                        db.runTransaction { tx ->
                                tx.set(
                                    messages(item.conversation).document(item.id.value),
                                    messagePayload(item.owner, opened.content, item.sealed, opened.reply),
                                )
                                tx.set(
                                    db.collection(RinowaDb.Conversations.COLLECTION)
                                        .document(item.conversation.value),
                                    lastMessageSummary(item.owner, opened.content, item.sealed),
                                    SetOptions.merge(),
                                )
                                true
                            }
                            .await()
                    } ?: throw java.io.IOException("write_timeout")
                }
            } catch (failure: FirebaseFirestoreException) {
                when (failure.code) {
                    FirebaseFirestoreException.Code.PERMISSION_DENIED,
                    FirebaseFirestoreException.Code.INVALID_ARGUMENT,
                    FirebaseFirestoreException.Code.NOT_FOUND -> throw SendQueue.Refused(failure)
                    else -> throw failure
                }
            }
        }

        override suspend fun arrived(item: OutgoingMessage): Boolean {
            val found =
                messages(item.conversation)
                    .document(item.id.value)
                    .get(com.google.firebase.firestore.Source.SERVER)
                    .await()
            return found.getString(RinowaDb.Messages.SENDER_ID) == item.owner.value
        }

        override suspend fun notify(item: OutgoingMessage) = notifyPeers(item)

        override fun signedIn(owner: UserId) = this@MessageRepository.signedIn(owner)

        override fun report(where: String, failure: Throwable) = CryptoProblems.record(where, failure)
    }

    /** リアクションを付ける・変える・外す。uid をキーにするので一人1つ。null で取り消し。 */
    suspend fun react(
        conversationId: ConversationId,
        messageId: MessageId,
        me: UserId,
        paletteIndex: Int?,
    ): Result<Unit> = cancellableResult {
        val key = FieldPath.of(RinowaDb.Messages.REACTIONS, me.value)
        messages(conversationId)
            .document(messageId.value)
            .update(key, paletteIndex ?: FieldValue.delete())
            .await()
    }

    /** 本文を取り消す。印は本文を見た相手だけに表示する。 */
    suspend fun retract(
        conversationId: ConversationId,
        messageId: MessageId,
        me: UserId,
        members: List<UserId>,
    ): Result<Boolean> = cancellableResult {
        val document = messages(conversationId).document(messageId.value)
        // 既読の位置は先に1回でまとめて読む。取り消しの中で1人ずつ読むと、人数の多いグループで時間切れになる。
        // この間に読んだ人は、本人の端末が自分で印を足す。
        val reads =
            document.parent.parent!!
                .collection("reads")
                .get(com.google.firebase.firestore.Source.SERVER)
                .await()
                .documents
                .associate { it.id to (it.getTimestamp("lastReadAt")?.toDate()?.time ?: 0L) }
        db.runTransaction { tx ->
                val message = tx.get(document)
                if (message.contains("retractedAt"))
                    return@runTransaction (message.get("retractedSeenBy") as? List<*>)?.isNotEmpty()
                        ?: true
                val sentAt =
                    message.getTimestamp("sentAt")?.toDate()?.time ?: error("Message not confirmed")
                val seen =
                    members
                        .filter { it != me && (reads[it.value] ?: 0L) >= sentAt }
                        .map { it.value }
                tx.update(
                    document,
                    mapOf(
                        "retractedSeenBy" to seen,
                        RinowaDb.Messages.RETRACTED_AT to FieldValue.serverTimestamp(),
                        // 本文は消す。残るのは「ここに何かあった」という事実だけ。
                        RinowaDb.Messages.TEXT to FieldValue.delete(),
                        RinowaDb.Messages.STICKER_ID to FieldValue.delete(),
                        // サムネイルも本文。残すと「取り消しました」と言いながら写真が見えたままになる。
                        // id は残す（単体では何も示さず、あとで取得済みの複製を捨てるのに使う）。
                        RinowaDb.Messages.MEDIA_THUMB to FieldValue.delete(),
                        RinowaDb.Messages.CIPHERTEXT to FieldValue.delete(),
                    ),
                )
                seen.isNotEmpty()
            }
            .await()
    }

    suspend fun delete(
        conversationId: ConversationId,
        messageId: MessageId,
    ): Result<Unit> = cancellableResult {
        messages(conversationId).document(messageId.value).delete().await()
    }

    /** 最後に見たあとに届いた件数。件数だけ要るのでサーバー側の集計を使う。 */
    suspend fun unreadCount(
        conversationId: ConversationId,
        me: UserId,
        since: Long,
    ): Result<Int> = cancellableResult {
        if (since <= 0L) return@cancellableResult 0
        val unread =
            messages(conversationId)
                .whereGreaterThan(RinowaDb.Messages.SENT_AT, Date(since))
                .whereNotEqualTo(RinowaDb.Messages.SENDER_ID, me.value)
        val total =
            unread.count().get(com.google.firebase.firestore.AggregateSource.SERVER).await().count
        val retracted =
            unread
                .whereGreaterThan("retractedAt", Date(0))
                .count()
                .get(com.google.firebase.firestore.AggregateSource.SERVER)
                .await()
                .count
        (total - retracted).coerceIn(0, Int.MAX_VALUE.toLong()).toInt()
    }
        // 失敗して 0 になると、届いたメッセージが誰にも知らされない。
        .onFailure {
            if (it is kotlinx.coroutines.CancellationException) throw it
            net.rinowa.app.crypto.CryptoProblems.record("messages/unread-count", it)
        }

    companion object {
        /** 1回の書き込みを待つ上限。過ぎたら、届いていないかを確かめてからやり直す。 */
        private const val WRITE_TIMEOUT_MS = 20_000L

        /** 本文を置けないときに一覧が出すもの。 */
        const val LOCKED_PREVIEW = "🔒 メッセージ"

        /** 未着の鍵を待つ回数と間隔。合計5秒（10回 × 500ms）。 */
        const val PAGE_SIZE = RECENT_THREAD_MESSAGES.toLong()

        /** 1会話あたりバックアップに入れる上限。目標ではなく天井。 */
        const val EXPORT_PAGE_SIZE = 500L
    }
}
