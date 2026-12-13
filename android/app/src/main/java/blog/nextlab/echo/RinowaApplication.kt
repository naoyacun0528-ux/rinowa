package blog.nextlab.echo

import android.app.Application
import blog.nextlab.echo.analytics.FirebaseAnalyticsSink
import blog.nextlab.echo.auth.AuthRepository
import blog.nextlab.echo.auth.GoogleCredentialClient
import blog.nextlab.echo.backup.BackupRepository
import blog.nextlab.echo.backup.DriveAppData
import blog.nextlab.echo.backup.DriveAuthorization
import blog.nextlab.echo.backup.DriveBackupErasure
import blog.nextlab.echo.backup.RestoredMessages
import blog.nextlab.echo.calls.CallSignaling
import blog.nextlab.echo.core.analytics.Analytics
import blog.nextlab.echo.core.analytics.AnalyticsUserProperty
import blog.nextlab.echo.core.analytics.DebugAnalytics
import blog.nextlab.echo.core.analytics.HapticTierId
import blog.nextlab.echo.core.analytics.NoOpAnalytics
import blog.nextlab.echo.core.haptics.AndroidHaptics
import blog.nextlab.echo.core.haptics.HapticTier
import blog.nextlab.echo.core.haptics.RinowaHaptics
import blog.nextlab.echo.core.model.ReactionPalette
import blog.nextlab.echo.core.model.UserId
import blog.nextlab.echo.crypto.CryptoEngine
import blog.nextlab.echo.crypto.CryptoProblems
import blog.nextlab.echo.crypto.CryptoTransport
import blog.nextlab.echo.crypto.DeviceTrust
import blog.nextlab.echo.crypto.ToDeviceLedger
import blog.nextlab.echo.data.ConversationRepository
import blog.nextlab.echo.data.FeedbackRepository
import blog.nextlab.echo.data.LocalStickerStore
import blog.nextlab.echo.data.MediaRepository
import blog.nextlab.echo.data.MessageCache
import blog.nextlab.echo.data.MessageRepository
import blog.nextlab.echo.data.ProfilePhotos
import blog.nextlab.echo.data.RinowaServices
import blog.nextlab.echo.data.SettingsRepository
import blog.nextlab.echo.data.StickerRepository
import blog.nextlab.echo.data.UserRepository
import blog.nextlab.echo.media.MediaStoreClient
import blog.nextlab.echo.notifications.PushSender
import com.google.firebase.FirebaseApp
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.FirebaseFirestoreSettings
import com.google.firebase.firestore.PersistentCacheSettings
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

class RinowaApplication : Application() {

    /**
     * どの画面より長く生きるスコープ。
     *
     * 通話がコンポジションのスコープを使えない理由。以前は `rememberCoroutineScope()` で、
     * それを作ったコンポジションと一緒に死ぬ。画面には正しく、**通話には間違い**。 通話中の通知で終了を押すと Activity が前に出るが、Android が再利用ではなく
     * 作り直しを選ぶと、切断が走る**前に**コンポジションが破棄される。スコープが 取り消され、Firestore に `Ended` を書くコルーチンは始まらず、相手は誰もいない
     * 通話に取り残される。
     *
     * 報告されたのはまさにこの症状で、こちらでは終了が効いて相手には効かなかった。 通話を終わらせることは画面の仕事ではない。
     */
    val appScope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    /**
     * 暗号エンジンは1つだけ。サインインしたときに開く。
     *
     * リポジトリではなくここに置くのは、エンジンがディスク上の SQLite を持つから。 メッセージごと・画面ごとに開くと、同じラチェット状態に複数のハンドルが付き、
     * 2つが同時に進めるのは扱いきれない。
     *
     * アカウントを鍵にするのは、ストアが利用者ごとだから。別のアカウントで入り直した 人に前の人の鍵を渡さないよう、身元は仮定せず確認する。
     */
    private val cryptoLock = Mutex()
    private var engine: CryptoEngine? = null
    private var engineOwner: UserId? = null
    private var engineWork: kotlinx.coroutines.Job? = null
    private val retirement by lazy { blog.nextlab.echo.data.AccountRetirement(this) }
    private val threadCache by lazy { blog.nextlab.echo.data.ThreadCache(this) }
    private val restoredHistory by lazy { RestoredMessages(this) }

