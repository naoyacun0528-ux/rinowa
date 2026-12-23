package net.rinowa.app.crypto

import android.content.Context
import net.rinowa.app.core.model.ConversationId
import net.rinowa.app.core.model.UserId
import com.google.firebase.firestore.FirebaseFirestore
import java.security.SecureRandom
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONObject
import org.matrix.rustcomponents.sdk.crypto.EncryptionSettings
import org.matrix.rustcomponents.sdk.crypto.EventEncryptionAlgorithm
import org.matrix.rustcomponents.sdk.crypto.OlmMachine
import org.matrix.rustcomponents.sdk.crypto.Request
import org.matrix.rustcomponents.sdk.crypto.RequestType
import uniffi.matrix_sdk_crypto.DecryptionSettings
import uniffi.matrix_sdk_crypto.TrustRequirement

/**
 * 暗号化本体と、それを回すループ。
 *
 * 暗号は一切自分で書かない。鍵もラチェットも署名も matrix-sdk-crypto（Olm/Megolm の Rust
 * 実装）のもの。ここにあるのは「何を送りたいか」を聞いて返事を渡すループと、 本文を封じる／開く2つの呼び出しだけ。
 *
 * エンジンは通信しない状態機械で、次の順に回して初めて進む:
 *
 *     outgoingRequests() -> 送る -> markRequestAsSent(id, type, reply)
 *
 * キューを流さない端末は鍵を公開せず、誰もその端末宛に暗号化できない。症状は 「この人からのメッセージが届かない」なので、[pump] は起動時だけでなく送受信のたびに回す。
 *
 * mutex があるのは、machine と store が1つで呼び出し側が複数だから（送信中に push が 来るなど）。store は Rust 側が持つ SQLite
 * で、同時に叩くのは扱いきれない。
 */
