package net.rinowa.app.ui

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import net.rinowa.app.R
import net.rinowa.app.auth.AuthState
import net.rinowa.app.auth.AuthViewModel
import net.rinowa.app.auth.RinowaUser
import net.rinowa.app.calls.CallController
import net.rinowa.app.calls.CallKind
import net.rinowa.app.core.analytics.Analytics
import net.rinowa.app.core.designsystem.RinowaMotion
import net.rinowa.app.core.designsystem.RinowaTheme
import net.rinowa.app.core.haptics.HapticIntensity
import net.rinowa.app.core.haptics.LocalRinowaHaptics
import net.rinowa.app.core.haptics.RinowaHaptics
import net.rinowa.app.core.model.Conversation
import net.rinowa.app.core.model.ConversationId
import net.rinowa.app.core.model.MessageText
import net.rinowa.app.core.model.UserId
import net.rinowa.app.data.LocalStickerStore
import net.rinowa.app.data.RinowaServices
import net.rinowa.app.ui.auth.AccountScreen
import net.rinowa.app.ui.auth.DeleteAccountScreen
import net.rinowa.app.ui.auth.SignInScreen
import net.rinowa.app.ui.auth.VerifyEmailScreen
import net.rinowa.app.ui.backup.BackupRoute
import net.rinowa.app.ui.chat.ChatScreen
import net.rinowa.app.ui.chat.ChatViewModel
import net.rinowa.app.ui.chatlist.ChatListScreen
import net.rinowa.app.ui.chatlist.ChatListViewModel
import net.rinowa.app.ui.chatlist.NewConversationScreen
import net.rinowa.app.ui.chatlist.NewGroupScreen
import net.rinowa.app.ui.common.backPull
import net.rinowa.app.ui.direct.DirectLabScreen
import net.rinowa.app.ui.feedback.FeedbackScreen
import net.rinowa.app.ui.feedback.FeedbackViewModel
import net.rinowa.app.ui.lab.HapticLabScreen
import net.rinowa.app.ui.privacy.PrivacyScreen
import net.rinowa.app.ui.profile.ProfileScreen
import net.rinowa.app.ui.profile.ProfileViewModel
import net.rinowa.app.ui.security.SafetyScreen
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch

@Composable
fun RinowaApp(
    haptics: RinowaHaptics,
    analytics: Analytics,
    stickers: LocalStickerStore,
    services: RinowaServices?,
    /**
     * このコンポジションより長く生きるスコープ。通話はこの中で動く。
     *
     * 通話がコンポジションのスコープを使ってはいけない理由は RinowaApplication.appScope。 Activity
     * が作り直されると、相手に終了を伝えるコルーチンごと消える。
     */
    appScope: kotlinx.coroutines.CoroutineScope,
    /** 通知がタップされたときに入る。[onConversationOpened] で消す。 */
    openConversationId: String? = null,
    onConversationOpened: () -> Unit = {},
    /** 更新のお知らせがタップされたとき。[onUpdateOpened] で消す。 */
    openUpdate: Boolean = false,
    onUpdateOpened: () -> Unit = {},
) {
    val (appearance, _) = net.rinowa.app.ui.auth.rememberAppearance()
    val systemDark = androidx.compose.foundation.isSystemInDarkTheme()
    RinowaTheme(
        darkTheme =
            appearance == net.rinowa.app.ui.auth.Appearance.Dark ||
                appearance == net.rinowa.app.ui.auth.Appearance.System && systemDark
    ) {
        // コントローラは全画面より上でここに持つ。会話を離れても通話が続く必要があるため。
        // スコープを Application から取るのも同じ理由の一段強い版で、コンポジションの
        // スコープは Activity の作り直しで死ぬ。
        val callContext = LocalContext.current
        val callScope = appScope
        val authState = services?.auth?.state?.collectAsStateWithLifecycle()?.value
        val signedIn = authState as? AuthState.SignedIn
        val callerId = signedIn?.user?.uid

        // サインインした瞬間に、この端末の識別鍵とワンタイム鍵を publish する。
        //
        // 最初のメッセージを暗号化するときまで遅らせていたら、端末は**自分から
        // 話しかけるまで届かない**状態になっていた。相手は端末を問い合わせて0件を見て、
        // 誰にも部屋の鍵を配らない。エラーはどこにも出ず、メッセージだけが開かない。
        val application = LocalContext.current.applicationContext
        LaunchedEffect(callerId) {
            val app = application as? net.rinowa.app.RinowaApplication
            val uid = callerId
            if (uid == null) {
                app?.releaseDeviceGate()
                return@LaunchedEffect
            }
            // 同期と鍵変更の購読はApplicationが所有し、Activity再作成で切断しない。
            // 新しい端末は、ここで確認待ちになる（deviceGate）。
            app?.cryptoEngine(UserId(uid))
        }
        val callController =
            remember(services?.calls, callerId) {
                val signaling = services?.calls
                if (signaling != null && callerId != null) {
                    CallController(
                        context = callContext,
                        signaling = signaling,
                        scope = callScope,
                        me = UserId(callerId),
                        push =
                            services.push?.let { sender ->
                                { conversationId, callId, kind ->
                                    sender.notify(
                                        conversationId = conversationId,
                                        senderName = signedIn.user.displayName.orEmpty(),
                                        body =
                                            MessageText(
                                                if (kind == CallKind.Video) {
                                                    "ビデオ通話"
                                                } else {
                                                    "音声通話"
                                                }
                                            ),
                                        type = "call",
                                        callId = callId.value,
                                    )
                                }
                            },
                        // SDP と ICE 候補を、会話の鍵（メッセージ用に両端がすでに持っている
                        // もの）で封をする。これより前は何が読めたかは CallController.seal。
                        seal = { conversationId, members, value ->
                            (application as? net.rinowa.app.RinowaApplication)
                                ?.cryptoEngine(UserId(callerId))
                                ?.encrypt(conversationId, members, value)
                        },
                        open = { conversationId, sender, ciphertext ->
                            val engine =
                                (application as? net.rinowa.app.RinowaApplication)?.cryptoEngine(
                                    UserId(callerId)
                                )
                            // メッセージと同じく、開く鍵より先に信号が着くことがある。
                            // 外れたら受信箱を空にしてもう一度だけ試す。
                            engine?.decrypt(conversationId, sender, ciphertext)
                                ?: engine?.let {
                                    it.receive()
                                    it.decrypt(conversationId, sender, ciphertext)
                                }
                        },
                        // スレッドに残す1行。送信の列に預けるだけで、待たない。終わった通話が
                        // 書き込みの完了を待ってマイクを握り続けてはいけない。
                        recordCall = { conversationId, members, call ->
                            services.messages.send(
                                conversationId = conversationId,
                                sender = UserId(callerId),
                                content = call,
                                replyTo = null,
                                members = members,
                                silent = true,
                            )
                        },
                    )
                } else {
                    null
                }
            }

        CompositionLocalProvider(
            LocalRinowaHaptics provides haptics,
            LocalAnalytics provides analytics,
            LocalStickers provides stickers,
            LocalCalls provides callController,
        ) {
            val colors = RinowaTheme.colors

            Box(Modifier.fillMaxSize().background(colors.background)) {
                if (services == null) {
                    // このビルドには Firebase が無い。RinowaApplication.services を参照。
                    MainNavigation(
                        services = null,
                        stickers = stickers,
                        analytics = analytics,
                        authViewModel = null,
                        user = null,
                        openConversationId = null,
                        onConversationOpened = {},
                        openUpdate = false,
                        onUpdateOpened = {},
                    )
                } else {
                    AuthGate(
                        services = services,
                        stickers = stickers,
                        analytics = analytics,
                        openConversationId = openConversationId,
                        onConversationOpened = onConversationOpened,
                        openUpdate = openUpdate,
                        onUpdateOpened = onUpdateOpened,
                    )
                }
            }
        }
    }
}

/**
 * 通知の許可を求める。初回の案内を終えた端末で、許可が無いまま起動したときに出す。
 *
 * 初めての利用者には案内の1ページ（[net.rinowa.app.ui.setup.SetupFlow]）が理由を添えて尋ねるので、ここは出さない。
 * Rinowa Direct に要るものは、理由を説明できる画面で求める。docs/DIRECT_ARCHITECTURE.md §16。
 *
 * 断っても他に影響は無い。メッセージは届き、開けば見える。
 */