    private val accountEraser by lazy {
        blog.nextlab.echo.data.AccountEraser(
            this,
            retirement,
            threadCache,
            restoredHistory,
            { services },
        ) { owner ->
            cryptoLock.withLock {
                if (engineOwner == owner) {
                    engineWork?.cancel()
                    engineWork = null
                    engine?.close()
                    engine = null
                    engineOwner = null
                }
            }
        }
    }

    private suspend fun eraseDeletedAccount(owner: UserId) = accountEraser.erase(owner)

    /** メールの認証コードの確認を待っている端末。確認が済むまで、鍵は公開せず、アプリにも入れない。 画面はこれを見て確認画面を出す。 */
    val deviceGate = kotlinx.coroutines.flow.MutableStateFlow<CryptoEngine?>(null)
    private var gated: CryptoEngine? = null

    /** サインアウトなどで、確認待ちの端末を片付ける。 */
    suspend fun releaseDeviceGate() = cryptoLock.withLock {
        gated?.close()
        gated = null
        deviceGate.value = null
    }

    suspend fun cryptoEngine(me: UserId): CryptoEngine? {
        retirement.awaitReady()
        return cryptoLock.withLock {
            if (retirement.retired(me)) return@withLock null
            if (FirebaseAuth.getInstance().currentUser?.uid != me.value) return@withLock null
            gated?.let { waiting ->
                if (waiting.ownerId != me) {
                    waiting.close()
                    gated = null
                    deviceGate.value = null
                } else if (waiting.trust.value == DeviceTrust.Trusted) {
                    gated = null
                    deviceGate.value = null
                    return@withLock start(waiting, me)
                } else {
                    return@withLock null
                }
            }
            if (engineOwner != null && engineOwner != me) {
                engineWork?.cancel()
                engineWork = null
                engine?.close()
                engine = null
                engineOwner = null
            }
            if (engine != null && engineWork?.isActive != true) {
                engine?.close()
                engine = null
                engineOwner = null
            }
            engine
                ?.takeIf { engineOwner == me }
                ?.let {
                    return@withLock it
                }

            val transport = services?.crypto ?: return@withLock null
            val opened =
                CryptoEngine.open(
                    context = this,
                    transport = transport,
                    me = me,
                    onFailure = { CryptoProblems.record("open", IllegalStateException(it)) },
                ) ?: return@withLock null

            // 確認済みの端末だけがアプリに入る。新しい端末は、メールのコードを入力するまで
            // 鍵を公開せず、エンジンも渡さない。
            blog.nextlab.echo.data.StartupClock.mark("CRYPTO_OPENED")
            opened.ensureTrusted()
            blog.nextlab.echo.data.StartupClock.mark("CRYPTO_TRUSTED")
            if (opened.trust.value != DeviceTrust.Trusted) {
                gated = opened
                deviceGate.value = opened
                return@withLock null
            }
            start(opened, me)
        }
    }

    private fun start(opened: CryptoEngine, me: UserId): CryptoEngine {
        engine = opened
        engineOwner = me
        // 最初に開いたときにこの端末の鍵を publish する。無いと誰もこの端末宛に
        // 暗号化できず、症状は「メッセージが届かない」になる。
        engineWork =
            appScope.launch(Dispatchers.IO) {
                launch { opened.roomKeysRevision.collect { services?.messages?.keysChanged() } }
                launch {
                    opened.describeDevice()
                    blog.nextlab.echo.data.StartupClock.mark("DESCRIBE_DONE")
                }
                // 別の端末から取り消されたら、鍵を使うのをやめて確認画面に戻す。
                // メールの認証コードで確認し直せば、また使える。
                launch {
                    blog.nextlab.echo.crypto.DeviceRevocation.await(
                        FirebaseFirestore.getInstance(),
                        me,
                        opened.deviceId,
                    )
                    opened.forgetTrust()
                    cryptoLock.withLock {
                        if (engine === opened) {
                            engine = null
                            engineOwner = null
                            gated = opened
                            deviceGate.value = opened
                            // 自分を含む、この端末の裏の仕事をまとめて止める。
                            engineWork?.cancel()
                            engineWork = null
                        }
                    }
                }
                launch {
                    runCatching {
                        blog.nextlab.echo.backup
                            .DriveAuthorization(this@RinowaApplication)
                            .authorize()
                    }
                        .also { blog.nextlab.echo.data.StartupClock.mark("DRIVE_GRANT_DONE") }
                        .onFailure {
                            if (it is kotlinx.coroutines.CancellationException) throw it
                            CryptoProblems.record("backup/grant-migration", it)
                        }
                }
                launch {
                    runCatching {
                        blog.nextlab.echo.backup
                            .AutomaticBackup(this@RinowaApplication)
                            .schedule(me)
                    }
                        .also { blog.nextlab.echo.data.StartupClock.mark("BACKUP_SCHEDULE_DONE") }
                        .onFailure {
                            if (it is kotlinx.coroutines.CancellationException) throw it
                            CryptoProblems.record("backup/schedule", it)
                        }
                }
                opened.runHistorySync()
                blog.nextlab.echo.data.StartupClock.mark("HISTORY_SYNC_DONE")
            }
        return opened
    }