class CryptoEngine
private constructor(
    private val machine: OlmMachine,
    private val transport: CryptoTransport,
    private val me: UserId,
    private val trustStore: DeviceTrustStore,
    private val exchange: HistoryExchange,
    private val verification: DeviceVerificationClient,
    private val proof: SignInProof,
    /** どの端末のどの依頼に答えたか。起きるたびに全部の鍵を送り直さないように残す。 */
    private val answered: android.content.SharedPreferences,
    /** 部屋の鍵を最後に作り直した時刻。[recreateRoomKeyDue] を参照。 */
    private val recreated: android.content.SharedPreferences,
) {

    @Volatile private var closed = false
    private val lock = Mutex()

    /** 送信の裏仕事（手元だけで封じたあとの準備）。閉じるときに止める。 */
    private val background =
        kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.SupervisorJob() + Dispatchers.IO)

    /** 実行中のネイティブ処理を待ち、古い呼び出し元を無効にしてから SQLite を閉じる。 */
    suspend fun close() {
        background.cancel()
        synchronized(watches) {
            watches.values.forEach { it.close() }
            watches.clear()
        }
        closeWhileIdle()
    }

    private suspend fun closeWhileIdle() = pumpingLock.withLock {
        receivingLock.withLock {
            lock.withLock {
                if (!closed) {
                    closed = true
                    historyParts.clear()
                    machine.close()
                    historySent.clear()
                    preparedRooms.clear()
                }
            }
        }
    }

    private val receivingLock = Mutex()
    private val pumpingLock = Mutex()
    private val historyRequest = UUID.randomUUID().toString()
    private val historyParts = HistoryParts()
    private val historySent: MutableMap<String, String> =
        answered.all
            .filterKeys { it.startsWith("${me.value}:") }
            .entries
            .associate { it.key.removePrefix("${me.value}:") to it.value.toString() }
            .toMutableMap()
    private var historyRequested = false
    private val historySyncLock = Mutex()

    val ownerId: UserId
        get() = me

    private val nativeDeviceId = machine.deviceId()
    private val publicIdentity = machine.identityKeys().toMap()
    private val identityCurve = publicIdentity["curve25519"].orEmpty()
    private val identityEd25519 = publicIdentity["ed25519"].orEmpty()

    // 端末の確認（メールの認証コード）。暗号の処理とは別の、サーバーとのやり取りなので分けてある。
    private val gate =
        DeviceTrustGate(trustStore, verification, nativeDeviceId, identityCurve, identityEd25519, proof)

    /** メールのコードで確認済みか。確認済みの端末だけが鍵を公開でき、アプリに入れる。 */
    val trust: kotlinx.coroutines.flow.MutableStateFlow<DeviceTrust>
        get() = gate.trust

    suspend fun ensureTrusted() = gate.ensure()

    /** サーバーでも確認済みなら真。つながらないときも真。 */
    suspend fun describeDevice(): Boolean = gate.describe()

    suspend fun canEraseAccountDevices(): Boolean = gate.canErase()

    suspend fun forgetTrust() = gate.forget()

    suspend fun listDevices(): List<TrustedDevice> = gate.list()

    suspend fun revokeDevice(target: String): Boolean = gate.revoke(target)

    suspend fun unregisterPush(pushDevice: String): Boolean = gate.unregisterPush(pushDevice)

    suspend fun renewSession() = gate.renewSession()

    suspend fun deleteAccount(reauthenticated: String) = gate.deleteAccount(reauthenticated)

    suspend fun sendDeviceCode(): Int = gate.sendCode()

    suspend fun submitDeviceCode(code: String): CodeCheck = gate.submitCode(code)

    suspend fun runHistorySync() = exchange.run(this)

    val roomKeysRevision = kotlinx.coroutines.flow.MutableStateFlow(0L)
    private var lastKeyBatch = ""

    /** 端末一覧を最近確認した部屋。prepareRoom を参照。 */
    private val preparedRooms = java.util.concurrent.ConcurrentHashMap<String, Long>()

    /**
     * この部屋の鍵を、念のため作り直してよい時期か。
     *
     * 配る先があるのに「配るものは無い」とエンジンが答えたとき、本当に配り済みなのか、鍵がどこかで
     * 失われたのかは区別できない。たまに作り直せば、失われていても次から読める。
     *
     * 以前はプロセスが起きるたびに作り直していた。鍵の数が起動回数だけ増え、相手の受信箱と
     * バックアップをふくらませていたので、鍵の自然な入れ替えと同じ1週間に1回までにした。
     */
    private fun recreateRoomKeyDue(room: String): Boolean {
        val slot = "${me.value}:$room"
        val now = System.currentTimeMillis()
        if (now - recreated.getLong(slot, 0L) < ROTATION_PERIOD_MS.toLong()) return false
        recreated.edit().putLong(slot, now).apply()
        return true
    }

    /** 見張っている利用者が、いま公開している端末。 */
    private val published = java.util.concurrent.ConcurrentHashMap<UserId, Set<String>>()

    /** [published] が、サーバーの確かめた最新だと分かっている人。端末の控えから出ただけの一覧は古いことがある。 */
    private val confirmed: MutableSet<UserId> = java.util.concurrent.ConcurrentHashMap.newKeySet()
    private val watches = LinkedHashMap<UserId, AutoCloseable>()

    /**
     * 会話の参加者の端末を見張り始める。会話を開いたときと、送るときに呼ぶ。
     *
     * 相手が新しい端末（ブラウザなど）でログインした直後に、手元の古い一覧だけで封をすると、
     * その端末には鍵が渡らず、その1通は永久に読めない。増減に気づいていれば、先に鍵を渡せる。
     */
    fun watchDevices(members: List<UserId>) {
        synchronized(watches) {
            if (closed) return
            for (user in members) {
                if (user in watches) continue
                watches[user] =
                    transport.watchDevices(
                        user,
                        changed = { devices, fromCache ->
                            // 手元に控えが無いだけの「空」は、端末が無いことの証拠にならない。
                            if (!fromCache || devices.isNotEmpty()) {
                                val before = published.put(user, devices)
                                if (before != null && before != devices) devicesChanged()
                            }
                            if (fromCache) confirmed.remove(user) else confirmed.add(user)
                        },
                        failed = {
                            // 切れた見張りは二度と動かない。外しておけば、次に送るときに見張り直す。
                            synchronized(watches) { watches.remove(user) }
                            published.remove(user)
                            confirmed.remove(user)
                            devicesChanged()
                        },
                    )
            }
            while (watches.size > MAX_WATCHES) {
                val oldest = watches.keys.first()
                watches.remove(oldest)?.close()
                published.remove(oldest)
                confirmed.remove(oldest)
            }
        }
    }

    private val deviceRevision = java.util.concurrent.atomic.AtomicLong()

    private fun devicesChanged() {
        deviceRevision.incrementAndGet()
        preparedRooms.clear()
    }

    /**
     * エンジンの知っている端末が、相手がいま公開しているものと同じか。分からなければ偽。
     *
     * 分からないまま封をすると、相手が新しくログインした端末には、その1通の鍵が渡らない。
     */
    private suspend fun devicesUpToDate(user: UserId): Boolean {
        if (user !in confirmed) return false
        val current = published[user] ?: return false
        return sdk { machine.getUserDevices(CryptoIds.matrixUser(user), 10u).map { it.deviceId }.toSet() } == current
    }

    val deviceId: String
        get() = nativeDeviceId

    /** この端末の公開識別子。「この端末を確認」画面用。 */
    fun identityKeys(): Map<String, String> = publicIdentity

    /**
     * 相手の端末を、指紋つきで並べる。
     *
     * **利用者が「相手が本人か」を確かめる唯一の手段。** サーバーが公開鍵を配っていて、 検証する第三者はいない。だから鍵そのものを見せて、別の経路（対面・電話）で
     * 突き合わせてもらう。LINE も同じ形（技術白書 v2.2）。
     *
     * 消した端末の登録は残る。**それも隠さず出す。** 見えない古い端末に鍵が配られる ほうが、一覧が長いことより悪い。
     */
    suspend fun devicesOf(user: UserId): List<DeviceFingerprint> = pumpingLock.withLock {
        withContext(Dispatchers.IO) {
            val matrixUser = CryptoIds.matrixUser(user)
            val counts = keyCounts()
            sdk {
                applySync(changed = listOf(matrixUser), counts = counts)
                machine.updateTrackedUsers(listOf(matrixUser))
            }
            pumpRequests()
            sdk { machine.getUserDevices(matrixUser, 10u) }
                .map { device ->
                    DeviceFingerprint(
                        device.deviceId,
                        device.keys.entries
                            .firstOrNull { it.key.startsWith("ed25519") }
                            ?.value
                            .orEmpty(),
                        device.locallyTrusted,
                        device.crossSigningTrusted,
                        device.firstTimeSeenTs.toLong(),
                    )
                }
                .sortedByDescending { it.firstSeenMs }
        }
    }

    /**
     * 「この端末は確かに本人のものだ」と印を付ける。
     *
     * **この端末の中だけの記録。** サーバーにも相手にも送らない。指紋を読み合わせた のは利用者本人なので、その判断を持つのも本人の端末でよい。
     *
     * 取り消せる。読み合わせを間違えることはあるし、あとで疑わしくなることもある。
     */
    suspend fun setVerified(user: UserId, deviceId: String, verified: Boolean) = lock.withLock {
        check(!closed) { "crypto_closed" }
        withContext(Dispatchers.IO) {
            runCatching {
                machine.setLocalTrust(
                    CryptoIds.matrixUser(user),
                    deviceId,
                    if (verified) {
                        uniffi.matrix_sdk_crypto.LocalTrust.VERIFIED
                    } else {
                        uniffi.matrix_sdk_crypto.LocalTrust.UNSET
                    },
                )
            }
                .onFailure {
                    if (it is kotlinx.coroutines.CancellationException) throw it
                    CryptoProblems.record("setVerified", it)
                }
            Unit
        }
    }

    /** この端末の指紋。相手に読み上げてもらうのはこれ。 */
    fun myFingerprint(): DeviceFingerprint =
        DeviceFingerprint(
            deviceId = deviceId,
            ed25519 = publicIdentity["ed25519"].orEmpty(),
            locallyTrusted = true,
            crossSigned = false,
            firstSeenMs = 0L,
        )

    /** 送るものが無くなるまで回す。回数に上限を置く（失敗が続くと lock を握って回り続けるため）。 */
    private suspend fun <T> sdk(operation: () -> T): T =
        withContext(Dispatchers.IO) {
            lock.withLock {
                check(!closed) { "crypto_closed" }
                operation()
            }
        }

    /** 最後に分かっている、公開中のワンタイム鍵の数。 */
    @Volatile private var lastCounts: Map<String, Int> = emptyMap()

    /**
     * SDK に「届いたもの」を渡す。events・counts 以外はいつも同じで、変わった端末の利用者だけが違う。
     * counts に書かないと SDK は在庫0とみなして鍵を作り足すので、必ず分かっている数を渡す。
     * [sdk] の中で呼ぶこと（ロックを持ったまま）。
     */
    private fun applySync(
        events: String = EMPTY_EVENTS,
        changed: List<String> = emptyList(),
        counts: Map<String, Int> = emptyMap(),
    ) =
        machine.receiveSyncChanges(
            events = events,
            deviceChanges =
                org.matrix.rustcomponents.sdk.crypto.DeviceLists(
                    changed = changed,
                    left = emptyList(),
                ),
            keyCounts = counts,
            // 渡すと、エンジンが fallback key を作って週1回入れ替える。null だと一度も作らない。
            unusedFallbackKeys = listOf(CryptoTransport.SIGNED_CURVE),
            nextBatchToken = "",
            decryptionSettings = DEFAULT_DECRYPTION,
        )

    /** 部屋の鍵で本文を封じる。[sdk] の中で呼ぶこと。 */
    private fun seal(room: String, plaintext: String): String =
        machine.encrypt(room, EVENT_TYPE, JSONObject().put("body", plaintext).toString())

    suspend fun pump(): Int = pumpingLock.withLock {
        withContext(Dispatchers.IO) { pumpRequests() }
    }

    /** 通信を待つ間はSDKのロックを放し、届いた本文の復号を止めない。 */
    private suspend fun pumpRequests(): Int {
        var handled = 0
        repeat(MAX_PUMP_ROUNDS) {
            val requests = sdk { machine.outgoingRequests() }
            if (requests.isEmpty()) return handled
            for (request in requests) {
                if (!dispatch(request)) return handled
                handled++
            }
        }
        return handled
    }

    @Volatile private var identityPublished = false

    /**
     * 自分の公開鍵がサーバーに無ければ、出し直す。
     *
     * 端末を取り消すと、サーバーは公開鍵を消す。メールで確認し直しても、エンジンは「公開済み」と覚えたままで、
     * 二度と出さない。すると相手からこの端末が見えず、新着はずっと読めない。
     * 形と署名は Matrix の device_keys そのもので、署名もエンジンに任せる。
     */
    private suspend fun ensurePublished() {
        if (identityPublished || trust.value != DeviceTrust.Trusted) return
        val slot = "${me.value}:fallback:$deviceId"
        val (keys, fallback) = transport.publishedKeys(me, deviceId)
        if (fallback != null) recreated.edit().putString(slot, fallback).apply()
        // 取り消しで一緒に消える。エンジンは次の入れ替え（週1回）まで出し直さないので、控えから戻す。
        val missing = if (fallback == null) recreated.getString(slot, null) else null
        if (keys == null) {
            val user = CryptoIds.matrixUser(me)
            val signature =
                sdk { machine.sign(DeviceKeys.unsigned(user, deviceId, identityCurve, identityEd25519)) }
                    .getValue(user)
                    .getValue("ed25519:$deviceId")
            transport.publishDeviceKeys(
                me,
                deviceId,
                DeviceKeys.signed(user, deviceId, identityCurve, identityEd25519, signature),
                missing,
            )
        } else if (missing != null) transport.publishDeviceKeys(me, deviceId, null, missing)
        identityPublished = true
    }

    /** 退会が途中で止まったとき、この端末をまた使えるように戻す。 */
    suspend fun restorePublished() {
        gate.recheck()
        gate.renewSession()
        identityPublished = false
        ensurePublished()
        receive()
        pump()
    }

    /** 要求を1つ送り、返事を1つ入れる。エンジンが受け取ったかを返す。 */
    private suspend fun dispatch(request: Request): Boolean = runCatching {
        val completed =
            kotlinx.coroutines.withTimeoutOrNull(20_000) {
                suspend fun mark(id: String, type: RequestType, reply: String) {
                    sdk { machine.markRequestAsSent(id, type, reply) }
                }

                when (request) {
                    is Request.KeysUpload -> {
                        val body = JSONObject(request.body)
                        if (body.has("device_keys")) identityPublished = true else ensurePublished()
                        val reply = net.rinowa.app.data.StartupClock.span("UPLOAD_KEYS") { transport.uploadKeys(me, deviceId, request.body) }
                        body.optJSONObject("fallback_keys")?.takeIf { it.length() > 0 }?.let {
                            recreated.edit().putString("${me.value}:fallback:$deviceId", it.toString()).apply()
                        }
                        val count = JSONObject(reply).getJSONObject("one_time_key_counts").getInt(CryptoTransport.SIGNED_CURVE)
                        lastCounts = mapOf(CryptoTransport.SIGNED_CURVE to count)
                        mark(request.requestId, RequestType.KEYS_UPLOAD, reply)
                    }

                    is Request.KeysQuery -> {
                        val reply = net.rinowa.app.data.StartupClock.span("QUERY_KEYS") { transport.queryKeys(request.users) }
                        mark(request.requestId, RequestType.KEYS_QUERY, reply)
                    }

                    is Request.KeysClaim -> {
                        val reply = net.rinowa.app.data.StartupClock.span("CLAIM_KEYS") { transport.claimKeys(request.oneTimeKeys) }
                        mark(request.requestId, RequestType.KEYS_CLAIM, reply)
                    }

                    is Request.ToDevice -> {
                        val delivered = transport.sendToDevice(me, request.eventType, request.body)
                        android.util.Log.i(
                            "Rinowa/crypto",
                            "toDevice sent type=" + request.eventType + " count=" + delivered,
                        )
                        mark(request.requestId, RequestType.TO_DEVICE, EMPTY_JSON)
                    }

                    // 署名アップロードはクロス署名の機能で、まだ使っていない。無視ではなく
                    // 返事をする（放置するとキューに残り、後ろが全部詰まる）。
                    is Request.SignatureUpload ->
                        mark(
                            request.requestId,
                            RequestType.SIGNATURE_UPLOAD,
                            EMPTY_FAILURES,
                        )

                    // 鍵のバックアップはサーバーではなく Google ドライブ。上と同じ理由。
                    is Request.KeysBackup ->
                        mark(
                            request.requestId,
                            RequestType.KEYS_BACKUP,
                            EMPTY_JSON,
                        )

                    is Request.RoomMessage ->
                        mark(
                            request.requestId,
                            RequestType.ROOM_MESSAGE,
                            EMPTY_EVENT_ID,
                        )
                }
                true
            }
        check(completed == true) { "transport_timeout" }
        true
    }
        .onFailure {
            if (it is kotlinx.coroutines.CancellationException) throw it
            CryptoProblems.record("dispatch/${request::class.java.simpleName}", it)
        }
        .getOrDefault(false)

    /**
     * この端末宛に届いていたものを取り込む。
     *
     * 部屋の鍵はここを通って入る。つまり、これを走らせていないというだけで メッセージが開けない。だから復号の前に呼ぶ（定期実行ではなく）。
     */
    /** 最後に在庫を数えた時刻。 */
    private var countedAtMs = 0L

    /**
     * エンジンに渡す在庫の数。
     *
     * 間隔の内側では、前に数えた値を返す。毎回数えると受信のたびに Firestore の集計が1回増える。エンジンが要るのは 「減ってきたら作り足す」の判断だけなので、間隔を空けても足りる。起動直後は
     * [countedAtMs] が 0 なので必ず1回数える。移行後の端末はそこで気づく。
     */
    private suspend fun keyCounts(): Map<String, Int> {
        val now = System.currentTimeMillis()
        if (lastCounts.isNotEmpty() && now - countedAtMs < COUNT_INTERVAL_MS) return lastCounts
        val count = net.rinowa.app.data.StartupClock.span("ONE_TIME_KEY_COUNT") { transport.oneTimeKeyCount(me, deviceId) }
        // 数えられなかった回は、前に分かった数のまま。
        if (count < 0) return lastCounts
        countedAtMs = now
        lastCounts = mapOf(CryptoTransport.SIGNED_CURVE to count)
        return lastCounts
    }

    /**
     * 封筒を作った端末の鍵を、送り主が公開しているか。確かめられなければ null。
     *
     * Rules が保証するのは「送り主のアカウントが置いた」ところまで。パスワードだけを知っている人も、
     * 確認していない端末で封筒を作り、本人の名前で置ける。エンジンが付ける印では、本物と見分けられない
     * （cross-signing を使っていないので、本物の端末も「署名なし」になる）。
     * 鍵を公開できるのはメールで確認した端末だけなので、公開されている鍵と見比べる。
     */
    private suspend fun publishedBySender(user: UserId, curve: String): Boolean? {
        if (curve.isEmpty()) return false
        val known =
            // swallow-ok: 一度も調べていない相手は、空ではなく例外になる。下でサーバーに聞く。
            net.rinowa.app
                .cancellableResult { sdk { machine.getUserDevices(CryptoIds.matrixUser(user), 0u) } }
                .getOrDefault(emptyList())
        if (known.any { it.keys["curve25519:${it.deviceId}"] == curve }) return true
        return net.rinowa.app
            .cancellableResult { curve in transport.publishedCurves(user) }
            .onFailure { CryptoProblems.record("toDevice/sender", it) }
            .getOrNull()
    }

    suspend fun receive(): Unit = receivingLock.withLock {
        withContext(Dispatchers.IO) {
            check(!closed) { "crypto_closed" }
            val events = net.rinowa.app.data.StartupClock.span("DRAIN_TO_DEVICE") { transport.drainToDevice(me, identityCurve, deviceId, ::publishedBySender) }

            // 在庫の数を伝える。受信箱が空でもここは通す。
            //
            // 空だからと早く帰っていると、**鍵を使い切った端末は永久に気づけない**。
            // 誰もセッションを張れないので to-device も届かず、受信箱は空のまま。
            // 「何も来ていない」と「もう誰も来られない」が同じ見た目になる。
            val due = System.currentTimeMillis() - countedAtMs >= COUNT_INTERVAL_MS
            val counts = keyCounts()
            if (events == EMPTY_EVENTS && !due) return@withContext

            var received = false
            lock.withLock {
                check(!closed) { "crypto_closed" }
                runCatching {
                    absorb(events, counts)
                }
                    // 取り込みの失敗は静かな結果ではない。鍵が来たのに入らなかったということで、
                    // それで開くはずだったメッセージが理由も出ずに閉じたままになる。
                    .onFailure {
                        if (it is kotlinx.coroutines.CancellationException) throw it
                        CryptoProblems.record("receiveSyncChanges", it)
                    }
                    .onSuccess { result ->
                        if (events != EMPTY_EVENTS && events != lastKeyBatch) {
                            lastKeyBatch = events
                            roomKeysRevision.value++
                        }
                        for (raw in result) {
                            val event =
                                runCatching { JSONObject(raw) }
                                    .onFailure {
                                        if (it is kotlinx.coroutines.CancellationException) throw it
                                        CryptoProblems.record("crypto/history-event", it)
                                    }
                                    .getOrNull() ?: continue
                            // drainToDevice が渡すのは、この端末宛てに暗号化されたものだけ。
                            if (
                                event.optString("sender") != CryptoIds.matrixUser(me) ||
                                    event.optString("type") != HistoryParts.EVENT
                            )
                                continue
                            val content = event.optJSONObject("content") ?: continue
                            val transfer = historyParts.accept(content, historyRequest) ?: continue
                            runCatching {
                                machine.importRoomKeys(
                                    transfer.first,
                                    transfer.second,
                                    object : org.matrix.rustcomponents.sdk.crypto.ProgressListener {
                                        override fun onProgress(progress: Int, total: Int) = Unit
                                    },
                                )
                            }
                                .onFailure {
                                    if (it is kotlinx.coroutines.CancellationException) throw it
                                    CryptoProblems.record("history/import", it)
                                }
                        }
                        // エンジンが受け取ったあと、しかも前の回で既に見たものだけ消す。
                        // CryptoTransport.clearToDevice を参照。
                        received = true
                    }
            }
            if (received && events != EMPTY_EVENTS) transport.clearToDevice(me)
        }
    }

    /** 届いた封筒を取り込む。1通の壊れた封筒のために、一緒に届いたほかの鍵まで失わない。 */
    private fun absorb(events: String, counts: Map<String, Int>): List<String> =
        try {
            applySync(events = events, counts = counts).toDeviceEvents
        } catch (failure: Exception) {
            val letters = JSONObject(events).getJSONArray("events")
            if (letters.length() < 2) throw failure
            CryptoProblems.record("receiveSyncChanges/batch", failure)
            (0 until letters.length()).flatMap { index ->
                val one = JSONObject().put("events", org.json.JSONArray().put(letters.get(index)))
                runCatching { applySync(events = one.toString(), counts = counts).toDeviceEvents }
                    .onFailure { CryptoProblems.record("receiveSyncChanges/letter", it) }
                    .getOrDefault(emptyList())
            }
        }

    suspend fun exportBackupKeys(password: String): String = lock.withLock {
        check(!closed) { "crypto_closed" }
        withContext(Dispatchers.IO) { machine.exportRoomKeys(password, 100000) }
    }

    suspend fun importBackupKeys(file: String, password: String) = lock.withLock {
        check(!closed) { "crypto_closed" }
        withContext(Dispatchers.IO) {
            machine.importRoomKeys(
                file,
                password,
                object : org.matrix.rustcomponents.sdk.crypto.ProgressListener {
                    override fun onProgress(progress: Int, total: Int) = Unit
                },
            )
            roomKeysRevision.value++
        }
    }

    private data class HistoryPlan(
        val device: String,
        val request: String,
        val transfer: String,
        val password: String,
        val parts: List<String>,
    )

    /** 同じアカウントの端末どうしの履歴の受け渡し。SDK の鍵の書き出しを Olm の経路で送る。 */
    suspend fun synchronizeHistory(): Unit = historySyncLock.withLock {
        ensurePublished()
        receive()
        pump()
        val pending =
            withContext(Dispatchers.IO) {
                if (!historyRequested) {
                    exchange.publish(
                        deviceId,
                        historyRequest,
                        identityCurve,
                    )
                    historyRequested = true
                }
                exchange.pending(deviceId, sdk { historySent.toMap() })
            }
        if (pending.isEmpty()) return@withLock
        val plans = pumpingLock.withLock {
            withContext(Dispatchers.IO) {
                val self = CryptoIds.matrixUser(me)
                val counts = keyCounts()
                sdk {
                    applySync(changed = listOf(self), counts = counts)
                    machine.updateTrackedUsers(listOf(self))
                }
                pumpRequests()
                sdk { machine.getMissingSessions(listOf(self)) }?.let { check(dispatch(it)) }
                sdk {
                    val devices = machine.getUserDevices(self, 10u)
                    val authorized = pending.filter { target ->
                        devices.any {
                            it.deviceId == target.device &&
                                it.keys["curve25519:${target.device}"] == target.curve
                        }
                    }
                    if (authorized.isEmpty()) return@sdk emptyList<HistoryPlan>()
                    val random = ByteArray(32).also { SecureRandom().nextBytes(it) }
                    val password =
                        try {
                            random.joinToString("") { "%02x".format(it.toInt() and 255) }
                        } finally {
                            random.fill(0)
                        }
                    val parts = machine.exportRoomKeys(password, 100000).chunked(HistoryParts.CHUNK)
                    check(parts.size <= HistoryParts.LIMIT) { "履歴の同期サイズが上限を超えました" }
                    authorized.map { target ->
                        HistoryPlan(
                            target.device,
                            target.request,
                            UUID.randomUUID().toString(),
                            password,
                            parts,
                        )
                    }
                }
            }
        }

        for (plan in plans) {
            // SDKを使う区間と通信を分け、長い履歴でも本文の復号を止めない。
            for ((index, part) in plan.parts.withIndex()) pumpingLock.withLock {
                val encrypted =
                    withContext(Dispatchers.IO) {
                        sdk {
                            val content =
                                JSONObject()
                                    .put("request", plan.request)
                                    .put("transfer", plan.transfer)
                                    .put("index", index)
                                    .put("total", plan.parts.size)
                                    .put("password", plan.password)
                                    .put("part", part)
                            machine.createEncryptedToDeviceRequest(
                                CryptoIds.matrixUser(me),
                                plan.device,
                                HistoryParts.EVENT,
                                content.toString(),
                                uniffi.matrix_sdk_crypto.CollectStrategy.ALL_DEVICES,
                            ) ?: error("履歴の同期先に接続できません")
                        }
                    }
                check(dispatch(encrypted)) { "履歴を同期できませんでした" }
            }

            lock.withLock {
                check(!closed) { "crypto_closed" }
                historySent[plan.device] = plan.request
                answered.edit().putString("${me.value}:${plan.device}", plan.request).apply()
            }
        }
    }

    /**
     * 本文を1つ暗号化する。
     *
     * セッションの無い端末とはここで確立する（getMissingSessions と shareRoomKey）。 どちらも新しい要求を作るので、間でクランクを回す。
     */
    suspend fun encrypt(
        conversation: ConversationId,
        members: List<UserId>,
        plaintext: String,
        /**
         * 準備と封じ込めにかかった時間をマイクロ秒で報告する。
         *
         * 別々に測る。前者は通信と帳簿（本来は繰り返さない）、後者は実際の暗号処理で、 1つの数字にすると遅い送信の原因が分からない。
         */
        onTiming: ((setupUs: Long, sealUs: Long) -> Unit)? = null,
    ): String? {
        // 起動の直後や、しばらく送っていない部屋では、端末の一覧の確認（通信）から始まり、最初の1通が数秒〜十数秒止まる。
        // 実測（Pixel）で、起動後の最初の送信が3〜17秒かかった。暗号化そのものは通信が要らないことが多い。
        // 相手の端末が手元で分かっていて、配る鍵が残っていないなら、通信を待たずに先に封じ、準備は裏で済ませる。
        // 新しい端末が見つかれば、裏の準備で鍵が配られる（確認の間隔は、従来の30秒と同じ程度）。
        // 手元だけで足りないとき（相手の端末が分からない・鍵を配る先がある）は、従来の道を通る。
        watchDevices(members)
        val signature =
            CryptoIds.matrixRoom(conversation) + "|" + members.map(CryptoIds::matrixUser).sorted().joinToString(",")
        val fresh =
            preparedRooms[signature]?.let { System.currentTimeMillis() - it <= SESSION_FRESH_MS } == true
        var triedLocal = false
        if (!fresh) {
            triedLocal = true
            localEncrypt(conversation, members, plaintext, onTiming)?.let { sealed ->
                reconcileInBackground(conversation, members)
                return sealed
            }
        }
        // 鍵のアップロードなどがロックを握っているときも、少し待って取れなければ、手元だけで先に封じる。
        if (!acquirePumpingLockWithin(LOCK_WAIT_BEFORE_LOCAL_MS)) {
            if (!triedLocal) {
                localEncrypt(conversation, members, plaintext, onTiming)?.let { sealed ->
                    reconcileInBackground(conversation, members)
                    return sealed
                }
            }
            pumpingLock.lock()
        }
        try {
            return encryptWhileLocked(conversation, members, plaintext, onTiming)
        } finally {
            pumpingLock.unlock()
        }
    }

    private suspend fun acquirePumpingLockWithin(ms: Long): Boolean {
        val until = System.nanoTime() + ms * 1_000_000
        while (true) {
            if (pumpingLock.tryLock()) return true
            if (System.nanoTime() >= until) return false
            kotlinx.coroutines.delay(20)
        }
    }

    /**
     * 通信もロックも使わずに封じる。相手の端末がすべて分かっていて、配る鍵が残っていないときだけ。
     * 条件に合わなければ null を返し、呼び出し側が通常の道に進む。
     */
    private suspend fun localEncrypt(
        conversation: ConversationId,
        members: List<UserId>,
        plaintext: String,
        onTiming: ((setupUs: Long, sealUs: Long) -> Unit)?,
    ): String? =
        withContext(Dispatchers.IO) {
            net.rinowa.app
                .cancellableResult {
                    val room = CryptoIds.matrixRoom(conversation)
                    val users = members.map(CryptoIds::matrixUser)
                    val others = members.filter { it != me }
                    if (others.isEmpty()) return@cancellableResult null
                    if (others.any { reachableDevices(it) == 0 }) return@cancellableResult null
                    // 会話を開いた直後は、見張りの最初の返事がまだ来ていない。普通はすぐ来るので、少しだけ待つ。
                    kotlinx.coroutines.withTimeoutOrNull(FIRST_LIST_WAIT_MS) {
                        while (!confirmed.containsAll(members)) kotlinx.coroutines.delay(25)
                    }
                    if (members.any { !devicesUpToDate(it) }) return@cancellableResult null
                    val setupStart = System.nanoTime()
                    // 配る鍵があれば、ここでは配れない（通信が要る）。要求は残るので、通常の道がもう一度受け取る。
                    if (sdk { machine.shareRoomKey(room, users, defaultEncryptionSettings()) }.isNotEmpty())
                        return@cancellableResult null
                    val setupUs = (System.nanoTime() - setupStart) / 1_000
                    val sealStart = System.nanoTime()
                    val sealed = sdk {
                        seal(room, plaintext)
                    }
                    onTiming?.invoke(setupUs, (System.nanoTime() - sealStart) / 1_000)
                    sealed
                }
                .onFailure { CryptoProblems.record("encrypt/local", it) }
                .getOrNull()
        }

    /** 部屋の鍵を渡せる端末の数。端末を公開していない利用者は、空ではなく例外になる。 */
    private suspend fun reachableDevices(user: UserId): Int =
        // swallow-ok: 例外でも空でも、渡せる端末は0台。呼び出し側がその数で決める。
        net.rinowa.app
            .cancellableResult {
                sdk { machine.getUserDevices(CryptoIds.matrixUser(user), 10u) }
                    .count { transport.canReach(user, it.deviceId) }
            }
            .getOrDefault(0)

    /** 手元だけで封じたあと、通常の準備（端末の確認・鍵の配布）を裏で済ませる。新しい端末が見つかれば鍵が配られる。 */
    private fun reconcileInBackground(conversation: ConversationId, members: List<UserId>) {
        background.launch {
            net.rinowa.app
                .cancellableResult {
                    pumpingLock.withLock {
                        prepareRoom(CryptoIds.matrixRoom(conversation), members)
                    }
                }
                .onFailure { CryptoProblems.record("encrypt/reconcile", it) }
        }
    }

    private suspend fun encryptWhileLocked(
        conversation: ConversationId,
        members: List<UserId>,
        plaintext: String,
        onTiming: ((setupUs: Long, sealUs: Long) -> Unit)?,
    ): String? =
        withContext(Dispatchers.IO) {
            net.rinowa.app
                .cancellableResult {
                    val room = CryptoIds.matrixRoom(conversation)
                    val setupStart = System.nanoTime()
                    prepareRoom(room, members)
                    val setupUs = (System.nanoTime() - setupStart) / 1_000
                    val sealStart = System.nanoTime()
                    val sealed = sdk {
                        seal(room, plaintext)
                    }
                    onTiming?.invoke(setupUs, (System.nanoTime() - sealStart) / 1_000)
                    sealed
                }
                .onFailure { CryptoProblems.record("encrypt", it) }
                .getOrNull()
        }

    /**
     * 送る前に、参加者の端末が全部開けるようにしておく。
     *
     * 全手順（利用者を追跡・キューを流す・セッションの無い端末に要求・もう一度流す・ 部屋の鍵を配る）は、参加者や端末が変わった部屋のためにある。ほとんどの送信では
     * 何も変わっていないので、[SESSION_FRESH_MS] の間は前半を飛ばす。
     *
     * [shareRoomKey] は毎回呼ぶ。Megolm セッションを入れ替える時期を決めているのが これで、飛ばすと鍵の更新が黙って止まる（速度ではなく安全側の設定）。
     *
     * 途中で入った端末には [watchDevices] が気づき、この窓を閉じる。
     *
     * 渡せる端末が1台も無ければ投げる。封をしても、あとから読めるようにする方法が無い。
     */
    private suspend fun prepareRoom(room: String, members: List<UserId>) {
        val users = members.map(CryptoIds::matrixUser)
        val signature = room + "|" + users.sorted().joinToString(",")
        val now = System.currentTimeMillis()
        val revision = deviceRevision.get()
        val lastSeen = preparedRooms[signature]

        if (lastSeen == null || now - lastSeen > SESSION_FRESH_MS) {
            // 「この人たちの端末は変わったかもしれない」とエンジンに伝える。
            //
            // Megolm は部屋の鍵を渡した相手を覚えていて、二度は渡さない。Matrix では
            // ホームサーバーが「端末一覧が変わった」と伝えてその記憶が無効になるが、
            // ここにサーバーは無い。結果、相手がまだ鍵を publish していない時点で作った
            // セッションが「配り済み」のまま固定される。
            //
            // 症状は静かで正確だった。shareRoomKey は要求0件を返し、相手1人・端末1台と
            // 報告し、送信側は自分のメッセージを問題なく読め、受信側はずっと 🔒。
            // この件数を出力していたから見つかった。
            val counts = keyCounts()
            net.rinowa.app
                .cancellableResult {
                    sdk {
                        applySync(changed = users, counts = counts)
                    }
                }
                .onFailure {
                    if (it is kotlinx.coroutines.CancellationException) throw it
                    CryptoProblems.record("invalidateDevices", it)
                }
                .getOrThrow()

            net.rinowa.app.data.EntryTiming.measure(net.rinowa.app.data.EntryTiming.Stage.PREP_TRACK) {
                sdk { machine.updateTrackedUsers(users) }
                pumpRequests()
            }
            net.rinowa.app.data.EntryTiming.measure(net.rinowa.app.data.EntryTiming.Stage.PREP_CLAIM) {
                sdk { machine.getMissingSessions(users) }?.let { check(dispatch(it)) }
                pumpRequests()
            }
            // 確認している間に端末が増えていたら、確認済みにしない。
            if (revision == deviceRevision.get()) preparedRooms[signature] = now
        }

        val shared =
            net.rinowa.app.data.EntryTiming.measure(net.rinowa.app.data.EntryTiming.Stage.PREP_SHARE) {
                sdk { machine.shareRoomKey(room, users, defaultEncryptionSettings()) }
                    .also { requests -> requests.forEach { check(dispatch(it)) } }
            }

        // 「誰にも配らず暗号化した」は「成功した」と見分けがつかない。
        //
        // 送信側は常に自分のメッセージを読めるので、相手0台に配った鍵でも、この端末では
        // 完璧に動いて他の端末では永久に読めないスレッドができる。例外も出ない。
        // なので数えて表に出す。
        val others = members.filter { it != me }
        val devices = others.sumOf { reachableDevices(it) }
        android.util.Log.i(
            "Rinowa/crypto",
            "shareRoomKey others=${others.size} devices=$devices requests=${shared.size}",
        )
        if (others.isNotEmpty() && devices == 0) {
            preparedRooms.remove(signature)
            error("peer_not_ready")
        }

        // 配る相手はいるのに送るものが0件、という形になったらセッションを捨てて作り直す。
        // Megolm セッションの入れ替えは鍵配布1回分の費用で済むが、放置するとその相手への
        // メッセージが全部読めない。
        if (shared.isEmpty() && devices > 0 && recreateRoomKeyDue(room)) {
            android.util.Log.i("Rinowa/crypto", "recreating a room key")
            net.rinowa.app
                .cancellableResult { sdk { machine.discardRoomKey(room) } }
                .onFailure {
                    if (it is kotlinx.coroutines.CancellationException) throw it
                    CryptoProblems.record("discardRoomKey", it)
                }
            val again = sdk { machine.shareRoomKey(room, users, defaultEncryptionSettings()) }
            again.forEach { check(dispatch(it)) }
            android.util.Log.i("Rinowa/crypto", "reshared requests=${again.size}")
            if (again.isEmpty()) {
                CryptoProblems.record(
                    "shareRoomKey",
                    IllegalStateException("鍵を配り直しても要求が0件（相手は読めません）"),
                )
            }
        }
    }

    /** 鍵がまだ来ていなければ null。呼び出し側はエラーではなく「待っています」を出す。 */
    suspend fun decrypt(
        conversation: ConversationId,
        sender: UserId,
        ciphertext: String,
    ): String? = lock.withLock {
        if (closed) return@withLock null
        withContext(Dispatchers.IO) {
            runCatching {
                val event =
                    JSONObject()
                        .put("type", "m.room.encrypted")
                        .put("sender", CryptoIds.matrixUser(sender))
                        .put("event_id", SYNTHETIC_EVENT_ID)
                        .put("origin_server_ts", System.currentTimeMillis())
                        .put("content", JSONObject(ciphertext))
                        .toString()

                val decrypted =
                    machine.decryptRoomEvent(
                        event = event,
                        roomId = CryptoIds.matrixRoom(conversation),
                        handleVerificationEvents = false,
                        strictShields = false,
                        decryptionSettings = DEFAULT_DECRYPTION,
                    )
                // 未確認と送信者の不一致は別物。SDKが不一致を検出した本文は表示しない。
                check(
                    decrypted.shieldState?.code !in
                        setOf(
                            uniffi.matrix_sdk_common.ShieldStateCode.MISMATCHED_SENDER,
                            uniffi.matrix_sdk_common.ShieldStateCode.UNKNOWN_DEVICE,
                            uniffi.matrix_sdk_common.ShieldStateCode.VERIFICATION_VIOLATION,
                        )
                ) {
                    "sender_authentication_failed"
                }
                JSONObject(decrypted.clearEvent).optJSONObject("content")?.optString("body")
            }
                // 鍵が飛んでいる最中は普通に起きるが、本当の故障と理由なしには区別できない。
                // どちらにせよ記録する。
                .onFailure {
                    if (it is kotlinx.coroutines.CancellationException) throw it
                    CryptoProblems.record("decrypt", it)
                }
                .getOrNull()
        }
    }

    private fun defaultEncryptionSettings() =
        EncryptionSettings(
            algorithm = EventEncryptionAlgorithm.MEGOLM_V1_AES_SHA2,
            // 更新周期は Matrix の既定値のまま。ここを自分で決めるのは、やらないと決めた
            // 「独自の暗号設計」に当たる。
            rotationPeriod = ROTATION_PERIOD_MS,
            rotationPeriodMsgs = ROTATION_PERIOD_MESSAGES,
            historyVisibility = org.matrix.rustcomponents.sdk.crypto.HistoryVisibility.JOINED,
            // 登録メールでの端末確認はSDKのcross-signing/SASとは別の信頼段階。
            // SDK上の信頼確認を全端末へ移行するまでは、SDKの信頼済み限定を有効にしない。
            onlyAllowTrustedDevices = false,
            errorOnVerifiedUserProblem = false,
        )

    companion object {
        /** 在庫を数え直す間隔。5分。減り方はゆっくりで、1通ごとに1つ減るだけ。 */
        private const val COUNT_INTERVAL_MS = 5 * 60_000L

        private const val EVENT_TYPE = "m.room.message"
        private const val EMPTY_JSON = "{}"
        private const val EMPTY_FAILURES = """{"failures":{}}"""
        private val EMPTY_EVENT_ID = JSONObject().put("event_id", "\$local").toString()
        private const val EMPTY_EVENTS = """{"events":[]}"""
        private const val SYNTHETIC_EVENT_ID = "\$rinowa"

        /** 1週間で新しいセッションに。Matrix の既定値。 */
        private const val ROTATION_PERIOD_MS = 604_800_000UL

        /** または100通。早いほう。Matrix の既定値。 */
        private const val ROTATION_PERIOD_MESSAGES = 100UL

        private const val MAX_PUMP_ROUNDS = 8

        /**
         * 部屋の端末一覧を「確認済み」とみなす時間。
         *
         * 間違ったときの代償が「誰かが読めない」なので短く、連投のたびに払わない程度に長く。
         */
        private const val SESSION_FRESH_MS = 30_000L

        /** 同時に見張る利用者の数。長く開いていない会話の相手から外す。 */
        private const val MAX_WATCHES = 200

        /** 端末の一覧の、サーバーからの最初の返事を待つ上限。過ぎたら、一覧を取り直す普通の道で送る。 */
        private const val FIRST_LIST_WAIT_MS = 1_500L

        /** この時間ロックが取れなければ、手元の情報だけで先に封じる。 */
        private const val LOCK_WAIT_BEFORE_LOCAL_MS = 400L

        private val DEFAULT_DECRYPTION =
            DecryptionSettings(senderDeviceTrustRequirement = TrustRequirement.UNTRUSTED)

        /**
         * この端末の暗号ストアを開いて、エンジンを作る（保管庫そのものは [CryptoStoreOpener]）。
         *
         * 失敗を null で返さず報告するのは、最初の版が例外を握り潰して 「暗号エンジンを開けませんでした」だけを出したから。ネイティブライブラリが無いのと
         * ファイルが壊れているのとでは対処が別なのに、null では区別できない。
         */
        suspend fun open(
            context: Context,
            transport: CryptoTransport,
            me: UserId,
            onFailure: (String) -> Unit = {},
        ): CryptoEngine? =
            withContext(Dispatchers.IO) {
                runCatching {
                    CryptoEngine(
                        CryptoStoreOpener.open(context, me),
                        transport,
                        me,
                        DeviceTrustStore(context, me),
                        HistoryExchange(FirebaseFirestore.getInstance(), me),
                        DeviceVerificationClient.over(
                            com.google.firebase.auth.FirebaseAuth.getInstance()
                        ),
                        FirebaseSignInProof(com.google.firebase.auth.FirebaseAuth.getInstance()),
                        context.getSharedPreferences("rinowa_history_sent", Context.MODE_PRIVATE),
                        context.getSharedPreferences("rinowa_room_keys", Context.MODE_PRIVATE),
                    )
                }
                    .onFailure {
                        if (it is kotlinx.coroutines.CancellationException) throw it
                        CryptoProblems.record("open", it)
                        onFailure(it::class.java.simpleName)
                    }
                    .getOrNull()
            }
    }
}