@Composable
private fun RequestNotificationPermission() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return

    val context = LocalContext.current
    val launcher =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
            /* どちらの答えでもよい。 */
        }

    LaunchedEffect(Unit) {
        val granted =
            ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS,
            ) == PackageManager.PERMISSION_GRANTED
        if (!granted) launcher.launch(Manifest.permission.POST_NOTIFICATIONS)
    }
}

/**
 * アプリに入れる状態かどうかを決める。
 *
 * 真偽値にまとめず3状態のままにする。[AuthState.NeedsVerification] は実際に 留まる場所だから（Firebase から見ればサインイン済みで、まだ通していない）。
 */
@Composable
private fun AuthGate(
    services: RinowaServices,
    stickers: LocalStickerStore,
    analytics: Analytics,
    openConversationId: String?,
    onConversationOpened: () -> Unit,
    openUpdate: Boolean,
    onUpdateOpened: () -> Unit,
) {
    val viewModel: AuthViewModel =
        viewModel(
            factory =
                viewModelFactory {
                    initializer {
                        AuthViewModel(
                            services.auth,
                            services.googleCredentials,
                            // 出ていく前に、この端末を相手の端末一覧から外す。ここで渡さないと
                            // 登録が残り、サインアウト済みの端末に前のアカウント宛の通知が届く。
                            { services.unregisterPushToken(it) },
                            // 一覧に出していた1行の写しも捨てる。あれは開いた本文なので、
                            // 残すと次にこの端末へ入った人に前の人の会話が見える。
                            { services.messageCache?.clear() },
                            // 削除画面でドライブのバックアップを消すか選べるようにする。
                            { services.driveBackups?.connectedEmail() },
                            { services.driveBackups?.eraseAll() ?: Result.success(0) },
                            services::prepareDeletion,
                            services::eraseAccountData,
                            services::deleteIdentity,
                            services::restoreAccess,
                            services::renewSession,
                        )
                    }
                }
        )
    val state by viewModel.state.collectAsStateWithLifecycle()

    Crossfade(
        targetState = state,
        animationSpec = tween(RinowaMotion.DURATION_STANDARD, easing = RinowaMotion.standardEasing),
        label = "authGate",
    ) { current ->
        when (current) {
            // Firebase はディスクからセッションを戻すので、長くても数フレーム。
            // 空のページ以上のものを出すと一瞬だけ光る。
            AuthState.Loading -> Box(Modifier.fillMaxSize())

            AuthState.SignedOut -> SignInScreen(viewModel)

            is AuthState.NeedsVerification -> VerifyEmailScreen(viewModel, current)

            is AuthState.SignedIn -> {
                // 新しい端末は、メールの認証コードを確認するまでアプリに入れない。
                val application =
                    LocalContext.current.applicationContext as? net.rinowa.app.RinowaApplication
                val gate = application?.deviceGate?.collectAsStateWithLifecycle()?.value
                val gateScope = rememberCoroutineScope()
                val owner = UserId(current.user.uid)
                val admitted =
                    application?.admittedDevice?.collectAsStateWithLifecycle()?.value
                val remembered =
                    remember(owner, gate, admitted) {
                        application == null ||
                            net.rinowa.app.crypto.DeviceTrustStore.hasTrustRecord(
                                application,
                                owner,
                            )
                    }
                if (net.rinowa.app.ui.security.rememberSuspended(owner)) {
                    net.rinowa.app.ui.security.SuspendedScreen(onSignOut = viewModel::signOut)
                } else when (
                    net.rinowa.app.ui.security.deviceEntry(owner, gate?.ownerId, admitted, remembered)
                ) {
                    net.rinowa.app.ui.security.DeviceEntry.Verify ->
                        net.rinowa.app.ui.security.DeviceVerificationScreen(
                            engine = checkNotNull(gate),
                            onTrusted = { gateScope.launch { application?.cryptoEngine(owner) } },
                            onSignOut = viewModel::signOut,
                        )

                    net.rinowa.app.ui.security.DeviceEntry.Checking ->
                        net.rinowa.app.ui.security.DeviceCheckingScreen(
                            onRetry = { gateScope.launch { application?.cryptoEngine(owner) } },
                            onSignOut = viewModel::signOut,
                        )

                    net.rinowa.app.ui.security.DeviceEntry.Enter ->
                        MainNavigation(
                            services = services,
                            stickers = stickers,
                            analytics = analytics,
                            authViewModel = viewModel,
                            user = current.user,
                            openConversationId = openConversationId,
                            onConversationOpened = onConversationOpened,
                            openUpdate = openUpdate,
                            onUpdateOpened = onUpdateOpened,
                        )
                }
            }
        }
    }
}