    lateinit var haptics: RinowaHaptics
        private set

    lateinit var analytics: Analytics
        private set

    lateinit var stickers: LocalStickerStore
        private set

    lateinit var settings: SettingsRepository
        private set

    /**
     * このビルドに Firebase の設定が無ければ null。
     *
     * app/build.gradle.kts は google-services.json 無しでも建つようにしてある （新しく clone した場合や、公開しているソース zip
     * には入っていない）。Firebase は そのファイルから生成されるリソースで自動初期化するので、無ければ話す相手がおらず、 起動時に落ちるのではなくオフラインで動く。
     */
    var services: RinowaServices? = null
        private set

    override fun onCreate() {
        super.onCreate()

        blog.nextlab.echo.data.StartupClock.mark("APP_CREATE")
        blog.nextlab.echo.update.UpdateScheduler.schedule(this)
        haptics = AndroidHaptics(this)

        val firebaseReady = FirebaseApp.getApps(this).isNotEmpty()
        if (firebaseReady && BuildConfig.APP_CHECK_ENABLED)
            blog.nextlab.echo.security.AppAttestation.install()
        val firestore =
            if (firebaseReady)
                FirebaseFirestore.getInstance().apply {
                    // オフライン永続化を入れる。通信が答えるまで何も出ないメッセンジャーは、
                    // 電車の中では壊れているように感じる。Firestore はキャッシュのスレッドを
                    // すぐ出し、繋がったら整合させる。
                    firestoreSettings =
                        FirebaseFirestoreSettings.Builder()
                            .setLocalCacheSettings(PersistentCacheSettings.newBuilder().build())
                            .build()
                    // 一度だけ、端末内の保存を空にする。
                    //
                    // 以前の版は、受信箱の全体（放置された端末宛てを含む1000件以上）をこの保存に読み込み続けた。
                    // 受信箱を見張る範囲は直したが、すでに溜まった文書が残っていると、その走査で起動のたびに約1.5秒かかる。
                    // 保存の中身は、サーバーから取り直せる複製。まだサーバーに届いていない書き込みだけは失われるが、
                    // 更新の直前に電波の無い所で書いて、そのまま更新した場合に限る。
                    // rename-ok: 0.23.15で新しく作った記録で、旧名が存在しない。
                    val cacheEpoch = getSharedPreferences("rinowa.firestore", MODE_PRIVATE)
                    if (cacheEpoch.getInt("cacheEpoch", 0) < 1)
                        clearPersistence().addOnSuccessListener {
                            cacheEpoch.edit().putInt("cacheEpoch", 1).apply()
                        }
                }
            else {
                null
            }

        blog.nextlab.echo.data.StartupClock.mark("FIRESTORE_CONFIGURED")
        settings = SettingsRepository(this, firestore)

        stickers =
            LocalStickerStore(
                context = this,
                remote = firestore?.let(::StickerRepository),
            )

        // **ここでディスクを触らない。**
        //
        // onCreate は最初の1コマより前に走る。ここでファイルを開いた分だけ、
        // 起動が遅れる。同梱セットの展開も、前回落としたものの読み直しも、
        // 最初のスタンプが必要になるまでには十分間に合う。
        //
        // 以前はここで installBuiltIns() と rescan() を直接呼んでいた。
        // rescan() は自作スタンプを**全部メモリに読み込む**ので、持っている人ほど
        // 起動が遅くなっていた。持っている人ほど遅い、は逆になっている。
        CoroutineScope(Dispatchers.IO).launch {
            runCatching {
                stickers.installBuiltIns()
                stickers.rescan()
            }
                .onFailure {
                    blog.nextlab.echo.crypto.CryptoProblems.record("stickers/initialize", it)
                }
        }

        if (firestore != null) {
            val users = UserRepository(firestore)
            val mediaStore = MediaStoreClient(FirebaseAuth.getInstance())

            // 復元したバックアップが端末に教えたこと。鍵で開けなかったときだけ読む。
            // 復元がサーバーに書かない理由は RestoredMessages を参照。
            val restored = restoredHistory
            val driveAuth = DriveAuthorization(this)
            val driveStore = DriveAppData {
                driveAuth.tokenOrNull() ?: error("Google ドライブの許可がありません")
            }
            val conversationRepository = ConversationRepository(firestore, users)
            val messageCache = MessageCache(this)
            val messageRepository =
                MessageRepository(
                    db = firestore,
                    encrypt = { conversationId, me, members, plaintext ->
                        cryptoEngine(me)?.encrypt(conversationId, members, plaintext)
                    },
                    decrypt = { conversationId, me, sender, ciphertext ->
                        cryptoEngine(me)?.decrypt(conversationId, sender, ciphertext)
                    },
                    refreshKeys = { me -> cryptoEngine(me)?.receive() },
                    messageCache = messageCache,
                    restored = restored,
                    threadCache = threadCache,
                )
            services =
                RinowaServices(
                    auth =
                        AuthRepository(
                            FirebaseAuth.getInstance(),
                            onLeaving = { uid ->
                                if (engineOwner?.value == uid) {
                                    val leavingEngine = engine
                                    engineWork?.cancel()
                                    appScope.launch(Dispatchers.IO) {
                                        cryptoLock.withLock {
                                            if (
                                                engineOwner?.value == uid &&
                                                    engine === leavingEngine
                                            ) {
                                                engine?.close()
                                                engine = null
                                                engineOwner = null
                                                engineWork = null
                                            }
                                        }
                                    }
                                }
                                users.forget(UserId(uid))
                                messageRepository.forget(UserId(uid))
                                threadCache.forgetWarm(UserId(uid))
                                restoredHistory.forget(UserId(uid))
                                blog.nextlab.echo.backup.AutomaticBackup(this).disable(UserId(uid))
                            },
                            onDeleted = { uid -> eraseDeletedAccount(UserId(uid)) },
                            onDeleting = { uid ->
                                kotlinx.coroutines.withContext(Dispatchers.IO) {
                                    retirement.retire(UserId(uid))
                                }
                            },
                            onDeleteFailed = { uid ->
                                kotlinx.coroutines.withContext(Dispatchers.IO) {
                                    retirement.cancel(UserId(uid))
                                }
                            },
                        ),
                    googleCredentials = GoogleCredentialClient(this),
                    users = users,
                    conversations = conversationRepository,
                    messages = messageRepository,
                    backup =
                        BackupRepository(
                            snapshot = blog.nextlab.echo.backup.BackupSnapshot(this),
                            conversations = conversationRepository,
                            messages = messageRepository,
                            restored = restored,
                            // トークンは要求が必要になった瞬間に取り、画面は出さない。
                            // DriveAuthorization を参照。
                            drive = driveStore,
                            exportKeys = { owner, password ->
                                cryptoEngine(owner)?.exportBackupKeys(password)
                                    ?: error("復元用の情報を準備できません")
                            },
                            importKeys = { owner, file, password ->
                                cryptoEngine(owner)?.importBackupKeys(file, password)
                                    ?: error("復元用の情報を読み込めません")
                            },
                            currentOwner = {
                                FirebaseAuth.getInstance().currentUser?.uid?.let(::UserId)
                            },
                        ),
                    stickers = StickerRepository(firestore),
                    feedback = FeedbackRepository(firestore),
                    settings = settings,
                    messageCache = messageCache,
                    photos = ProfilePhotos(this, firestore),
                    media = MediaRepository(this, firestore, mediaStore),
                    mediaStore = mediaStore,
                    calls = CallSignaling(firestore),
                    crypto =
                        CryptoTransport(
                            firestore,
                            ToDeviceLedger(
                                object : ToDeviceLedger.Store {
                                    // データベースの表ではなく設定ファイル。数十個の id を
                                    // 受信箱を空にするたびに書くだけで、しかもプロセスが死んでも
                                    // 残る必要がある（持っている意味がそこにある）。
                                    // rename-ok: 改名より後に作ったので、旧名が存在しない。
                                    private val prefs =
                                        getSharedPreferences(
                                            "rinowa.todevice",
                                            MODE_PRIVATE,
                                        )

                                    override fun read(): Set<String> =
                                        prefs.getStringSet("seen", emptySet()).orEmpty()

                                    override fun write(ids: Set<String>) {
                                        // apply ではなく commit。非同期の書き込みは、これが
                                        // 守ろうとしているクラッシュでちょうど失われるもの。
                                        prefs.edit().putStringSet("seen", ids).commit()
                                    }
                                }
                            ),
                            legacyProgress =
                                object : blog.nextlab.echo.crypto.LegacyMailboxProgress {
                                    // rename-ok: 新しく作った記録で、旧名が存在しない。
                                    private val prefs =
                                        getSharedPreferences("rinowa.todevice", MODE_PRIVATE)

                                    override fun lastScanAt(owner: String) =
                                        prefs.getLong("$owner:legacy:at", 0L)

                                    override fun cursor(owner: String) =
                                        prefs.getString("$owner:legacy:cursor", null)

                                    override fun save(owner: String, at: Long, cursor: String?) {
                                        prefs.edit()
                                            .putLong("$owner:legacy:at", at)
                                            .apply { if (cursor == null) remove("$owner:legacy:cursor") else putString("$owner:legacy:cursor", cursor) }
                                            .apply()
                                    }
                                },
                        ),
                    driveBackups = DriveBackupErasure(driveAuth, driveStore),
                    push = PushSender(FirebaseAuth.getInstance()),
                    context = this,
                    firestore = firestore,
                    unregisterPushRemote = { owner, pushId ->
                        cryptoEngine(owner)?.unregisterPush(pushId)
                    },
                    eraseAccountDevicesRemote = { owner ->
                        cryptoEngine(owner)?.eraseAccountDevices()
                    },
                )
        }

        if (firebaseReady)
            appScope.launch(Dispatchers.IO) {
                retirement.pending().forEach { owner ->
                    runCatching { eraseDeletedAccount(owner) }
                        .onFailure { CryptoProblems.record("account-cleanup", it) }
                }
            }

        analytics =
            when {
                // Firebase Analytics は、送り先の Firebase があって release のときだけ。
                // debug では logcat に出す。開発中の操作が、製品を判断する数字に混ざらないように。
                firebaseReady && !BuildConfig.DEBUG ->
                    FirebaseAnalyticsSink(
                        context = this,
                        initiallyOptedOut = settings.localOptedOut(),
                        onOptOutChanged = { settings.putLocal(optedOut = it) },
                    )

                BuildConfig.DEBUG -> DebugAnalytics()
                else -> NoOpAnalytics()
            }

        haptics.setPreferences(settings.localHaptics())

        analytics.setUserProperty(
            AnalyticsUserProperty.OsApiLevel(android.os.Build.VERSION.SDK_INT)
        )
        analytics.setUserProperty(AnalyticsUserProperty.AppVersionCode(BuildConfig.VERSION_CODE))
        analytics.setUserProperty(
            AnalyticsUserProperty.HapticTierProperty(haptics.capabilities.bestTier.toAnalyticsId())
        )
        analytics.setUserProperty(
            AnalyticsUserProperty.ReactionPaletteVersion(ReactionPalette.VERSION)
        )
    }

