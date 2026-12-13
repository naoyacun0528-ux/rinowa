package blog.nextlab.echo.ui.chat

import android.content.Context
import android.net.Uri
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import blog.nextlab.echo.core.model.Conversation
import blog.nextlab.echo.core.model.MediaId
import blog.nextlab.echo.core.model.Message
import blog.nextlab.echo.core.model.MessageContent
import blog.nextlab.echo.core.model.MessageId
import blog.nextlab.echo.core.model.MessageStatus
import blog.nextlab.echo.core.model.MessageText
import blog.nextlab.echo.core.model.ReplyPreview
import blog.nextlab.echo.core.model.StickerId
import blog.nextlab.echo.core.model.UserId
import blog.nextlab.echo.core.model.UserProfile
import blog.nextlab.echo.core.model.previewText
import blog.nextlab.echo.data.LocalStickerStore
import blog.nextlab.echo.data.MediaImages
import blog.nextlab.echo.data.RinowaServices
import blog.nextlab.echo.media.VideoTranscoder
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 会話1つ分。
 *
 * 本文の監視はプロフィール取得と並行。送信待ちの行はリポジトリが同じ id で統合する。
 */
class ChatViewModel(
    private val services: RinowaServices,
    private val stickers: LocalStickerStore,
    private val me: UserId,
    private val conversation: Conversation,
) : ViewModel() {

    private val entryTiming = blog.nextlab.echo.data.EntryTiming.current()

    val pagination = blog.nextlab.echo.data.CursorPagination()

    private val _messages = MutableStateFlow(services.messages.cachedMessages(conversation.id, me))
    val messages: StateFlow<List<Message>> = _messages.asStateFlow()

    var loading by mutableStateOf(_messages.value.isEmpty())
        private set

    var sendFailed by mutableStateOf(false)
        private set

    /** 招待の段階（友達追加待ち）なら false。 */
    var accepted by mutableStateOf(conversation.acceptedByMe)
        private set

    fun accept(onDone: () -> Unit = {}) {
        viewModelScope.launch {
            services.conversations.accept(me, conversation.id).onSuccess {
                accepted = true
                onDone()
            }
        }
    }

    private var mediaBindingJob: kotlinx.coroutines.Job? = null
    private var mediaBindingPending = emptyList<blog.nextlab.echo.media.MediaReference>()

    private var profiles: Map<UserId, UserProfile> =
        services.users.peekProfiles(conversation.memberIds.filter { it != me })

    /** 相手側の通知に出すべきタイトル。 */
    private var myDisplayName: String = ""

    /** 会話ごとに1回だけ解決する。行に文字ではなく顔を出すため。 */
    var senderProfiles by mutableStateOf(profiles)
        private set

    /** 取得済みのスタンプ id。同じスタンプが並んでも1回で済む。 */
    private val requestedStickers = mutableSetOf<StickerId>()

    /** 相手の既読位置。自分のメッセージの「既読」を決める。 */
    private val reads = MutableStateFlow(services.messages.cachedReads(conversation.id, me))

    /**
     * この画面を開いている間に自分のメッセージが読まれると増える。
     *
     * フラグではなく回数。画面は変化のたびに触覚を鳴らすので、真偽値だと戻す処理が もう1つ必要になる。
     */
    var readPulse by mutableStateOf(0)
        private set

    private val readFeedback = ReadReceiptFeedback()

    init {
        entryTiming?.mark(
            if (_messages.value.isEmpty()) blog.nextlab.echo.data.EntryTiming.Stage.HOT_THREAD_MISS
            else blog.nextlab.echo.data.EntryTiming.Stage.HOT_THREAD_HIT
        )
        entryTiming?.mark(blog.nextlab.echo.data.EntryTiming.Stage.VIEW_MODEL)
        // 一覧の写しを捨てる順を、開いた順にする。
        //
        // 届いた順で捨てると、遡って読んでいた会話の1行から消える。**古い会話でも、
        // さっき開いたならまた開く。**
        viewModelScope.launch(Dispatchers.IO) {
            services.messageCache?.markOpened(me, conversation.id)
        }
        viewModelScope.launch {
            combine(
                    services.messages.observe(conversation.id, me, profiles, pagination),
                    reads,
                ) { list, readAt ->
                    applyReadState(list, readAt)
                }
                .collect { list ->
                    if (list.isNotEmpty())
                        entryTiming?.mark(blog.nextlab.echo.data.EntryTiming.Stage.VIEW_DATA)
                    val removed =
                        _messages.value
                            .filter { old -> list.none { it.id == old.id } }
                            .map { it.id.value }
                    val retracted =
                        list.filter { it.content is MessageContent.Retracted }.map { it.id.value }
                    if (removed.isNotEmpty() || retracted.isNotEmpty())
                        viewModelScope.launch(Dispatchers.IO) {
                            (removed + retracted).distinct().forEach {
                                services.messageCache?.remove(conversation.id, it)
                            }
                        }
                    _messages.value = list.map { message ->
                        message.copy(
                            senderName =
                                if (message.isOutgoing) "自分"
                                else profiles[message.senderId]?.displayName ?: message.senderName
                        )
                    }
                    // 保存するのは画面に出している既読の状態。重ねる前の「送信済み」の行ではない。
                    services.messages.cacheDisplayed(conversation.id, me, _messages.value)
                    loading = false
                    mediaBindingPending = blog.nextlab.echo.media.ownedMediaReferences(list, me)
                    if (mediaBindingPending.isNotEmpty() && mediaBindingJob?.isActive != true)
                        mediaBindingJob = viewModelScope.launch {
                            do {
                                val batch = mediaBindingPending
                                services.mediaStore?.bindOwned(
                                    conversation.id.value,
                                    me.value,
                                    batch,
                                )
                            } while (batch != mediaBindingPending)
                        }
                    resolveMissingStickers(list)
                    notePulse(list)
                }
        }
        viewModelScope.launch {
            reads.value =
                blog.nextlab.echo.data.mergeReadPositions(
                    reads.value,
                    services.messages.loadReads(conversation.id, me),
                )
            services.conversations.observeReads(conversation.id).collect {
                reads.value = blog.nextlab.echo.data.mergeReadPositions(reads.value, it)
                val confirmed =
                    reads.value.filterKeys { user -> user != me && user in conversation.memberIds }
                viewModelScope.launch {
                    services.messages.saveReads(conversation.id, me, confirmed)
                }
            }
        }
        refreshProfiles()
    }

    suspend fun readPosition(): Long? =
        blog.nextlab.echo.data.StartupClock.span("READ_POSITION") {
            services.conversations.lastReadAt(me, conversation.id, preferCache = true)
        }

    fun retryOpening() {
        services.messages.keysChanged()
    }

    private var profileJob: kotlinx.coroutines.Job? = null

    fun refreshProfiles() {
        if (profileJob?.isActive == true) return
        profileJob = viewModelScope.launch {
            kotlinx.coroutines.coroutineScope {
                // 自分の通知の題名を決める処理で、相手の写真を待たせない。
                launch {
                    services.users.profileUpdates(listOf(me)).collect { own ->
                        own[me]?.let { myDisplayName = it.displayName }
                    }
                }
                val requestedPhotos = mutableSetOf<Pair<UserId, String?>>()
                services.users.profileUpdates(conversation.memberIds.filter { it != me }).collect {
                    resolved ->
                    profiles = profiles + resolved
                    senderProfiles = profiles
                    _messages.value =
                        _messages.value.map { message ->
                            message.copy(
                                senderName =
                                    if (message.isOutgoing) "自分"
                                    else
                                        profiles[message.senderId]?.displayName
                                            ?: message.senderName
                            )
                        }
                    resolved.values.forEach { profile ->
                        if (requestedPhotos.add(profile.id to profile.photoHash))
                            launch {
                                services.photos?.fetch(profile.id, profile.photoHash)
                            }
                    }
                }
            }
        }
    }

    /**
     * 全員が読み過ぎたら、自分のメッセージを既読にする。
     *
     * 決めるのは一番遅い人。5人中1人が読んだだけで既読と出すのは画面が吐く小さな嘘で、 この種の嘘は気付かれる。
     */
    private fun applyReadState(list: List<Message>, readAt: Map<UserId, Long>): List<Message> {
        return blog.nextlab.echo.data.applyReadPositions(
            list,
            conversation.memberIds.filter { it != me },
            readAt,
        )
    }

    private fun notePulse(list: List<Message>) {
        if (readFeedback.observe(list, android.os.SystemClock.elapsedRealtime())) readPulse++
    }

    private var lastMarkedRead = 0L

    suspend fun markRead() {
        services.messages.markViewed(conversation.id, me, _messages.value)
        val through =
            _messages.value
                .lastOrNull {
                    it.content !is MessageContent.Locked &&
                        it.content !is MessageContent.Retracted &&
                        it.status != MessageStatus.Sending &&
                        it.status != MessageStatus.Failed
                }
                ?.timestampMs ?: return
        if (through <= lastMarkedRead) return
        blog.nextlab.echo.data.StartupClock.mark("READ_MARK_BEGIN")
        // 呼び出す画面のEffectに従う。背面化・スクロール・退室で再試行も取り消される。
        if (
            retryReadReceipt(
                send = {
                    blog.nextlab.echo.data.StartupClock.span("READ_MARK_SEND") {
                        services.conversations.markRead(me, conversation.id, through)
                    }
                },
                failed = {
                    blog.nextlab.echo.data.StartupClock.mark(
                        "READ_MARK_FAIL ${it::class.java.simpleName} code=${(it as? com.google.firebase.firestore.FirebaseFirestoreException)?.code}"
                    )
                    blog.nextlab.echo.crypto.CryptoProblems.record("markRead", it)
                },
            )
        )
            lastMarkedRead = maxOf(lastMarkedRead, through)
    }

    fun sendText(body: String, replyTo: Message?) {
        val trimmed = body.trim()
        if (trimmed.isEmpty()) return
        send(MessageContent.Text(MessageText(trimmed)), replyTo)
    }

    fun sendSticker(id: StickerId, replyTo: Message?) {
        // メッセージが持つのは id だけ。docs/STICKER_ARCHITECTURE.md。
        send(MessageContent.Sticker(id), replyTo)
    }

    /** 選ばれた写真を変換している間 true。入力欄がそう言えるように。 */
    var preparingPhoto by mutableStateOf(false)
        private set

    /** 送信中は別に持つ。失敗する理由が違うため。 */
    var uploadingPhoto by mutableStateOf(false)
        private set

    /**
     * 取得を頼んだ写真。1回で済ませるため。
     *
     * 無いと、写真が再コンポーズされるたびに取得が始まる。
     */
    private val requestedMedia = mutableSetOf<MediaId>()

    /** 写真が届いたら増やす。仮画像を出していた行が描き直される。 */
    var mediaRevision by mutableStateOf(0)
        private set

    /**
     * 画面に出ていて、まだ端末に無い写真を取りに行く。
     *
     * スレッドを開いたときにまとめてではなく、行から呼ぶ。写真が200枚ある会話でも、 落とすのは見えている2枚。
     */
    fun requestMedia(id: MediaId, key: ByteArray? = null) {
        val media =
            services.media
                ?: run {
                    android.util.Log.w("Rinowa/media", "写真の置き場そのものが無い")
                    return
                }
        if (media.cached(id) != null) return
        if (media.isKnownMissing(id)) return
        if (!requestedMedia.add(id)) return
        android.util.Log.i(
            "Rinowa/media",
            "${id.value.take(8)}: 取りに行く（鍵は${if (key == null) "無し" else "有り"}）",
        )
        viewModelScope.launch {
            if (media.fetch(id, key)) {
                mediaAttempts.remove(id)
                mediaRevision++
                return@launch
            }
            // 取れなかった。届いた上で中身が違っていた写真（isKnownMissing）は、
            // 何度頼んでも同じなのでここで終わり。圏外や一時的な失敗はそうではない。
            // requestedMedia から外し、描き直しを促せば、**まだ画面に出ている行だけ**が
            // もう一度頼む。閉じた会話や流れていった写真は誰も頼まないので止まる。
            if (media.isKnownMissing(id)) return@launch

            // 間隔は試すたびに伸ばす。1回目は電波の切れ目のことが多く、そこで
            // 何十秒も待たせる理由が無い。ずっと圏外なら15秒おきに落ち着く。
            val attempt = (mediaAttempts[id] ?: 0) + 1
            mediaAttempts[id] = attempt
            delay(RETRY_MEDIA_MS * attempt.coerceAtMost(5))
            requestedMedia.remove(id)
            mediaRevision++
        }
    }

    /** 何回取り損ねたか。次にいつ頼み直すかを決めるためだけのもの。 */
    private val mediaAttempts = mutableMapOf<MediaId, Int>()

    fun cachedMedia(id: MediaId) = services.media?.cached(id)

    /** 再生用の通信路。動画は取得せず、再生しながら読む。 */
    val mediaStore
        get() = services.mediaStore

    /**
     * 端末が既に持っている平文のファイル。
     *
     * 送信者は送る前から持っている。サーバーから流し直すと自分の動画を自分で ダウンロードすることになる。
     */
    fun localVideo(id: MediaId) = services.media?.pinFile(id, this)

    /**
     * 保存用にオリジナルを取りに行く。
     *
     * 保存を押して選んだときだけ。表示のためには一度も触らない（圧縮版も送るのはそのため）。
     */
    suspend fun originalPhoto(image: MessageContent.Image): java.io.File? {
        val media = services.media ?: return null
        val id = image.originalId ?: return null
        val key = image.originalKey ?: return null
        return media
            .fetchOriginal(id, key)
            .onSuccess { fetchedOriginals += id }
            .onFailure { android.util.Log.w("Rinowa/media", "original fetch failed", it) }
            .getOrNull()
    }

    /**
     * [originalPhoto] が端末に置いた一時ファイル。
     *
     * ギャラリーへ書き出したあとも `filesDir/media/<id>.original` に残る。原寸の 写真なので1枚数MB、しかも利用者からは見えない。書き出しの終わりを知っている
     * のはビューア側なので、この画面を閉じるまで持って、そこでまとめて片付ける。
     */
    private val fetchedOriginals = mutableSetOf<MediaId>()

    /**
     * 会話を閉じたところで、取り寄せた原寸の複製を片付ける。
     *
     * 消すのは `<id>.original` だけ。保存のためにこのアプリがさっき作った複製で、 写真そのものは吹き出しの圧縮版も保管庫のオリジナルも別にある。ここへ来る
     * のは会話が画面から降りたあとで、書き出しを走らせていたスコープはもう無い。
     */
    override fun onCleared() {
        val media = services.media ?: return
        fetchedOriginals.forEach(media::discardOriginal)
        fetchedOriginals.clear()
        media.releaseFiles(this)
    }

    /**
     * ギャラリー保存用に、動画を丸ごと復号する。
     *
     * 再生はこれを呼ばない（範囲で読む）。全部が一度に要るのは保存だけなので、 頼まれてから落とす。
     */
    suspend fun wholeVideo(video: MessageContent.Video): java.io.File? {
        val media = services.media ?: return null
        val key = video.mediaKey ?: return null
        media.fetch(video.mediaId, key)
        return media.pinFile(video.mediaId, this)
    }

    /** 1対1の通話相手を画面側が決められるように公開する。 */
    val meId: UserId
        get() = me

    /** そのまま出す。黙って失敗した写真は説明のしようがない。 */
    var photoError by mutableStateOf<String?>(null)
        private set

    fun dismissPhotoError() {
        photoError = null
    }

    /**
     * 選ばれた写真を送る。
     *
     * 元のファイルは送らない。[MediaImages] でデコード・縮小・再エンコードしてから出す。 これで EXIF が落ち、カメラが書き込んだ位置情報も一緒に消える。
     * docs/MEDIA_ARCHITECTURE.md §1。
     *
     * メインスレッドから外す。1200万画素をメインで解くと、ピッカーが閉じるときの アニメーションが全部落ちる。
     */
    fun sendPhoto(source: Uri, reader: Context, replyTo: Message?) {
        if (preparingPhoto) return
        preparingPhoto = true
        photoError = null
        viewModelScope.launch {
            val prepared =
                withContext(Dispatchers.Default) {
                    runCatching { MediaImages.prepare(source, reader) }
                }
            preparingPhoto = false
            val image = prepared.getOrElse {
                photoError = "${it::class.simpleName}: ${it.message.orEmpty()}"
                return@launch
            }

            // 写真を先に上げてからメッセージを書く。逆だと、まだ無いバイト列を指す
            // メッセージが画面に出る。内容アドレスなので、既に保管済みなら上げ直しは無料。
            val media = services.media
            if (media == null) {
                photoError = "写真の保存先が使えません"
                return@launch
            }
            uploadingPhoto = true
            val stored = media.publish(image.bytes, conversation.id.value)
            uploadingPhoto = false
            val object_ = stored.getOrElse {
                photoError = "アップロードに失敗: ${it::class.simpleName} ${it.message.orEmpty()}"
                return@launch
            }

            // 端末が「オリジナルも送る」設定なら、そのままのファイルも。
            //
            // 圧縮版はこの時点でもうメッセージになりかけているので、ここで失敗しても
            // 失うのはオリジナルだけ。両方欲しいのは分かるが、通ったほうまで捨てる理由にはならない。
            val original =
                if (services.settings.localSendsOriginals()) {
                    runCatching {
                        reader.contentResolver.openInputStream(source)?.use { stream ->
                            media.publishOriginal(stream, conversation.id.value).getOrThrow()
                        }
                    }
                        .onFailure {
                            android.util.Log.w("Rinowa/media", "original upload failed", it)
                            photoError = "オリジナルは送れませんでした（写真は送信済み）"
                        }
                        .getOrNull()
                } else {
                    null
                }

            send(
                MessageContent.Image(
                    // id は写真ではなく暗号化後のファイルのハッシュ。保管庫が検証するのも、
                    // 相手が要求するのもそれ。隣の鍵だけが中身を開ける手段で、これは
                    // ドキュメントではなく封の中を通る。
                    mediaId = object_.id,
                    width = image.width,
                    height = image.height,
                    thumbnail = image.thumbnail,
                    byteCount = object_.byteCount,
                    mediaKey = object_.key,
                    originalId = original?.id,
                    originalKey = original?.key,
                    originalBytes = original?.byteCount,
                    originalMime =
                        original?.let {
                            reader.contentResolver.getType(source) ?: "image/jpeg"
                        },
                ),
                replyTo,
            )
        }
    }

    /** 変換中と送信中の 0..100。何もしていなければ null。 */
    var videoProgress by mutableStateOf<Int?>(null)
        private set

    /**
     * 選ばれた動画を送る。
     *
     * 送る前にこの端末で 720p に変換し（VideoTranscoder）、暗号化して分割で上げる。 4K の1分なら数十秒の実作業になるので、ぐるぐるではなく進捗を出す。止まって見える
     * 円は30秒続くとハングと区別が付かず、ハングだと思った人はもう一度送信を押す。
     *
     * カメラが書いたファイルそのものは送らない。再エンコードで位置情報も落ちる。
     */
    @androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
    fun sendVideo(source: Uri, reader: Context, replyTo: Message?) {
        if (videoProgress != null) return
        photoError = null
        videoProgress = 0

        viewModelScope.launch {
            val media = services.media
            if (media == null) {
                photoError = "動画の保存先が使えません"
                videoProgress = null
                return@launch
            }

            val working =
                java.io.File.createTempFile(
                    "video",
                    ".mp4",
                    reader.cacheDir,
                )

            try {
                val encoded = runCatching {
                    VideoTranscoder.transcode(
                        context = reader,
                        source = source,
                        destination = working,
                    ) { percent ->
                        videoProgress = percent / 2
                    }
                }
                    .getOrElse {
                        photoError = "動画を変換できませんでした: " + it.message.orEmpty()
                        return@launch
                    }

                // 変換と送信は別の作業だが、押した人には1つの「まだ」なので1本の帯にする。
                val stored =
                    media
                        .publishFile(working, conversation.id.value) { sent, total ->
                            videoProgress =
                                if (total > 0) {
                                    50 + (sent * 50L / total).toInt()
                                } else {
                                    50
                                }
                        }
                        .getOrElse {
                            photoError = "アップロードに失敗: " + it.message.orEmpty()
                            return@launch
                        }

                send(
                    MessageContent.Video(
                        mediaId = stored.id,
                        width = encoded.width,
                        height = encoded.height,
                        durationMs = encoded.durationMs,
                        thumbnail = encoded.poster,
                        byteCount = stored.byteCount,
                        sealedBytes = stored.sealedBytes,
                        mediaKey = stored.key,
                    ),
                    replyTo,
                )
            } finally {
                working.delete()
                videoProgress = null
            }
        }
    }

    private fun send(
        content: MessageContent,
        replyTo: Message?,
        retryId: MessageId? = null,
        retryReply: ReplyPreview? = null,
    ) {
        sendFailed = false
        viewModelScope.launch {
            services.messages
                .send(
                    conversationId = conversation.id,
                    sender = me,
                    content = content,
                    replyTo =
                        retryReply
                            ?: replyTo?.let {
                                ReplyPreview(it.id, it.senderName, it.content.previewText())
                            },
                    // 読めるべき全員。会話の参加者が読めていないときは自分だけになり、
                    // 誰にも配れないぶん目に見えて失敗する（黙って平文になるよりよい）。
                    members = conversation.memberIds.ifEmpty { listOf(me) },
                    messageId = retryId ?: services.messages.newMessageId(conversation.id),
                )
                .fold(
                    onSuccess = {
                        // 書き込みのあと、しかも書き込みを止めない。配達は Firestore がやる。
                        // push は肩を叩くだけなので、失敗しても失うのは通知だけ。PushSender を参照。
                        services.push?.notify(
                            conversationId = conversation.id,
                            senderName = myDisplayName,
                            messageId = it.value,
                            // 暗号化しているときは本文を載せない。
                            //
                            // push は push.php と Google を通る。本文を載せると、アプリを
                            // 閉じている間に届くメッセージ（＝ほとんど）の平文がその経路を通る。
                            // 受け取る端末はもうメッセージを持っていて、push は見に行けと
                            // 伝えるだけでよい。
                            body =
                                if (services.messages.encrypts) {
                                    MessageText("新しいメッセージ")
                                } else {
                                    content.previewText()
                                },
                        )
                    },
                    onFailure = { sendFailed = true },
                )
        }
    }

    /** 失敗した送信を同じIDで再試行する。 */
    fun retry(message: Message) {
        if (message.isOutgoing && message.status == MessageStatus.Failed)
            send(
                message.content,
                message.replyTo?.let { preview ->
                    _messages.value.firstOrNull { it.id == preview.messageId }
                },
                message.id,
                message.replyTo,
            )
    }

    /** 一人1つ。同じものは外し、別のものに置き換える。認可はサーバーでも検査する。 */
    fun react(messageId: MessageId, paletteIndex: Int) {
        val current =
            _messages.value
                .firstOrNull { it.id == messageId }
                ?.reactions
                ?.firstOrNull { it.mine }
                ?.paletteIndex

        viewModelScope.launch {
            services.messages.react(
                conversationId = conversation.id,
                messageId = messageId,
                me = me,
                paletteIndex = if (current == paletteIndex) null else paletteIndex,
            )
        }
    }

    fun delete(messageId: MessageId) {
        viewModelScope.launch { services.messages.delete(conversation.id, messageId) }
    }

    /**
     * 自分のメッセージを取り消す。
     *
     * @param onDone 読んだ相手がいて印を表示するなら true。
     */
    fun retract(messageId: MessageId, onDone: (leftMark: Boolean) -> Unit = {}) {
        val message = _messages.value.firstOrNull { it.id == messageId } ?: return
        if (!message.isOutgoing) return

        viewModelScope.launch {
            services.messages
                .retract(
                    conversationId = conversation.id,
                    messageId = messageId,
                    me = me,
                    members = conversation.memberIds,
                )
                .onSuccess(onDone)
        }
    }

    /**
     * まだ持っていないスタンプ画像を取りに行く。
     *
     * 必要になった吹き出しからではなくメッセージの流れから呼ぶので、素早く通り過ぎた スタンプも1回で解決して持っておける。同じ id の同時要求はストア側でまとめられる。
     */
    private fun resolveMissingStickers(list: List<Message>) {
        list
            .asSequence()
            .mapNotNull { (it.content as? MessageContent.Sticker)?.stickerId }
            .filter { stickers.asset(it) == null && it !in requestedStickers }
            .distinct()
            .toList()
            .forEach { id ->
                requestedStickers += id
                viewModelScope.launch { stickers.fetchAndPersist(id) }
            }
    }
}

/**
 * 取り損ねた写真をもう一度頼むまでの、いちばん短い間隔。
 *
 * 短すぎると圏外の端末が数秒おきに同じ失敗を繰り返し、長すぎると電波が戻っても しばらく灰色のままになる。3秒から始めて、続けて失敗するぶんだけ伸ばす。
 */
private const val RETRY_MEDIA_MS = 3_000L
