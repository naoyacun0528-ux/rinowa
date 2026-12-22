package net.rinowa.app.ui.chatlist

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import net.rinowa.app.core.model.Conversation
import net.rinowa.app.core.model.ConversationId
import net.rinowa.app.core.model.MessageText
import net.rinowa.app.core.model.UserId
import net.rinowa.app.core.model.UserProfile
import net.rinowa.app.data.MessageCache
import net.rinowa.app.data.MessageRepository
import net.rinowa.app.data.RinowaServices
import net.rinowa.app.data.UserRepository
import net.rinowa.app.data.cachedConversationPreview
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** 会話を始めるときに何が失敗したか。 */
sealed interface StartChatOutcome {
    data class Opened(val id: ConversationId) : StartChatOutcome

    data object NotFound : StartChatOutcome

    data object Yourself : StartChatOutcome

    data object Failed : StartChatOutcome
}

/**
 * 会話一覧と、その出入り口。
 *
 * 未読件数は会話ドキュメントに保存せず、ここで数える。サーバー側に持つと、 メッセージを読む人が書き込めるようにする必要があり、それは会話にいる誰でも
 * 好きな値を書けるということ。自分の既読位置と照らして手元で数えるほうが、 守るのも安く、他人のぶんを間違えることもない。
 */
class ChatListViewModel(
    private val services: RinowaServices,
    private val me: UserId,
) : ViewModel() {

    val meId: UserId
        get() = me

    val pagination = net.rinowa.app.data.CursorPagination()

    private val _conversations = MutableStateFlow<List<Conversation>>(emptyList())
    val conversations: StateFlow<List<Conversation>> = _conversations.asStateFlow()

    var loading by mutableStateOf(true)
        private set

    var myProfile by mutableStateOf<UserProfile?>(null)
        private set

    var inviteCode by mutableStateOf<String?>(null)
        private set

    private var rawConversations = emptyList<Conversation>()
    private var decoration: Job? = null
    private var contactsJob: Job? = null
    private var contactIds = emptySet<UserId>()
    private var warmup: Job? = null
    private var binding: Job? = null
    private var warmIds = emptyList<ConversationId>()

    private data class UnreadMemo(
        val latest: Long,
        val since: Long,
        val count: Int,
        val checkedAt: Long,
    )

    private val unreadMemo = mutableMapOf<ConversationId, UnreadMemo>()

    init {
        viewModelScope.launch { services.settings.pull(me) }
        viewModelScope.launch {
            services.conversations
                .observe(me, pagination)
                .combine(services.messages.keyChanges) { list, _ -> list }
                .collect { list ->
                    rawConversations = list
                    decoration?.cancel()
                    val cached =
                        withContext(Dispatchers.IO) {
                            services.messageCache?.newestPerConversation().orEmpty()
                        }
                    val previous = _conversations.value.associateBy { it.id }
                    _conversations.value = list.map { row ->
                        val local = cachedConversationPreview(row, cached[row.id.value], me)
                        val old = previous[row.id]
                        if (
                            local.preview.value == MessageRepository.LOCKED_PREVIEW &&
                                old != null &&
                                old.preview.value != MessageRepository.LOCKED_PREVIEW
                        ) {
                            local.copy(
                                preview = old.preview,
                                previewIsOutgoing = old.previewIsOutgoing,
                                unreadCount = old.unreadCount,
                            )
                        } else local.copy(unreadCount = old?.unreadCount ?: 0)
                    }
                    loading = false
                    val recentIds =
                        list.take(net.rinowa.app.data.WarmThreads.CAPACITY).map { it.id }
                    if (recentIds != warmIds) {
                        warmIds = recentIds
                        warmup?.cancel()
                        warmup = viewModelScope.launch {
                            services.messages.warmRecentThreads(me, recentIds)
                        }
                    }
                    // 付帯情報やバッジのために、読めるキャッシュの本文を待たせない。
                    requestContactRefresh(list)
                    refreshRows(list, cached)
                }
        }
    }

    private fun requestContactRefresh(list: List<Conversation>) {
        val ids = list.filterNot { it.isGroup }.flatMap { it.memberIds }.filter { it != me }.toSet()
        if (contactsJob?.isActive == true && ids == contactIds) return
        contactsJob?.cancel()
        contactIds = ids
        contactsJob = viewModelScope.launch { refreshContacts(list) }
    }

    private fun refreshRows(list: List<Conversation>, cached: Map<String, MessageCache.Entry>) {
        decoration?.cancel()
        decoration = viewModelScope.launch {
            coroutineScope {
                val limit = kotlinx.coroutines.sync.Semaphore(8)
                val decorated =
                    list
                        .map { row ->
                            async {
                                limit.acquire()
                                try {
                                    val (preview, outgoing) = previewFor(row, cached)
                                    val unread = unreadFor(row)
                                    Triple(row.id, preview to outgoing, unread)
                                } finally {
                                    limit.release()
                                }
                            }
                        }
                        .map { it.await() }
                        .associateBy { it.first }
                coroutineContext.ensureActive()
                _conversations.value =
                    _conversations.value.map { row ->
                        val next = decorated[row.id] ?: return@map row
                        val (preview, outgoing) = next.second
                        if (preview.value == MessageRepository.LOCKED_PREVIEW)
                            row.copy(unreadCount = next.third)
                        else
                            row.copy(
                                preview = preview,
                                previewIsOutgoing = outgoing,
                                unreadCount = next.third,
                            )
                    }
            }
            withContext(Dispatchers.IO) { services.messageCache?.prune() }
        }
    }

    /** アカウントが分かった時点でプロフィールと招待コードを埋める。 */
    fun bind(user: net.rinowa.app.auth.RinowaUser) {
        binding?.cancel()
        binding = viewModelScope.launch {
            // 圏外で起動しても、つながったら続きをやる。1回きりだと、招待コードも通知の登録も次の起動まで無い。
            var attempt = 0L
            while (true) {
                val profile = services.users.ensureProfile(user).getOrNull()
                val code = profile?.let { services.users.inviteCode(it.id).getOrNull() }
                if (profile != null) myProfile = profile
                if (code != null) {
                    inviteCode = code
                    break
                }
                kotlinx.coroutines.delay(net.rinowa.app.data.reconnectDelayMs(++attempt))
            }
            services.settings.push(me)
            // アカウントができたので、その下に登録する。Firebase はサインインの
            // ずっと前にトークンを渡していることがある（PushTokenRegistrar を参照）。
            services.registerPushToken(me)
        }
    }

    /**
     * 名前の下の1行を、この端末で開いたもの。
     *
     * 保存されているプレビューは使えない。会話ドキュメントには一覧を描くための プレビューが入っていて、それはサーバーから読める。本文を暗号化したあとに
     * そこへ本文を書くと、**全会話の最新の1行**（たいてい一番大事な行）を渡すことになる。 なので送信側は目印だけを置く。
     *
     * 読める版はここで作る。この端末が最新のメッセージを取ってきて自分の鍵で開く （通知と同じやり方）。一覧には言われたことが出るが、間に立った誰にも読めていない。
     *
     * 鍵が来ていないときや、端末ができる前のメッセージのときは目印のまま。 「何かある」と言いつつ中身を知ったふりをしない、正しい落とし方。
     */
    private suspend fun previewFor(
        conversation: Conversation,
        cached: Map<String, MessageCache.Entry>,
    ): Pair<MessageText, Boolean> {
        if (conversation.preview.value != MessageRepository.LOCKED_PREVIEW) {
            return conversation.preview to conversation.previewIsOutgoing
        }

        // 一度開いた1行は、この端末に置いてある。
        //
        // 最新の写しなら復号不要。古い写しは先に画面へ出し、ここで新着を開く。
        val entry = cached[conversation.id.value]
        if (entry != null && entry.sentAt >= conversation.lastTimestampMs) {
            entry.body?.let {
                return MessageText(it) to (entry.senderId == me.value)
            }
        }

        // 無いか古いときだけ、Firestore の手元の写しから読んで開く。**ここが重い。**
        // 会話の数だけ Megolm の復号が走るので、開いたものは覚えておく。
        val newest =
            net.rinowa.app.data.StartupClock.span("NEWEST_FOR_CACHE") { services.messages.newestForCache(conversation.id, me) }
                ?: return conversation.preview to conversation.previewIsOutgoing
        withContext(Dispatchers.IO) {
            services.messageCache?.put(
                me,
                listOf(
                    MessageCache.Entry(
                        conversationId = conversation.id.value,
                        messageId = newest.messageId,
                        senderId = newest.senderId.value,
                        sentAt = newest.sentAt,
                        kind = newest.kind,
                        body = newest.body,
                    )
                ),
            )
        }
        return MessageText(newest.body) to (newest.senderId == me)
    }

    /**
     * 一覧が画面に戻ってきたら数え直す。
     *
     * スレッドを読むと `conversations/{id}/reads/{me}` に書くが、これは**サブ コレクション**で、会話ドキュメント自体は変わらない。だから一覧の元になる
     * フローは再送されず、読んだあともバッジが残っていた。「すべて既読」だけで 消えていたのは、その経路がメモリ上の一覧を直接いじっていたから。
     */
    fun refreshVisibleState() {
        unreadMemo.clear()
        viewModelScope.launch {
            val cached =
                withContext(Dispatchers.IO) {
                    services.messageCache?.newestPerConversation().orEmpty()
                }
            refreshRows(rawConversations, cached)
            requestContactRefresh(rawConversations)
        }
    }

    private suspend fun unreadFor(conversation: Conversation): Int {
        val since =
            services.conversations.lastReadAt(me, conversation.id)
                ?: return _conversations.value.firstOrNull { it.id == conversation.id }?.unreadCount
                    ?: 0
        // 一度も開いていない会話。全部が新着だが、履歴を全部数えるのは会話の全読み込みに
        // なる。最初に開くまではバッジを出さない。
        if (since <= 0L) return 0
        if (conversation.lastTimestampMs <= since) return 0
        val now = android.os.SystemClock.elapsedRealtime()
        val previous = unreadMemo[conversation.id]
        if (
            previous != null &&
                previous.latest == conversation.lastTimestampMs &&
                previous.since == since &&
                now - previous.checkedAt < 30_000
        )
            return previous.count
        return services.messages
            .unreadCount(conversation.id, me, since)
            .fold(
                onSuccess = { count ->
                    if (unreadMemo.size >= 200)
                        unreadMemo.remove(unreadMemo.minBy { it.value.checkedAt }.key)
                    unreadMemo[conversation.id] =
                        UnreadMemo(conversation.lastTimestampMs, since, count, now)
                    count
                },
                onFailure = {
                    previous?.count
                        ?: _conversations.value
                            .firstOrNull { it.id == conversation.id }
                            ?.unreadCount
                        ?: 0
                },
            )
    }

    /**
     * グループに入れられる相手。
     *
     * 友達一覧を別に持たず、1対1の会話から導く。Rinowa には「友達追加」の段階が 独自にはなく、招待コードを交換して話すことが関係そのもの。だから会話がある人が
     * ここで知っている人。一覧をもう1つ持つと、同期する対象が増え、しかも先に古くなる。
     */
    var contacts by mutableStateOf<List<UserProfile>>(emptyList())
        private set

    private suspend fun refreshContacts(list: List<Conversation>) {
        val others =
            list.filterNot { it.isGroup }.flatMap { it.memberIds }.filter { it != me }.distinct()
        if (others.isEmpty()) {
            contacts = emptyList()
            profilesById = emptyMap()
            return
        }
        coroutineScope {
            val requestedPhotos = mutableSetOf<Pair<UserId, String?>>()
            services.users.profileUpdates(others).collect { resolved ->
                profilesById = profilesById.filterKeys { it in others } + resolved
                contacts = profilesById.values.sortedBy { it.displayName }
                // 保存済みの写真はすぐ出す。無いものは別に読み込む。
                resolved.values.forEach { profile ->
                    if (requestedPhotos.add(profile.id to profile.photoHash))
                        launch {
                            services.photos?.fetch(profile.id, profile.photoHash)
                        }
                }
            }
        }
    }

    /** 解決済みのプロフィール。行に頭文字ではなく写真を出すため。 */
    var profilesById by mutableStateOf<Map<UserId, UserProfile>>(emptyMap())
        private set

    /** 1対1の会話の相手。行のアイコン用。 */
    fun counterpart(conversation: Conversation): UserProfile? =
        if (conversation.isGroup) {
            null
        } else {
            conversation.memberIds.firstOrNull { it != me }?.let { profilesById[it] }
        }

    fun createGroup(
        title: String,
        members: List<UserId>,
        onResult: (StartChatOutcome) -> Unit,
    ) {
        viewModelScope.launch {
            if (members.isEmpty()) {
                onResult(StartChatOutcome.Failed)
                return@launch
            }
            services.conversations
                .createGroup(me, members, title)
                .fold(
                    onSuccess = { onResult(StartChatOutcome.Opened(it)) },
                    onFailure = { onResult(StartChatOutcome.Failed) },
                )
        }
    }

    fun startDirect(rawCode: String, onResult: (StartChatOutcome) -> Unit) {
        viewModelScope.launch {
            val code = UserRepository.normalise(rawCode)
            services.users
                .findByInviteCode(code)
                .fold(
                    onSuccess = { found ->
                        when {
                            found == null -> onResult(StartChatOutcome.NotFound)
                            found.id == me -> onResult(StartChatOutcome.Yourself)
                            else ->
                                services.conversations
                                    .openDirect(me, found.id)
                                    .fold(
                                        onSuccess = { onResult(StartChatOutcome.Opened(it)) },
                                        onFailure = { onResult(StartChatOutcome.Failed) },
                                    )
                        }
                    },
                    // 照会そのものが失敗したときに NotFound を出さない。「見つかりません
                    // でした」と言われた人はコードを疑って打ち直すが、直すところは
                    // そこではない。
                    onFailure = { onResult(StartChatOutcome.Failed) },
                )
        }
    }

    fun leave(id: ConversationId) {
        viewModelScope.launch { services.conversations.leave(me, id) }
    }

    /** [markAllRead] にやることがあれば true。 */
    val hasUnread: Boolean
        get() = _conversations.value.any { it.unreadCount > 0 }

    /**
     * どれも開かずに全部を既読にする。
     *
     * ここで**やらない**ことに注意: 本文を1件も取得しない。既読は会話ごと・人ごとの 時刻として記録されるので、バッジを消すのは書き込みであって、誰かのメッセージを 読むことではない。
     */
    fun markAllRead(onDone: (Int) -> Unit = {}) {
        viewModelScope.launch {
            val unread = _conversations.value.filter { it.unreadCount > 0 }
            unread.forEach { services.conversations.markRead(me, it.id) }
            _conversations.value = _conversations.value.map { it.copy(unreadCount = 0) }
            onDone(unread.size)
        }
    }
}
