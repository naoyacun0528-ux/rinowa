package net.rinowa.app.ui.chat

import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import net.rinowa.app.R
import net.rinowa.app.calls.CallKind
import net.rinowa.app.core.analytics.AnalyticsEvent
import net.rinowa.app.core.analytics.AttachmentType
import net.rinowa.app.core.analytics.ConversationType
import net.rinowa.app.core.analytics.MessageContentKind
import net.rinowa.app.core.analytics.StickerKind
import net.rinowa.app.core.designsystem.FrostedBar
import net.rinowa.app.core.designsystem.RinowaConfirmDialog
import net.rinowa.app.core.designsystem.RinowaDimens
import net.rinowa.app.core.designsystem.RinowaMotion
import net.rinowa.app.core.designsystem.RinowaSwipe
import net.rinowa.app.core.designsystem.RinowaTheme
import net.rinowa.app.core.designsystem.backdropSource
import net.rinowa.app.core.designsystem.preferHighFrameRate
import net.rinowa.app.core.designsystem.rememberBackdropState
import net.rinowa.app.core.haptics.HapticToken
import net.rinowa.app.core.haptics.LocalRinowaHaptics
import net.rinowa.app.core.model.Conversation
import net.rinowa.app.core.model.Message
import net.rinowa.app.core.model.MessageContent
import net.rinowa.app.core.model.MessageId
import net.rinowa.app.core.model.MessageStatus
import net.rinowa.app.core.model.StickerId
import net.rinowa.app.core.model.StickerOrigin
import net.rinowa.app.data.EntryTiming
import net.rinowa.app.data.ProfilePhotos
import net.rinowa.app.notifications.RinowaMessagingService
import net.rinowa.app.ui.LocalAnalytics
import net.rinowa.app.ui.LocalCalls
import net.rinowa.app.ui.LocalStickers
import kotlinx.coroutines.launch

private const val MAX_DRAFT = 4000