    /**
     * 端末が苦しくなったとき、復号した写真を先に返す。
     *
     * 写真は取り直せる。返して困るのは、次に同じ会話を開いたときに読み込み直す ぶんの時間だけで、会話そのものは何も失わない。**先に譲らないと、譲る側を OS
     * が選ぶことになり、そのときは選ばれるのがアプリごと**になる。
     *
     * 上限（MediaRepository が端末の格から決める）だけでも際限なく増えることは 無いが、それは「このアプリが持ってよい量」であって「いま持ってよい量」では
     * ない。背景に回ったアプリが上限まで抱えている理由は無い。
     */
    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        services?.media?.trimMemory(level)
        if (level >= android.content.ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN)
            services?.media?.trimDiskCache()
    }

    override fun onLowMemory() {
        super.onLowMemory()
        services?.media?.forgetDecoded()
    }
}

private fun HapticTier.toAnalyticsId(): HapticTierId =
    when (this) {
        HapticTier.Envelope -> HapticTierId.Envelope
        HapticTier.PrimitiveRich -> HapticTierId.PrimitiveRich
        HapticTier.Primitive -> HapticTierId.Primitive
        HapticTier.Predefined -> HapticTierId.Predefined
        HapticTier.Waveform -> HapticTierId.Waveform
        HapticTier.Legacy -> HapticTierId.Legacy
        HapticTier.None -> HapticTierId.None
    }