@Composable
private fun MainNavigation(
    services: RinowaServices?,
    stickers: LocalStickerStore,
    analytics: Analytics,
    authViewModel: AuthViewModel?,
    user: RinowaUser?,
    openConversationId: String?,
    onConversationOpened: () -> Unit,
    openUpdate: Boolean,
    onUpdateOpened: () -> Unit,
) {
    var screen by remember { mutableStateOf<Screen>(Screen.ChatList) }
    val notificationOwner = remember { Any() }
    val notificationContext = LocalContext.current
    androidx.compose.runtime.SideEffect {
        val id = (screen as? Screen.Chat)?.conversation?.id?.value
        val changed =
            net.rinowa.app.notifications.ActiveConversation.select(notificationOwner, id)
        if (
            changed &&
                services != null &&
                id != null &&
                net.rinowa.app.notifications.ActiveConversation.isOpen(id)
        ) {
            net.rinowa.app.notifications.RinowaMessagingService.dismiss(notificationContext, id)
        }
    }
    androidx.compose.runtime.DisposableEffect(notificationOwner) {
        onDispose { net.rinowa.app.notifications.ActiveConversation.release(notificationOwner) }
    }

    val setupContext = LocalContext.current
    // rename-ok: Introduced after the product rename; no former preference file exists.
    val setupPrefs =
        remember(setupContext) {
            setupContext.getSharedPreferences(
                "rinowa_onboarding",
                android.content.Context.MODE_PRIVATE,
            )
        }
    var showSetup by
        remember(user?.uid) {
            mutableStateOf(user != null && !setupPrefs.getBoolean(user.uid, false))
        }
    // 案内の何ページ目か。バックアップの設定で別の画面へ出て戻ってきても、続きから出す。
    var setupIndex by
        androidx.compose.runtime.saveable.rememberSaveable(user?.uid) { mutableStateOf(0) }
    var setupAtBackup by remember { mutableStateOf(false) }
    val setupSteps =
        remember {
            net.rinowa.app.ui.setup.setupSteps(
                inAppUpdate = net.rinowa.app.BuildConfig.IN_APP_UPDATE,
                asksNotification = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU,
            )
        }
    // 初回の案内が通知の許可を尋ねるので、案内を出す回はここでは尋ねない。
    // 案内を終えた端末だけ、起動のたびに（許可が無ければ）尋ねる。ログイン画面では尋ねない。
    if (!remember(user?.uid) { showSetup }) RequestNotificationPermission()
    LaunchedEffect(screen) {
        if (setupAtBackup && screen !is Screen.Backup) {
            // 設定しても、戻って来ただけでも、次のページへ進む。
            setupAtBackup = false
            setupIndex += 1
            screen = Screen.ChatList
        }
    }
    if (showSetup && user != null && !setupAtBackup) {
        net.rinowa.app.ui.setup.SetupFlow(
            steps = setupSteps,
            index = setupIndex,
            onIndex = { setupIndex = it },
            onOpenBackup = {
                setupAtBackup = true
                screen = Screen.Backup
            },
            onFinish = {
                net.rinowa.app.data.AccountRetirement(setupContext).writeIfActive(UserId(user.uid)) {
                    setupPrefs.edit().putBoolean(user.uid, true).apply()
                }
                showSetup = false
            },
        )
    }

    val scope = rememberCoroutineScope()
    val searchSession = remember(user?.uid) { net.rinowa.app.ui.search.SearchSession() }

    // 誰かが忘れずに書いた画面だけでなく、全部の画面がジェスチャーに応える。
    val backPull =
        net.rinowa.app.ui.common.rememberBackPull(enabled = screen !is Screen.ChatList) {
            screen = screen.parent()
        }

    val me = user?.let { UserId(it.uid) }

    // サインイン中のアカウントに紐付ける。別のアカウントで入り直したとき、前の
    // アカウントの会話を渡さないため。
    val chatList: ChatListViewModel? =
        if (services != null && me != null) {
            viewModel(
                key = "chatList:${me.value}",
                factory = viewModelFactory { initializer { ChatListViewModel(services, me) } },
            )
        } else {
            null
        }

    LaunchedEffect(user) { if (user != null) chatList?.bind(user) }
    // その画面になるたびに一覧を作り直す。
    //
    // スレッドを読むと conversations/{id}/reads/{me} に書くが、これは**サブ
    // コレクション**で、一覧の元になる会話ドキュメントは変わらない。何も再送されず、
    // 読んだばかりのメッセージにバッジが残る。
    //
    // 最初は ChatListScreen の中に Unit を鍵にして置き、スレッドを開いている間は
    // 一覧がコンポジションから外れると思っていた。**外れない**。AnimatedContent が
    // 保持するので2度目が走らず、バッジは消えないままだった。実際に変わるのは
    // 画面の状態なので、そちらを見る。
    LaunchedEffect(screen) {
        if (screen is Screen.ChatList) chatList?.refreshVisibleState()
    }

    /**
     * 通知が指していた会話を開く。
     *
     * id だけでなく一覧も鍵にする。会話が読み込まれる前に通知が来ることがあり （多いのは冷えた起動＝まさに通知で開いたとき）、行が現れるのを待つ必要がある。 タップの瞬間に飛ぶのではなく
     * effect にしているのはそのため。
     */
    val conversations by
        (chatList?.conversations ?: remember { MutableStateFlow(emptyList()) })
            .collectAsStateWithLifecycle()

    // 触覚の強さ。起動時に読むところ（RinowaApplication）は前からあったが、
    // **書き戻す経路がどこにも無く、変えても再起動で戻っていた。**
    // 覚えるのと、いま効かせるのは別なので、両方やる。
    val hapticsController = LocalRinowaHaptics.current
    val hapticPrefs by hapticsController.preferences.collectAsStateWithLifecycle()
    val applyHaptics: (HapticIntensity) -> Unit = { intensity ->
        val next =
            hapticPrefs.copy(
                intensity = intensity,
                enabled = intensity != HapticIntensity.Off,
            )
        hapticsController.setPreferences(next)
        services?.settings?.putLocal(haptics = next)
    }
    LaunchedEffect(openUpdate) {
        if (!openUpdate) return@LaunchedEffect
        screen = Screen.Update
        onUpdateOpened()
    }
    LaunchedEffect(openConversationId, conversations) {
        val target = openConversationId ?: return@LaunchedEffect
        // 一覧にまだ無い会話（読み足していない古い会話など）は、直接読んで開く。
        val conversation =
            conversations.firstOrNull { it.id.value == target }
                ?: run {
                    kotlinx.coroutines.delay(3_000)
                    if (services == null || me == null) return@LaunchedEffect
                    services.conversations
                        .conversation(me, ConversationId(target))
                        .getOrNull()
                        ?.takeIf { me in it.memberIds }
                }
                ?: return@LaunchedEffect
        net.rinowa.app.data.EntryTiming.begin()
        screen = Screen.Chat(conversation)
        onConversationOpened()
    }

    AnimatedContent(
        targetState = screen,
        transitionSpec = {
            // 深いほうへ動くなら進む、浅いほうへ動くなら戻る。同じ深さの入れ替えは
            // 進む扱い（いまその経路は無い）。
            val forward = targetState.depth() >= initialState.depth()
            val duration = RinowaMotion.DURATION_STANDARD
            if (forward) {
                slideInHorizontally(
                    animationSpec = tween(duration, easing = RinowaMotion.standardEasing)
                ) {
                    it / 3
                } + fadeIn(tween(duration)) togetherWith
                    slideOutHorizontally(
                        animationSpec = tween(duration, easing = RinowaMotion.standardEasing)
                    ) {
                        -it / 6
                    } + fadeOut(tween(RinowaMotion.DURATION_QUICK))
            } else {
                slideInHorizontally(
                    animationSpec = tween(duration, easing = RinowaMotion.standardEasing)
                ) {
                    -it / 6
                } + fadeIn(tween(duration)) togetherWith
                    slideOutHorizontally(
                        animationSpec = tween(duration, easing = RinowaMotion.exitEasing)
                    ) {
                        it / 3
                    } + fadeOut(tween(RinowaMotion.DURATION_QUICK))
            }
        },
        label = "screen",
        // 指が下りている間に画面が応える。ここ（入れ物）に付けるので、誰かが
        // 配線を書いた画面だけでなく全部で効く。最初の版は写真ビューアだけが
        // 動いていた。
        modifier = Modifier.backPull(backPull),
    ) { current ->
        when (current) {
            Screen.ChatList ->
                ChatListScreen(
                    viewModel = chatList,
                    onOpenConversation = { screen = Screen.Chat(it) },
                    onOpenHapticLab = { screen = Screen.HapticLab },
                    onNewConversation = { screen = Screen.NewConversation },
                    onNewGroup = { screen = Screen.NewGroup },
                    photos = services?.photos,
                    hasAccount = user != null,
                    onOpenAccount = { screen = Screen.Account },
                    onOpenUpdate = { screen = Screen.Update },
                    onOpenSearch = {
                        searchSession.reset()
                        screen = Screen.Search
                    },
                )

            Screen.Search ->
                if (services != null && me != null) {
                    net.rinowa.app.ui.search.SearchScreen(
                        session = searchSession,
                        services = services,
                        me = me,
                        conversations = conversations,
                        onBack = { screen = Screen.ChatList },
                        onOpenConversation = { screen = Screen.Chat(it) },
                        onOpenMessage = { conversation, mark ->
                            screen = Screen.Chat(conversation, mark)
                        },
                    )
                }

            is Screen.Chat ->
                if (services != null && me != null) {
                    androidx.compose.runtime.CompositionLocalProvider(
                        net.rinowa.app.ui.search.LocalSearchMark provides current.mark
                    ) {
                        ChatDestination(
                            services = services,
                            stickers = stickers,
                            me = me,
                            conversation = current.conversation,
                            onBack = { screen = current.parent() },
                            onOpenSafety = { screen = Screen.Safety(current.conversation) },
                        )
                    }
                }

            is Screen.Safety -> {
                val context = LocalContext.current
                val conversation = current.conversation
                // 1対1のときだけ相手が決まる。グループは全員ぶんの端末が並ぶので、
                // 読み合わせの画面としては別の作りが要る。いまは出さない。
                val peer =
                    conversation.memberIds.firstOrNull { it != me }.takeIf { !conversation.isGroup }
                SafetyScreen(
                    peerName = conversation.title,
                    peerId = peer,
                    engineOf = {
                        me?.let { user ->
                            (context.applicationContext as? net.rinowa.app.RinowaApplication)
                                ?.cryptoEngine(user)
                        }
                    },
                    known =
                        remember(context, me) {
                            net.rinowa.app.crypto.KnownDevices(context, me)
                        },
                    onBack = { screen = Screen.Chat(conversation) },
                )
            }

            Screen.NewConversation ->
                if (chatList != null) {
                    NewConversationScreen(
                        viewModel = chatList,
                        onOpened = { id -> scope.launch { screen = openConversation(chatList, services, me, id) } },
                        onBack = { screen = Screen.ChatList },
                    )
                }

            Screen.NewGroup ->
                if (chatList != null) {
                    NewGroupScreen(
                        viewModel = chatList,
                        onCreated = { id -> scope.launch { screen = openConversation(chatList, services, me, id) } },
                        onBack = { screen = Screen.ChatList },
                    )
                }

            Screen.HapticLab ->
                HapticLabScreen(
                    onBack = { screen = Screen.ChatList },
                    onPreferencesChanged = { services?.settings?.putLocal(haptics = it) },
                )

            Screen.Account ->
                if (user != null && authViewModel != null) {
                    AccountScreen(
                        authViewModel = authViewModel,
                        user = user,
                        inviteCode = chatList?.inviteCode,
                        onSignOut = authViewModel::signOut,
                        onDeleteAccount = {
                            authViewModel.beginDeleteAccount()
                            screen = Screen.DeleteAccount
                        },
                        onOpenFeedback = { screen = Screen.Feedback },
                        onOpenProfile = { screen = Screen.Profile },
                        onOpenPrivacy = { screen = Screen.Privacy },
                        onOpenBackup = { screen = Screen.Backup },
                        onOpenDevices = { screen = Screen.Devices },
                        onOpenUpdate = { screen = Screen.Update },
                        onOpenSetup = {
                            setupIndex = 0
                            showSetup = true
                        },
                        onOpenDirectLab = { screen = Screen.DirectLab },
                        hapticIntensity = hapticPrefs.intensity,
                        onHapticIntensity = { intensity -> applyHaptics(intensity) },
                        onBack = { screen = Screen.ChatList },
                    )
                }

            Screen.Backup ->
                BackupRoute(
                    backup = services?.backup,
                    me = me,
                    background = services?.background,
                    onBack = { screen = Screen.Account },
                )

            Screen.Devices -> {
                val application = LocalContext.current.applicationContext as? net.rinowa.app.RinowaApplication
                var engine by remember { mutableStateOf<net.rinowa.app.crypto.CryptoEngine?>(null) }
                LaunchedEffect(me) { engine = me?.let { application?.cryptoEngine(it) } }
                net.rinowa.app.ui.security.DevicesScreen(
                    engine = engine,
                    onBack = { screen = Screen.Account },
                )
            }

            Screen.Update ->
                if (net.rinowa.app.BuildConfig.IN_APP_UPDATE) {
                    net.rinowa.app.ui.update.UpdateScreen(onBack = { screen = Screen.Account })
                } else {
                    LaunchedEffect(Unit) { screen = Screen.Account }
                }

            Screen.DirectLab ->
                if (net.rinowa.app.BuildConfig.DEBUG) {
                    DirectLabScreen(onBack = { screen = Screen.Account })
                } else {
                    LaunchedEffect(Unit) { screen = Screen.Account }
                }

            Screen.Profile ->
                if (services != null && me != null) {
                    val profile: ProfileViewModel =
                        viewModel(
                            key = "profile:${me.value}",
                            factory =
                                viewModelFactory { initializer { ProfileViewModel(services, me) } },
                        )
                    ProfileScreen(
                        viewModel = profile,
                        photos = services.photos,
                        me = me,
                        onBack = { screen = Screen.Account },
                    )
                }

            Screen.DeleteAccount ->
                if (user != null && authViewModel != null) {
                    DeleteAccountScreen(
                        viewModel = authViewModel,
                        user = user,
                        onBack = { screen = Screen.Account },
                    )
                }

            Screen.Feedback ->
                if (services != null && me != null) {
                    val feedback: FeedbackViewModel =
                        viewModel(
                            key = "feedback:${me.value}",
                            factory =
                                viewModelFactory {
                                    initializer { FeedbackViewModel(services, analytics, me) }
                                },
                        )
                    FeedbackScreen(feedback, onBack = { screen = Screen.ChatList })
                }

            Screen.Privacy ->
                PrivacyScreen(
                    analytics = analytics,
                    settings = services?.settings,
                    onNotificationBodyChanged = { showsBody ->
                        services?.settings?.putLocal(notificationShowsBody = showsBody)
                        // すぐサーバーへ送る。通知に何を出すかはサーバーがこれを読んで
                        // 決めるので、端末内だけの変更では「効いているように見えて効かない
                        // 設定」になる。
                        me?.let { owner -> scope.launch { services?.settings?.push(owner) } }
                    },
                    onBack = { screen = Screen.Account },
                )
        }
    }
    if (services != null && me != null) {
        net.rinowa.app.ui.calls.AppCallHost(services, me, conversations)
    }
}

/**
 * 作ったばかりの会話へそのまま入る。
 *
 * 一覧がまだ受け取っていないことがあり、行が一瞬無い。そのときは直接読む。それも駄目なら一覧に落とす。
 */
private suspend fun openConversation(
    viewModel: ChatListViewModel,
    services: RinowaServices?,
    me: UserId?,
    id: ConversationId,
): Screen {
    val row =
        viewModel.conversations.value.firstOrNull { it.id == id }
            ?: me?.let { services?.conversations?.conversation(it, id)?.getOrNull() }
    return row?.let { Screen.Chat(it) } ?: Screen.ChatList
}

@Composable
private fun ChatDestination(
    services: RinowaServices,
    stickers: LocalStickerStore,
    me: UserId,
    conversation: Conversation,
    onBack: () -> Unit,
    onOpenSafety: () -> Unit,
) {
    val chat: ChatViewModel =
        viewModel(
            key = "chat:${me.value}:${conversation.id.value}",
            factory =
                viewModelFactory {
                    initializer { ChatViewModel(services, stickers, me, conversation) }
                },
        )
    ChatScreen(
        viewModel = chat,
        conversation = conversation,
        photos = services.photos,
        onBack = onBack,
        onOpenSafety = onOpenSafety,
    )
}