@Composable
fun ChatScreen(
    viewModel: ChatViewModel,
    conversation: Conversation,
    photos: ProfilePhotos?,
    onBack: () -> Unit,
    onOpenSafety: () -> Unit = {},
) {
    val colors = RinowaTheme.colors
    val haptics = LocalRinowaHaptics.current
    val analytics = LocalAnalytics.current
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current
    val entryTiming = remember(conversation.id) { EntryTiming.current() }
    androidx.compose.runtime.SideEffect { entryTiming?.mark(EntryTiming.Stage.COMPOSE) }

    // スレッドは Firestore から来る。送信はまずローカルキャッシュに書くので、
    // 新しい吹き出しはタップしたフレームでこの流れに乗って現れる。ChatViewModel を参照。
    val allMessages by viewModel.messages.collectAsStateWithLifecycle()
    val hideContext = LocalContext.current
    val hiddenBefore by
        remember(viewModel.meId) {
                net.rinowa.app.data.HiddenUnreadable.before(hideContext, viewModel.meId)
            }
            .collectAsStateWithLifecycle()
    val messages =
        remember(allMessages, hiddenBefore) {
            net.rinowa.app.data.HiddenUnreadable.visible(allMessages, hiddenBefore)
        }
    var askingToHide by remember(conversation.id) { mutableStateOf(false) }
    if (askingToHide)
        RinowaConfirmDialog(
            title = stringResource(R.string.message_locked_hide_title),
            message = stringResource(R.string.message_locked_hide_body),
            confirmLabel = stringResource(R.string.message_locked_hide_confirm),
            cancelLabel = stringResource(R.string.message_locked_hide_cancel),
            destructive = true,
            onDismiss = { askingToHide = false },
            onConfirm = {
                askingToHide = false
                net.rinowa.app.data.HiddenUnreadable.hide(hideContext, viewModel.meId, messages)
            },
        )
    val hasOlder by viewModel.pagination.showMore.collectAsStateWithLifecycle()
    val loadingOlder by viewModel.pagination.loading.collectAsStateWithLifecycle()
    val olderError by viewModel.pagination.error.collectAsStateWithLifecycle()
    // 読み足した分が消した行ばかりだと、押しても何も起きないように見える。読める行が出るまで続ける。
    var seekingFrom by remember(conversation.id) { mutableStateOf<Int?>(null) }
    LaunchedEffect(seekingFrom, messages.size, allMessages.size, hasOlder, loadingOlder) {
        val from = seekingFrom ?: return@LaunchedEffect
        if (loadingOlder) return@LaunchedEffect
        // 読み足した行は、まず封のまま届く。開く時間を置いてから判断する。
        kotlinx.coroutines.delay(800)
        // showMore はサーバーの確認前は偽になるので、終わりの判定には使えない。
        if (messages.size > from || !viewModel.pagination.hasMore.value || olderError) {
            seekingFrom = null
        } else {
            viewModel.pagination.loadMore()
        }
    }
    val animationStart = remember(conversation.id) { System.currentTimeMillis() }
    val animatedMessages = remember(conversation.id) { mutableSetOf<MessageId>() }
    var replyingTo by remember(conversation.id) { mutableStateOf<Message?>(null) }

    // 選ばれた Uri は一時的な許可。結果を受け取った context から読むことで、
    // 端末ごとの許可の切り方に依存しない（プロフィール切り抜きで痛い目を見た）。
    val pickerContext = LocalContext.current
    val photoPicker =
        rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
            if (uri == null) return@rememberLauncherForActivityResult
            haptics.perform(HapticToken.SoftConfirm)
            // 写真か動画かはファイル名ではなくシステムが答える型で判定する。
            // ピッカーの結果は拡張子の無い content:// のこともある。
            val kind = pickerContext.contentResolver.getType(uri).orEmpty()
            if (kind.startsWith("video/")) {
                viewModel.sendVideo(uri, pickerContext, replyingTo)
            } else {
                viewModel.sendPhoto(uri, pickerContext, replyingTo)
            }
            replyingTo = null
        }

    // 開いている会話の通知は消す。開いたときと、開いたまま次が届いたとき。
    // 読んでいる相手に「未読があります」と言い続けないため。
    LaunchedEffect(conversation.id, messages.size) {
        RinowaMessagingService.dismiss(pickerContext, conversation.id.value)
    }

    var viewingPhoto by remember(conversation.id) { mutableStateOf<Message?>(null) }
    var viewingProfile by
        remember(conversation.id) { mutableStateOf<net.rinowa.app.core.model.UserId?>(null) }

    // 通話。コントローラはこの画面より上にあるので、会話を離れても通話は続く。
    // ここは開始と表示だけ。
    val calls = LocalCalls.current
    val callPeer =
        remember(conversation.id) {
            conversation.memberIds
                .firstOrNull { it != viewModel.meId }
                .takeIf { !conversation.isGroup }
        }

    val keyboard = LocalSoftwareKeyboardController.current
    val focus = LocalFocusManager.current
    val callPermissions = rememberCallPermissions()

    /** 確認を出している通話の種類。null なら出ていない。 */
    var askCall by remember(conversation.id) { mutableStateOf<CallKind?>(null) }

    // ViewModel は一覧へ戻っても残る。入室時の回数を基準にして、過去の既読通知を再生しない。
    // この画面が開いてから増えた分だけを鳴らす。
    var consumedReadPulse by
        remember(viewModel, conversation.id) { mutableIntStateOf(viewModel.readPulse) }
    val currentReadPulse = viewModel.readPulse
    LaunchedEffect(viewModel, conversation.id, currentReadPulse) {
        if (currentReadPulse > consumedReadPulse) haptics.perform(HapticToken.ReadReceipt)
        consumedReadPulse = currentReadPulse
    }

    val stickerStore = LocalStickers.current
    val stickerPanel = remember(conversation.id) { StickerPanelState(haptics, analytics) }

    val listState = rememberLazyListState()
    val bottomSlopPx = with(density) { 80.dp.roundToPx() }
    val scrollPolicy = remember(conversation.id) { LatestScrollPolicy() }
    val dragging = listState.interactionSource.collectIsDraggedAsState()
    var followLatest by remember(conversation.id) { mutableStateOf(true) }
    LaunchedEffect(listState, conversation.id, bottomSlopPx) {
        snapshotFlow {
            Triple(
                dragging.value,
                listState.isScrollInProgress,
                listState.firstVisibleItemIndex == 0 &&
                    listState.firstVisibleItemScrollOffset < bottomSlopPx,
            )
        }
            .collect { (dragged, scrolling, nearLatest) ->
                followLatest = scrollPolicy.onScroll(dragged, scrolling, nearLatest)
            }
    }
    val showLatest by remember {
        derivedStateOf {
            listState.firstVisibleItemIndex > 0 ||
                listState.firstVisibleItemScrollOffset >= bottomSlopPx
        }
    }
    // 既読にする前に覚えておく。この境目は、開いている間（キャッシュの履歴も含めて）保つ。
    var entryReadAt by remember(conversation.id) { mutableStateOf<Long?>(null) }
    LaunchedEffect(conversation.id) {
        // 読めるまで聞き直す。分からないままだと、開いて読んでいるのに既読が付かない。
        while (entryReadAt == null) {
            entryReadAt = viewModel.readPosition()
            if (entryReadAt == null) kotlinx.coroutines.delay(5_000)
        }
    }
    val firstUnread =
        remember(messages, entryReadAt) {
            entryReadAt?.let { through ->
                messages
                    .firstOrNull {
                        !it.isOutgoing &&
                            it.timestampMs > through &&
                            it.timestampMs <= animationStart &&
                            it.content !is MessageContent.Retracted
                    }
                    ?.id
            }
        }

    val beforeUnread = messages.getOrNull(messages.indexOfFirst { it.id == firstUnread } - 1)?.id

    // 前面復帰時にプロフィールを更新する。通知の抑止はルートで管理する。
    val lifecycleOwner = LocalLifecycleOwner.current
    var resumed by
        remember(lifecycleOwner) {
            mutableStateOf(lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED))
        }
    DisposableEffect(lifecycleOwner, conversation.id) {
        val observer = LifecycleEventObserver { _, event ->
            resumed = lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)
            when (event) {
                Lifecycle.Event.ON_RESUME -> viewModel.refreshProfiles()
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
        }
    }

    // この画面が開いている間に届いたものは見られている。
    //
    // ただし画面に入っている必要がある。開いている画面の下端より下に届いたメッセージは、
    // アプリが開いているせいで通知も出ず、何も知らせるものが無い唯一の場合。
    //
    // 追いかけるのは元々下端付近にいたときだけ。遡って読んでいる人を最新まで引っ張ると、
    // 読んでいる途中で画面を奪うことになる。
    LaunchedEffect(
        entryReadAt,
        resumed,
        followLatest,
        messages
            .lastOrNull {
                it.content !is MessageContent.Locked &&
                    it.status != MessageStatus.Sending &&
                    it.status != MessageStatus.Failed
            }
            ?.let { it.id to it.timestampMs },
    ) {
        // 過去を読んでいる間や背面にある画面から、未表示の新着を既読にしない。
        if (entryReadAt == null || !resumed || !followLatest) {
            net.rinowa.app.data.StartupClock.mark("READ_GATE entry=${entryReadAt != null} resumed=$resumed follow=$followLatest")
            return@LaunchedEffect
        }
        viewModel.markRead()
    }
    var initialPositioned by remember(conversation.id) { mutableStateOf(false) }
    // 復号で同じ行の高さが変わった場合も追う。既読取得・メッセージ数には依存しない。
    LaunchedEffect(conversation.id, messages.lastOrNull()?.let { it.id to it.content }) {
        val newest = messages.lastOrNull() ?: return@LaunchedEffect
        if (!initialPositioned) {
            listState.scrollToItem(0)
            initialPositioned = true
            return@LaunchedEffect
        }
        if (newest.isOutgoing) {
            scrollPolicy.follow()
            followLatest = true
        }
        if (newest.isOutgoing || followLatest) {
            listState.animateScrollToItem(0)
        }
    }

    val conversationType =
        if (conversation.isGroup) ConversationType.Group else ConversationType.Direct

    val thresholdPx = with(density) { RinowaSwipe.ThresholdDistance.toPx() }
    val maxSwipePx = with(density) { RinowaSwipe.MaxDistance.toPx() }

    // ---- リアクションの選択 ------------------------------------------------------
    val bubbleBounds = remember { mutableMapOf<MessageId, Rect>() }
    LaunchedEffect(messages) { bubbleBounds.keys.retainAll(messages.map { it.id }.toSet()) }

    // 実行前に確認する。取り消しは戻せないし、既読のメッセージでは相手の会話に跡が残る。
    var retracting by remember { mutableStateOf<Message?>(null) }

    retracting?.let { target ->
        RinowaConfirmDialog(
            title = stringResource(R.string.retract_media_confirm_title),
            // このあと何が起きるかは説明しない。結果は2通りあるが、ここで選んでいるのは
            // 「取り消すかどうか」だけで、跡が残る話は読み物であって判断材料ではない。
            message = "",
            confirmLabel = stringResource(R.string.retract_confirm),
            destructive = true,
            onDismiss = { retracting = null },
            onConfirm = {
                retracting = null
                viewModel.retract(target.id) { leftMark ->
                    // 別々の出来事なので手触りも分ける。丸ごと消えたのか、跡に置き換わったのか。
                    haptics.perform(if (leftMark) HapticToken.Warning else HapticToken.Destructive)
                }
            },
        )
    }
    val geometry = rememberPickerGeometry()
    val picking =
        remember(conversation.id) {
            ReactionPicking(bubbleBounds, haptics, analytics, conversationType, viewModel::react)
        }

    // ---- すりガラスのバー --------------------------------------------------------
    val backdrop = rememberBackdropState()
    var topBarHeight by remember { mutableStateOf(0.dp) }
    var bottomBarHeight by remember { mutableStateOf(0.dp) }

    // スクロール位置はバーを描くときに読む。コンポーザブル本体で読むと、フリックの
    // 1フレームごとに画面全体が再コンポーズされる。
    val backdropInvalidation: () -> Unit = {
        listState.firstVisibleItemIndex
        listState.firstVisibleItemScrollOffset
        messages.size
    }

    // 焦点は切り替えではなく出し入れする。フリックが止まった瞬間にぼけが飛び付かない
    // ように、ぼけが引き終わるまで撮り続ける。
    val frost = remember { Animatable(1f) }
    var capturingBackdrop by remember { mutableStateOf(true) }
    val simplifyBlur = rememberSimplifyChatBlur(listState.isScrollInProgress)
    LaunchedEffect(simplifyBlur) {
        if (simplifyBlur) {
            frost.animateTo(0f, tween(130, easing = RinowaMotion.exitEasing))
            capturingBackdrop = false
        } else {
            capturingBackdrop = true
            frost.animateTo(1f, tween(280, easing = RinowaMotion.standardEasing))
        }
    }
    val frostAmount: () -> Float = { frost.value }

    fun sendMessage() {
        val body = viewModel.draft.trim()
        if (body.isEmpty()) return

        // 押した瞬間、吹き出しが動き始めるのと同じフレームで鳴らす。
        haptics.perform(HapticToken.Send)
        val wasReply = replyingTo != null
        val startedAt = System.currentTimeMillis()
        viewModel.sendText(body, replyingTo)
        replyingTo = null
        scope.launch { listState.animateScrollToItem(0) }

        analytics.log(
            AnalyticsEvent.MessageSent(
                // 計測に渡るのは文字数だけ。本文は渡らない（この API に文字列を受ける
                // 引数が無い）。
                characterCount = body.length,
                contentKind = MessageContentKind.Text,
                conversationType = conversationType,
                isReply = wasReply,
                attachmentType = AttachmentType.None,
                deliveryLatencyMs = System.currentTimeMillis() - startedAt,
                sendSuccess = true,
            )
        )
        if (wasReply) analytics.log(AnalyticsEvent.ReplySent(conversationType))

        viewModel.draft = ""
    }

    fun sendSticker(stickerId: StickerId) {
        haptics.perform(HapticToken.Send)
        val wasReply = replyingTo != null
        val startedAt = System.currentTimeMillis()
        // メッセージが持つのは id だけ。docs/STICKER_ARCHITECTURE.md。
        viewModel.sendSticker(stickerId, replyingTo)
        replyingTo = null
        scope.launch { listState.animateScrollToItem(0) }

        analytics.log(
            AnalyticsEvent.MessageSent(
                characterCount = 0,
                contentKind = MessageContentKind.Sticker,
                conversationType = conversationType,
                isReply = wasReply,
                attachmentType = AttachmentType.None,
                deliveryLatencyMs = System.currentTimeMillis() - startedAt,
                sendSuccess = true,
            )
        )
        // 種類だけ。スタンプの id は渡さない。
        analytics.log(
            AnalyticsEvent.StickerSent(
                stickerKind =
                    if (stickerStore.asset(stickerId)?.origin == StickerOrigin.BuiltIn) {
                        StickerKind.BuiltIn
                    } else {
                        StickerKind.Custom
                    },
                conversationType = conversationType,
                isReply = wasReply,
            )
        )
        if (wasReply) analytics.log(AnalyticsEvent.ReplySent(conversationType))

        stickerPanel.sent()
    }

    BackHandler(enabled = stickerPanel.open) { stickerPanel.close() }

    // 鍵はリスト自体。Firestore が流したときだけ変わり、入力のたびには変わらない。
    val chatItems = remember(messages) { buildChatItems(messages) }
    // 読めない行が続く区間の、最後の1行。「消す」はここにだけ出す。
    val hideAnchors =
        remember(messages) {
            messages
                .filterIndexed { index, message ->
                    message.content is MessageContent.Locked &&
                        messages.getOrNull(index + 1)?.content !is MessageContent.Locked
                }
                .mapTo(hashSetOf()) { it.id }
        }

    // 検索から開いたときは、その行まで連れていく。古ければ、出てくるまで前を読み足す。
    val searchMark = net.rinowa.app.ui.search.LocalSearchMark.current
    val rowsNow = androidx.compose.runtime.rememberUpdatedState(chatItems)
    LaunchedEffect(conversation.id, searchMark) {
        val target = searchMark?.messageId ?: return@LaunchedEffect
        repeat(120) {
            val index = rowsNow.value.asReversed().indexOfFirst { it.message.id.value == target }
            if (index >= 0 && initialPositioned) {
                scrollPolicy.release()
                followLatest = false
                listState.scrollToItem(index, -listState.layoutInfo.viewportSize.height / 3)
                return@LaunchedEffect
            }
            if (index < 0 && viewModel.pagination.showMore.value && !viewModel.pagination.loading.value)
                viewModel.pagination.loadMore()
            kotlinx.coroutines.delay(250)
        }
    }

    Box(Modifier.fillMaxSize().background(colors.chatBackground)) {
        // スレッドは画面いっぱいで、上下のバーの下にも潜り込む（だからぼかす意味がある）。
        // 端まで届くように contentPadding で逃がす。
        LazyColumn(
            state = listState,
            reverseLayout = true,
            modifier =
                Modifier.fillMaxSize()
                    // 実際に動いている間だけ高リフレッシュレートを要求する。
                    .preferHighFrameRate(listState.isScrollInProgress)
                    // 選択列は常にすりガラスなので、開いている間は撮り続ける。
                    .backdropSource(backdrop, capture = capturingBackdrop || picking.state != null),
            contentPadding =
                PaddingValues(
                    start = RinowaDimens.screenPadding,
                    end = RinowaDimens.screenPadding,
                    top = topBarHeight + 8.dp,
                    bottom = bottomBarHeight + 8.dp,
                ),
        ) {
            items(chatItems.asReversed(), key = { it.message.id.value }) { item ->
                val message = item.message

                Column {
                    item.dayHeader?.let { DaySeparator(it) }
                    if (message.id == firstUnread) {
                        Text(
                            stringResource(R.string.chat_unread_divider),
                            style = RinowaTheme.type.messageMeta,
                            color = colors.textPrimary,
                            textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                            modifier =
                                Modifier.fillMaxWidth()
                                    .padding(vertical = 10.dp)
                                    .background(colors.bubbleIncoming, RoundedCornerShape(8.dp))
                                    .padding(8.dp),
                        )
                    }

                    MessageRow(
                        modifier =
                            if (entryTiming == null) Modifier
                            else
                                Modifier.drawWithContent {
                                    drawContent()
                                    if (message.content !is MessageContent.Locked)
                                        entryTiming?.mark(EntryTiming.Stage.BODY_DRAW)
                                },
                        message = message,
                        animateArrival =
                            remember(message.id) {
                                message.timestampMs >= animationStart &&
                                    animatedMessages.add(message.id)
                            },
                        isFirstOfGroup = item.isFirstOfGroup || message.id == firstUnread,
                        isLastOfGroup = item.showMeta || message.id == beforeUnread,
                        dimmed = picking.state != null && picking.state?.messageId != message.id,
                        raised = picking.state?.messageId == message.id,
                        thresholdPx = thresholdPx,
                        maxPx = maxSwipePx,
                        // ここで mediaRevision を読むから、あとから届いた写真が出る。
                        // 取得は非同期で、コンポーズ内で state を読まないと再描画されない。
                        mediaProvider = { id, key ->
                            @Suppress("UNUSED_EXPRESSION") viewModel.mediaRevision
                            viewModel.cachedMedia(id)
                                ?: null.also { viewModel.requestMedia(id, key) }
                        },
                        // 通話の記録はタップしてもかけ直さない。
                        //
                        // 以前はかけ直していたが、行はスクロールの途中にあって
                        // 押し間違いの代償が「相手の電話が鳴る」。会話の中で1タップ
                        // でそこまで外に出る操作は他に無い。発信はヘッダーに置く。
                        callbacks =
                            MessageRowCallbacks(
                                onReply = { replyingTo = message },
                                onProfileClick = {
                                    viewingProfile = message.senderId
                                    viewModel.refreshProfiles()
                                },
                                onRetryOpen = viewModel::retryOpening,
                                onHideUnreadable =
                                    if (message.id in hideAnchors) {
                                        { askingToHide = true }
                                    } else null,
                                onSwipeStarted = {
                                    analytics.log(AnalyticsEvent.ReplySwipeStarted)
                                },
                                onThresholdReached = { ms ->
                                    analytics.log(AnalyticsEvent.ReplySwipeThresholdReached(ms))
                                },
                                onSwipeCancelled = { percent, everPast ->
                                    analytics.log(
                                        AnalyticsEvent.ReplySwipeCancelled(percent, everPast)
                                    )
                                },
                                onSwipeCompleted = { ms ->
                                    analytics.log(AnalyticsEvent.ReplySwipeCompleted(ms))
                                },
                                onLongPressStart = { local, holdMs ->
                                    picking.show(message, local, holdMs, geometry)
                                },
                                onLongPressMove = { local -> picking.track(message, local, geometry) },
                                onLongPressFinish = { picking.release() },
                                onBoundsChanged = { bounds -> bubbleBounds[message.id] = bounds },
                                onPhotoClick = { viewingPhoto = message },
                                onVideoClick = { viewingPhoto = message },
                                onReactionChipClick = { picking.show(message, null, null, geometry) },
                            ),
                        senderPhoto =
                            viewModel.senderProfiles[message.senderId]?.let {
                                // revision を読むことで、描いたあとに届いた画像も出る。
                                // ProfilePhotos.revision を参照。
                                photos?.revision
                                photos?.photo(it.id, it.photoHash)
                            },
                        senderName =
                            viewModel.senderProfiles[message.senderId]?.displayName.orEmpty(),
                    )
                    if (message.isOutgoing && message.status == MessageStatus.Failed) {
                        Text(
                            stringResource(R.string.chat_unsent_retry),
                            modifier =
                                Modifier.clickable { viewModel.retry(message) }.padding(12.dp),
                        )
                    }
                }
            }
            if (
                (initialPositioned || messages.isEmpty()) &&
                    (messages.any { it.content !is MessageContent.Locked } ||
                        messages.size != allMessages.size) &&
                    (hasOlder || olderError || seekingFrom != null)
            )
                item(key = "load-older") {
                    androidx.compose.material3.TextButton(
                        onClick = {
                            if (hiddenBefore > 0) seekingFrom = messages.size
                            viewModel.pagination.loadMore()
                        },
                        enabled = !loadingOlder && seekingFrom == null,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(
                            if (loadingOlder || seekingFrom != null) "読み込み中…"
                            else if (olderError) "再読み込み" else "以前のメッセージを表示"
                        )
                    }
                }
        }

        AnimatedVisibility(
            visible = showLatest,
            enter = fadeIn(),
            exit = fadeOut(),
            modifier =
                Modifier.align(Alignment.BottomEnd)
                    .padding(end = 16.dp, bottom = bottomBarHeight + 14.dp),
        ) {
            androidx.compose.material3.Surface(
                onClick = {
                    scrollPolicy.follow()
                    followLatest = true
                    scope.launch { listState.animateScrollToItem(0) }
                },
                shape = RoundedCornerShape(10.dp),
                color = colors.bubbleIncoming,
                shadowElevation = 2.dp,
                modifier = Modifier.size(48.dp).semantics { contentDescription = "最新のメッセージへ" },
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Text(
                        stringResource(R.string.chat_jump_to_latest),
                        style = RinowaTheme.type.screenTitle,
                        color = colors.textPrimary,
                    )
                }
            }
        }

        FrostedBar(
            state = backdrop,
            tint = colors.barGlassTint,
            frostAmount = frostAmount,
            invalidateOn = backdropInvalidation,
            modifier =
                Modifier.align(Alignment.BottomCenter).fillMaxWidth().onGloballyPositioned {
                    bottomBarHeight = with(density) { it.size.height.toDp() }
                },
        ) {
            Column(Modifier.navigationBarsPadding().imePadding()) {
                if (!viewModel.accepted) {
                    // 上のスレッドは読める。何に招かれたのか見えない招待は意味が無い。
                    // 制限しているのは、承諾するまで返信できないことだけ。
                    AcceptInvitation(
                        name = conversation.title,
                        isGroup = conversation.isGroup,
                        onAccept = {
                            haptics.perform(HapticToken.Success)
                            viewModel.accept()
                        },
                    )
                    return@Column
                }

                // 準備中も失敗も画面に出す。大きな写真のデコードには間があり、押しても
                // 何も起きないと壊れたボタンに見える。失敗して何も出ないのはもっと悪い。
                //
                // 文言はプラットフォームの言葉のまま出す。プロフィール写真のときに、
                // 握り潰した例外を「画像を読めません」に置き換えたせいで3件誤診した。
                if (
                    viewModel.preparingPhoto ||
                        viewModel.uploadingPhoto ||
                        viewModel.videoProgress != null ||
                        viewModel.photoError != null
                ) {
                    val failed = viewModel.photoError
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier =
                            Modifier.fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 6.dp)
                                .clip(RoundedCornerShape(10.dp))
                                .background(
                                    if (failed != null) colors.danger.copy(alpha = 0.14f)
                                    else colors.surfaceSunken
                                )
                                .clickable(enabled = failed != null) {
                                    viewModel.dismissPhotoError()
                                }
                                .padding(horizontal = 12.dp, vertical = 9.dp),
                    ) {
                        // ぐるぐるではなく％。動画は数十秒かかり、止まって見える円は
                        // ハングと区別が付かず、ハングだと思った人はもう一度送信を押す。
                        val video = viewModel.videoProgress
                        Text(
                            text =
                                failed
                                    ?: when {
                                        video != null && video < 50 ->
                                            "動画を変換しています… " + (video * 2) + "%"
                                        video != null -> "動画を送っています… " + ((video - 50) * 2) + "%"
                                        viewModel.uploadingPhoto -> "写真を送っています…"
                                        else -> "写真を準備しています…"
                                    },
                            style = RinowaTheme.type.labelSmall,
                            color = if (failed != null) colors.danger else colors.textSecondary,
                            modifier = Modifier.weight(1f),
                        )
                        if (failed != null) {
                            Text(
                                text = stringResource(R.string.action_close),
                                style = RinowaTheme.type.labelSmall,
                                color = colors.textSecondary,
                            )
                        }
                    }
                }

                Composer(
                    text = viewModel.draft,
                    // Web と同じ 4000 字まで。これより長い暗号文は、サーバーの規則が受け取らない。
                    onTextChange = { viewModel.draft = it.take(MAX_DRAFT) },
                    replyingTo = replyingTo,
                    onCancelReply = {
                        haptics.perform(HapticToken.SoftConfirm)
                        replyingTo = null
                    },
                    onSend = { sendMessage() },
                    onAttachmentClick = {
                        haptics.perform(HapticToken.SoftConfirm)
                        analytics.log(AnalyticsEvent.AttachmentPickerOpened)
                        photoPicker.launch(
                            PickVisualMediaRequest(
                                ActivityResultContracts.PickVisualMedia.ImageAndVideo
                            )
                        )
                    },
                    stickerPickerOpen = stickerPanel.open,
                    onToggleStickerPicker = { stickerPanel.toggle() },
                )

                AnimatedVisibility(
                    visible = stickerPanel.open,
                    enter = expandVertically(animationSpec = RinowaMotion.settleSpring()),
                    exit = shrinkVertically(animationSpec = RinowaMotion.settleSpring()),
                ) {
                    StickerPanel(
                        store = stickerStore,
                        onSelect = { id -> sendSticker(id) },
                        onBrowsed = stickerPanel::browsed,
                    )
                }
            }
        }

        FrostedBar(
            state = backdrop,
            tint = colors.barGlassTint,
            frostAmount = frostAmount,
            invalidateOn = backdropInvalidation,
            modifier =
                Modifier.align(Alignment.TopCenter).fillMaxWidth().onGloballyPositioned {
                    topBarHeight = with(density) { it.size.height.toDp() }
                },
        ) {
            ChatTopBar(
                conversation = conversation,
                onBack = {
                    haptics.perform(HapticToken.Navigation)
                    if (stickerPanel.open) stickerPanel.close() else onBack()
                },
                onOpenProfile =
                    callPeer?.let { peer ->
                        {
                            viewingProfile = peer
                            viewModel.refreshProfiles()
                        }
                    },
                photo =
                    callPeer
                        ?.let { viewModel.senderProfiles[it] }
                        ?.let { profile ->
                            photos?.revision
                            photos?.photo(profile.id, profile.photoHash)
                        },
                displayName =
                    callPeer?.let { viewModel.senderProfiles[it]?.displayName }
                        ?: conversation.title,
                // いまは1対1だけ。グループ通話は接続の形が別で、たまに何もしない
                // ボタンを置くより出さないほうがよい。
                //
                // 押しても発信しない。相手の端末を鳴らすのは取り消せないので、一度
                // 訊く。入力中に押されることもあるので、キーボードもここで閉じる
                // （残っていると、確認の文面が半分隠れる）。
                onCall =
                    if (callPeer != null && calls != null) {
                        {
                            haptics.perform(HapticToken.SoftConfirm)
                            keyboard?.hide()
                            focus.clearFocus()
                            askCall = CallKind.Audio
                        }
                    } else {
                        null
                    },
                onVideoCall =
                    if (callPeer != null && calls != null) {
                        {
                            haptics.perform(HapticToken.SoftConfirm)
                            keyboard?.hide()
                            focus.clearFocus()
                            askCall = CallKind.Video
                        }
                    } else {
                        null
                    },
            )
        }

        viewingProfile?.let { id ->
            val profile = viewModel.senderProfiles[id]
            photos?.revision
            net.rinowa.app.ui.profile.PeerProfile(
                profile = profile,
                fallbackName =
                    when {
                        id == callPeer -> conversation.title
                        // 退会した人は会話から外れていて、プロフィールは届かない。待たせ続けない。
                        id !in conversation.memberIds -> net.rinowa.app.data.WITHDRAWN_USER_NAME
                        else -> "読み込み中…"
                    },
                photo = profile?.let { photos?.photo(it.id, it.photoHash) },
                onBack = { viewingProfile = null },
                onSafety =
                    if (id == callPeer)
                        ({
                            viewingProfile = null
                            onOpenSafety()
                        })
                    else null,
            )
        }
        viewingPhoto?.let { message ->
            ChatPhotoViewer(
                opened = message,
                messages = messages,
                viewModel = viewModel,
                context = pickerContext,
                onClose = { viewingPhoto = null },
            )
        }

        AnimatedVisibility(
            visible = picking.state != null,
            enter = fadeIn(),
            exit = fadeOut(),
            modifier = Modifier.fillMaxSize(),
        ) {
            val latched = picking.state?.latched == true
            Box(
                Modifier.fillMaxSize()
                    .background(colors.scrim)
                    .then(
                        // 選べる状態になってからだけ押せる。指が下りている間は
                        // ジェスチャー側のもの。
                        if (latched) {
                            Modifier.clickable(
                                interactionSource = remember { MutableInteractionSource() },
                                indication = null,
                            ) {
                                picking.close(-1)
                            }
                        } else {
                            Modifier
                        }
                    )
            )
        }

        askCall?.let { kind ->
            val controller = calls
            val target = callPeer
            RinowaConfirmDialog(
                title = if (kind == CallKind.Video) "ビデオ通話を発信しますか" else "音声通話を発信しますか",
                message = conversation.title + " の端末が鳴ります。",
                confirmLabel = stringResource(R.string.chat_start_call),
                onConfirm = {
                    askCall = null
                    haptics.perform(HapticToken.SoftConfirm)
                    if (controller != null && target != null) {
                        controller.peerLabel = conversation.title
                        callPermissions.then(
                            kind,
                            onDenied = { controller.reportFailure("通話にはマイクの許可が必要です") },
                        ) {
                            controller.place(conversation.id, target, kind)
                        }
                    }
                },
                onDismiss = { askCall = null },
            )
        }

        picking.state?.let { state ->
            val target = messages.firstOrNull { it.id == state.messageId }
            ReactionPickerOverlay(
                state = state,
                backdrop = backdrop,
                onSelect = { index -> picking.close(index) },
                // 自分のもので、まだ残っているものだけ。他人のメッセージにはリアクションだけ。
                onRetract =
                    if (
                        target != null &&
                            target.isOutgoing &&
                            target.content !is MessageContent.Retracted
                    ) {
                        {
                            picking.close(-1)
                            retracting = target
                        }
                    } else {
                        null
                    },
            )
        }
    }
}
