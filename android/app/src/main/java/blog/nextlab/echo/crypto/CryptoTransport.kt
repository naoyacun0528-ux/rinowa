package blog.nextlab.echo.crypto

import blog.nextlab.echo.core.model.UserId
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.FirebaseFirestore
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.tasks.await
import org.json.JSONObject

/**
 * 鍵の郵便。
 *
 * 暗号エンジンは通信手段を持たない状態機械で、「これを送って、返事を教えろ」としか言わない。 どこへ送るかを決めるのはこのクラスだけ。暗号処理は一切せず、firestore.rules に
 * 書かれた規則に従う以上の判断もしない。
 *
 * 鍵の束（bundle）は JSON のまま保存してそのまま返す。束には**署名**が付いていて、 署名は正確なバイト列にかかる。Firestore の項目に分解して組み直すと（順序が変わる、
 * 空白が消える）別のバイト列になり、相手には「形式が変」ではなく**署名が検証できない** と見える。それは成りすましと区別が付かない。ここでの Firestore は封筒であって
 * スキーマではない。
 *
 * 返事の形は Matrix のホームサーバーに合わせる。他人の仕様で固定されているのが利点で、 ここに設計の余地は無い＝プロトコルを発明する機会も無い。翻訳係が意訳を始めたらバグ。
 */
class CryptoTransport(
    private val db: FirebaseFirestore,
    /**
     * どの受信箱イベントが1回通過済みか。[ToDeviceLedger] を参照。
     *
     * 保存先の無いビルドでは null になり、その場合は何も消さない。少し場所を使うだけで 失うものは無く、この取引ではそちらが正しい向き。
     */
    private val ledger: ToDeviceLedger? = null,
    /**
     * 古い形式の封筒（宛先の端末が書いていないもの）をどこまで見たか。[LegacyMailboxProgress] を参照。
     *
     * 無ければ、古い形式の封筒は読まない。
     */
    private val legacyProgress: LegacyMailboxProgress? = null,
) {

    /** 直前の [drainToDevice] が実際に読んだもの。[clearToDevice] を参照。 */
    private val drained = mutableListOf<com.google.firebase.firestore.DocumentReference>()

    /** [drained] のうち、前の回でも見たもの。消すのはこれだけ。 */
    private var deletable: Set<String> = emptySet()

    private fun cryptoDevices(user: UserId) =
        db.collection(USERS).document(user.value).collection(CRYPTO_DEVICES)

    private fun oneTimeKeys(user: UserId, deviceId: String) =
        cryptoDevices(user).document(deviceId).collection(ONE_TIME_KEYS)

    private fun toDevice(user: UserId) =
        db.collection(USERS).document(user.value).collection(TO_DEVICE)

    // ---------------------------------------------------------------- 鍵の公開

    /**
     * この端末の識別鍵とワンタイム鍵を公開する。
     *
     * エンジンは両方入った1つの塊で渡してくる。ここで分けるのは寿命が違うから （識別鍵は置き換わり、ワンタイム鍵は取った者が1回で消す）。
     *
     * 返すのはエンジンが期待する返事＝未使用の残数。これで作り足す時期を決めている。
     */
    suspend fun uploadKeys(me: UserId, deviceId: String, body: String): String {
        val parsed = JSONObject(body)

        parsed.optJSONObject("device_keys")?.let { deviceKeys ->
            cryptoDevices(me)
                .document(deviceId)
                .set(
                    mapOf(
                        FIELD_DEVICE_ID to deviceId,
                        FIELD_JSON to deviceKeys.toString(),
                        FIELD_UPDATED_AT to FieldValue.serverTimestamp(),
                    )
                )
                .await()
        }

        parsed.optJSONObject("one_time_keys")?.let { keys ->
            for (keyId in keys.keys()) {
                // ドキュメント id を鍵 id にする。同じ鍵を2回公開しても1つのままで、
                // 失敗後の再送で同じ鍵が別名で2つ出回ることもない。
                oneTimeKeys(me, deviceId)
                    .document(keyId.sanitisedForFirestore())
                    .set(mapOf(FIELD_JSON to keys.get(keyId).toString()))
                    .await()
            }
        }

        // ここの数を間違えると、エンジンが鍵を作りすぎたり足りなくなったりする。
        // 外からは見えないので、数え損ないは声に出す価値がある。
        val remaining = runCatching {
            oneTimeKeys(me, deviceId).get().await().size()
        }
            .onFailure {
                if (it is kotlinx.coroutines.CancellationException) throw it
                CryptoProblems.record("uploadKeys/count", it)
            }
            .getOrDefault(0)
        return JSONObject()
            .put("one_time_key_counts", JSONObject().put(SIGNED_CURVE, remaining))
            .toString()
    }

    /**
     * この端末のワンタイム鍵の在庫。
     *
     * エンジンは**サーバーに何個あるか**を自分では知らない。教えないかぎり、最後に 公開したときの記憶を持ち続ける。0.19.0 で鍵の置き場所を端末ごとに移したとき、
     * 移行前からある端末はこの記憶のせいで新しい場所へ公開し直さず、**在庫0のまま 誰からもセッションを張れない端末**になった。送れるのに、受け取れない。
     *
     * どこにも失敗が出ないのが厄介なところで、症状は相手側の「まだ開けません」だけ。
     */
    suspend fun oneTimeKeyCount(me: UserId, deviceId: String): Int =
    // swallow-ok: 数えられなければ「分からない」。呼び元は分からない回を飛ばす。
    // 適当な数を渡すと、エンジンは要らない鍵を作るか、作るべきときに作らない。
    runCatching {
        oneTimeKeys(me, deviceId).get().await().size()
    }
        .onFailure {
            if (it is kotlinx.coroutines.CancellationException) throw it
            CryptoProblems.record("oneTimeKeyCount", it)
        }
        .getOrDefault(-1)

    // ---------------------------------------------------------------- 鍵の問い合わせ

    /**
     * 相手の端末の鍵の一覧。手元に控えがあれば、サーバーの返事を最大3秒だけ待ち、間に合わなければ控えで進める。
     * 通信が悪いときに、送信が鍵の一覧の取得で止まらないように。控えが無いとき（初めての相手）は、返事を待つ。
     */
    private suspend fun devicesWithin(user: UserId): com.google.firebase.firestore.QuerySnapshot {
        val collection = cryptoDevices(user)
        val cached =
            runCatching { collection.get(com.google.firebase.firestore.Source.CACHE).await() }
                // swallow-ok: 控えが無いのは普通のこと。下でサーバーの返事を待つ。
                .getOrNull()
                ?.takeIf { !it.isEmpty }
        if (cached == null) return collection.get().await()
        val fresh =
            kotlinx.coroutines.withTimeoutOrNull(KEY_LIST_WAIT_MS) {
                runCatching { collection.get(com.google.firebase.firestore.Source.SERVER).await() }
                    // swallow-ok: 取れなければ控えで進める。
                    .getOrNull()
            }
        return fresh ?: cached
    }

    /** 指定した人たちが公開しているものを、エンジンが期待する形で返す。 */
    suspend fun queryKeys(users: List<String>): String {
        val deviceKeys = JSONObject()
        for (matrixUser in users) {
            val user = CryptoIds.userFromMatrix(matrixUser) ?: continue
            val perDevice = JSONObject()
            // ここで誰かを飛ばすと、その人宛には誰も暗号化できず、メッセージが単に
            // 届かなくなる。黙って起きてはいけない。
            val snapshot =
                runCatching { devicesWithin(user) }
                    .onFailure {
                        if (it is kotlinx.coroutines.CancellationException) throw it
                        CryptoProblems.record("queryKeys", it)
                    }
                    .getOrNull() ?: continue
            for (document in snapshot.documents) {
                val json = document.getString(FIELD_JSON) ?: continue
                perDevice.put(document.id, JSONObject(json))
            }
            if (perDevice.length() > 0) deviceKeys.put(matrixUser, perDevice)
        }
        return JSONObject()
            .put("device_keys", deviceKeys)
            // 空でも必ず入れる。エンジンはこのキーを読むので、無いと「失敗ゼロ」と
            // 「項目が無い」が区別できない。
            .put("failures", JSONObject())
            .toString()
    }

    // ---------------------------------------------------------------- 鍵の取得

    /**
     * 端末ごとにワンタイム鍵を1つ取り、取ったものを消す。
     *
     * トランザクションは必須。読んでから消す2段階にすると、2人が同じ鍵を読んでから どちらかが消すことになり、**同じ鍵素材で2つのセッションが始まる**。それは
     * 前方秘匿性が防ぐためにある事故そのもの。
     *
     * 仲裁するサーバーが無いので、原子性は Firestore から借りる。無しでやると、 問題になる日まではずっと動いているように見える。
     */
    suspend fun claimKeys(request: Map<String, Map<String, String>>): String {
        val claimed = JSONObject()
        blog.nextlab.echo.data.StartupClock.mark("CLAIM_REQUEST devices=" + request.values.sumOf { it.size })

        for ((matrixUser, devices) in request) {
            val user = CryptoIds.userFromMatrix(matrixUser) ?: continue
            val perDevice = JSONObject()

            // 端末ごとに並べて取り、1台が詰まっても他の端末の分は進める。
            //
            // 以前は1台ずつ順に取っていて、どこかで止まると全体が20秒の上限で打ち切られ、取れた分も捨てられた。
            // 放置された端末が1台あるだけで、毎回の送信が失敗した（実機で、無料枠の上限に当たった日に起きた）。
            val taken =
                kotlinx.coroutines.coroutineScope {
                    devices.keys
                        .map { deviceId ->
                            async {
                                deviceId to claimOne(user, deviceId)
                            }
                        }
                        .awaitAll()
                }
            for ((deviceId, key) in taken) {
                if (key == null) continue
                perDevice.put(deviceId, JSONObject().put(key.first, JSONObject(key.second)))
            }
            if (perDevice.length() > 0) claimed.put(matrixUser, perDevice)
        }

        return JSONObject().put("one_time_keys", claimed).put("failures", JSONObject()).toString()
    }

    /** 失敗した端末を、この時刻まで取りに行かない。毎回の送信が、同じ失敗を待たないための記録。 */
    private val claimRetryAt = java.util.concurrent.ConcurrentHashMap<String, Long>()

    /**
     * 1台分を、上限の時間つきで取る。取れなければ null（在庫切れも、失敗も、待ちすぎも）。
     *
     * 在庫切れは普通のことなのでそのまま null。失敗や待ちすぎのときは、しばらくその端末を飛ばす。
     * 飛ばした端末とはセッションが張れないが、その端末は今も使われているとは限らず、使われていれば次の機会に取り直す。
     */
    private suspend fun claimOne(user: UserId, deviceId: String): Pair<String, String>? {
        val now = System.currentTimeMillis()
        if (now < (claimRetryAt[deviceId] ?: 0L)) return null
        val key =
            runCatching {
                blog.nextlab.echo.data.StartupClock.span("CLAIM_ONE") {
                    kotlinx.coroutines.withTimeout(CLAIM_DEVICE_TIMEOUT_MS) { takeOneKey(user, deviceId) }
                }
            }
                .onFailure {
                    if (it is kotlinx.coroutines.CancellationException && it !is kotlinx.coroutines.TimeoutCancellationException) throw it
                    claimRetryAt[deviceId] = now + CLAIM_RETRY_AFTER_MS
                    blog.nextlab.echo.data.StartupClock.mark(
                        "CLAIM_FAIL ${it::class.java.simpleName} code=${(it as? com.google.firebase.firestore.FirebaseFirestoreException)?.code}"
                    )
                    CryptoProblems.record("claimKeys", it)
                }
                .getOrNull()
        return key
    }

    /**
     * 鍵 id と束を返す。**その端末の**在庫が尽きていれば null。
     *
     * 端末を指定するのが要。利用者ごとの1つの束から取っていたときは、2台持ちの 相手に対して別の端末の鍵を渡していた。セッションは張れず、症状は 「ときどき届かない」だった。
     */
    private suspend fun takeOneKey(user: UserId, deviceId: String): Pair<String, String>? {
        val candidates = oneTimeKeys(user, deviceId).limit(CLAIM_CANDIDATES).get().await()
        for (candidate in candidates.documents) {
            val reference = candidate.reference
            val result = runCatching {
                // 試行は2回まで。標準の5回だと、サーバーが断り続けるとき（無料枠の上限など）に何秒も待つ。
                db.runTransaction(
                        com.google.firebase.firestore.TransactionOptions.Builder().setMaxAttempts(CLAIM_TXN_ATTEMPTS).build()
                    ) { transaction ->
                        val fresh = transaction.get(reference)
                        // 一覧を取ってからここまでの間に誰かが取った。エラーではなく、
                        // 競合した鍵の見え方。次の候補を試す。
                        if (!fresh.exists()) return@runTransaction null
                        val json = fresh.getString(FIELD_JSON) ?: return@runTransaction null
                        transaction.delete(reference)
                        json
                    }
                    .await()
            }
                // 競合はトランザクション内で null になり、これは正常。例外は別で、
                // その端末とセッションが張れない＝メッセージが届かないということ。
                .onFailure {
                    if (it is kotlinx.coroutines.CancellationException) throw it
                    CryptoProblems.record("claimKeys/transaction", it)
                    // 同じ端末の次の候補も同じ理由で失敗する。ここで諦めて、呼び出し側に記録させる。
                    throw it
                }
                .getOrNull()
            if (result != null) return candidate.id.restoredFromFirestore() to result
        }
        return null
    }

    // ---------------------------------------------------------------- to-device

    /**
     * エンジンが封をした封筒を、相手の受信箱に置く。
     *
     * 本文は複数人宛でまとめて来るが Firestore にその概念は無いので、1通ずつ配る。 ここにあるコードは、運んでいるものを読めない。
     */
    suspend fun sendToDevice(me: UserId, eventType: String, body: String): Int {
        val parsed = JSONObject(body)
        // 形が2通りあり、こちらが想定していたのは片方だけだった。
        //
        // Matrix の /sendToDevice は {"messages": {user: {device: content}}} を取り、
        // それを前提に解いていた。FFI は内側の map だけを渡してくる。読み違えると
        // 宛先0件・エラー無しで、部屋の鍵が誰にも届かない。いまは両方を受け、
        // どちらだったかを推測ではなくログに残す。
        val messages = parsed.optJSONObject("messages") ?: parsed
        android.util.Log.i(
            "Rinowa/crypto",
            "toDevice wrapped=" +
                parsed.has("messages") +
                " to=" +
                messages.keys().asSequence().joinToString(","),
        )
        var sent = 0

        for (matrixUser in messages.keys()) {
            val user = CryptoIds.userFromMatrix(matrixUser) ?: continue
            val perDevice = messages.optJSONObject(matrixUser) ?: continue
            for (deviceId in perDevice.keys()) {
                val payload = perDevice.get(deviceId).toString()
                runCatching {
                    toDevice(user)
                        .add(
                            mapOf(
                                FIELD_SENDER_ID to me.value,
                                "recipientDeviceId" to deviceId,
                                FIELD_EVENT_TYPE to eventType,
                                FIELD_BODY to payload,
                                FIELD_CREATED_AT to FieldValue.serverTimestamp(),
                            )
                        )
                        .await()
                }
                    // 部屋の鍵の投函に失敗すると、相手はそのメッセージを永久に開けない。
                    // それ以外はどこもおかしく見えない。
                    .onFailure {
                        if (it is kotlinx.coroutines.CancellationException) throw it
                        CryptoProblems.record("sendToDevice", it)
                    }
                    .onSuccess { reference ->
                        sent++
                        // サーバーから読み直す。
                        //
                        // 「書き込みは成功した」と「受信箱が空に見える」は、こちら側から
                        // 区別できなかった。その曖昧さがこの機能をずっと止めていた。
                        // 送信者は自分が書いたものだけ読める（firestore.rules）。
                        val present = runCatching {
                            reference
                                .get(com.google.firebase.firestore.Source.SERVER)
                                .await()
                                .exists()
                        }
                            .onFailure {
                                if (it is kotlinx.coroutines.CancellationException) throw it
                                CryptoProblems.record("sendToDevice/readback", it)
                            }
                            .getOrDefault(false)
                        android.util.Log.i(
                            "Rinowa/crypto",
                            "toDevice readback id=" + reference.id + " present=" + present,
                        )
                    }
            }
        }
        return sent
    }

    /**
     * この端末の受信箱を集めて空にする。
     *
     * 読んだ**あと**に消す。エンジンが取り込む前に消えたメッセージは、どこにも存在 しない部屋の鍵になり、それで開くはずだったメッセージは永久に読めない。
     * 同じものを2回読むのは取り返せるが、1回失うのは取り返せない。
     */
    suspend fun drainToDevice(
        me: UserId,
        ownCurve25519: String? = null,
        ownDeviceId: String? = null,
    ): String {
        val snapshot =
            runCatching {
                // 明示的にサーバーから。このコレクションを一度も見ていないローカル
                // キャッシュは「空」と答え、それは「鍵が送られていない」と同じに見える。
                val source = com.google.firebase.firestore.Source.SERVER
                val own =
                    ownDeviceId
                        ?.let {
                            toDevice(me)
                                .whereEqualTo("recipientDeviceId", it)
                                .limit(500)
                                .get(source)
                                .await()
                                .documents
                        }
                        .orEmpty()
                // 古い形式の封筒は、少しずつ・間を空けて読む。
                //
                // 以前は、起動のたびに受信箱の先頭から500件を読み直し、もう一度500件を読んでいた。受信箱には、放置された端末宛ての
                // 封筒が溜まっていて（実機で1700件以上）、1件が大きく、読むたびに端末内の保存への書き込みと走査で、
                // Firestore の作業用スレッドを数秒〜十数秒ふさいだ。最初の送信の確認が遅れていた主な原因。
                // 新しい形式の封筒は宛先の端末が付いているので、上の問い合わせで確実に取れる。
                val progress = legacyProgress
                val now = System.currentTimeMillis()
                val due = progress != null && now - progress.lastScanAt(me.value) >= LEGACY_SCAN_INTERVAL_MS
                val page =
                    if (!due) emptyList()
                    else {
                        val legacy =
                            toDevice(me).orderBy(com.google.firebase.firestore.FieldPath.documentId())
                        (progress!!.cursor(me.value)?.let { legacy.startAfter(it) } ?: legacy)
                            .limit(LEGACY_PAGE.toLong())
                            .get(source)
                            .await()
                            .documents
                            .also {
                                // 最後まで読んだら、次は先頭から。
                                progress.save(me.value, now, it.lastOrNull()?.id.takeIf { _ -> it.size == LEGACY_PAGE })
                            }
                    }
                blog.nextlab.echo.data.StartupClock.mark("MAILBOX own=${own.size} legacyPage=${page.size}")
                (own + page).distinctBy { it.id }
            }
                .onFailure {
                    if (it is kotlinx.coroutines.CancellationException) throw it
                    CryptoProblems.record("drainToDevice", it)
                }
                .getOrNull() ?: return EMPTY_EVENTS

        android.util.Log.i("Rinowa/crypto", "mailbox docs=" + snapshot.size)
        val events = org.json.JSONArray()
        // 読んだものだけ消すために覚えておく。問い合わせ直して消すと、その間に届いて
        // まだ取り込んでいないイベントまで消えることがある。
        drained.clear()
        val present = mutableListOf<String>()
        for (document in snapshot) {
            val sender = document.getString(FIELD_SENDER_ID) ?: continue
            val body = document.getString(FIELD_BODY) ?: continue
            val type = document.getString(FIELD_EVENT_TYPE) ?: continue
            val content =
                runCatching { JSONObject(body) }
                    .onFailure {
                        if (it is kotlinx.coroutines.CancellationException) throw it
                        CryptoProblems.record("drainToDevice/parse", it)
                    }
                    .getOrNull() ?: continue
            // 受け箱は人ごと、Olm の封筒は端末ごと。
            // 別の端末宛ての鍵の封筒は消さない。
            if (
                document.getString("recipientDeviceId")?.let {
                    ownDeviceId != null && it != ownDeviceId
                } == true ||
                    ownCurve25519 == null ||
                    type != "m.room.encrypted" ||
                    content.optJSONObject("ciphertext")?.has(ownCurve25519) != true
            )
                continue
            drained += document.reference
            present += document.id
            events.put(
                JSONObject()
                    .put("sender", CryptoIds.matrixUser(UserId(sender)))
                    .put("type", type)
                    .put("content", content)
            )
        }
        // エンジンが取り込んだあと、どれを消してよいか。
        //
        // 初めて見たイベントは、その後どうなろうと残す。取り込みと削除の間に
        // プロセスが死ぬと部屋の鍵ごと消え、開くはずだったメッセージが永久に読めなくなった。
        deletable = ledger?.sift(present)?.deletable ?: emptySet()
        if (present.isNotEmpty()) {
            android.util.Log.i(
                "Rinowa/crypto",
                "mailbox held=" + (present.size - deletable.size) + " deletable=" + deletable.size,
            )
        }

        return JSONObject().put("events", events).toString()
    }

    /**
     * 直前の drain が読んだもののうち、**前の回にも見ていたもの**だけを消す。
     *
     * ここで避けている失敗は2つあり、どちらもメッセージを永久に失う。
     *
     * 最初の版は問い合わせ直して見つかったものを消したので、drain と clear の間に 届いたものが取り込まれずに消えた。次の版は取り込んだものだけを消したが、
     * その間にプロセスが消えると同じことになり（ネイティブのクラッシュで実際に起きた）、 結果はどちらも「どこにも無い部屋の鍵」と「二度と開けないメッセージ」。
     *
     * なので2回見るまで消さない。[ToDeviceLedger] を参照。
     */
    suspend fun clearToDevice(me: UserId) {
        val removable = deletable
        val taken = drained.toList().filter { removable.contains(it.id) }
        drained.clear()
        deletable = emptySet()
        for (group in taken.chunked(400)) {
            // swallow-ok: エンジンはもうこのイベントを持っている。削除が失敗しても
            // 残るだけで、エンジンは無視する。失うよりはるかによい。
            runCatching { db.batch().apply { group.forEach { delete(it) } }.commit().await() }
        }
    }

    companion object {
        const val USERS = "users"
        const val CRYPTO_DEVICES = "cryptoDevices"

        /** 古い形式の封筒を読む間隔と、1回に読む件数。 */
        private const val LEGACY_SCAN_INTERVAL_MS = 6 * 3600_000L
        private const val LEGACY_PAGE = 100

        /** 相手の鍵の一覧を待つ上限。これを過ぎたら、手元の控えで送る。 */
        private const val KEY_LIST_WAIT_MS = 3_000L
        const val ONE_TIME_KEYS = "oneTimeKeys"
        const val TO_DEVICE = "toDevice"

        const val FIELD_DEVICE_ID = "deviceId"
        const val FIELD_JSON = "json"
        const val FIELD_UPDATED_AT = "updatedAt"
        const val FIELD_SENDER_ID = "senderId"
        const val FIELD_EVENT_TYPE = "eventType"
        const val FIELD_BODY = "body"
        const val FIELD_CREATED_AT = "createdAt"

        const val SIGNED_CURVE = "signed_curve25519"
        const val EMPTY_EVENTS = """{"events":[]}"""

        /** 1つでは足りない。競合した鍵で試行が終わらないように。 */
        const val CLAIM_CANDIDATES = 5L

        /** 端末1台分の鍵の取得に待つ上限と、失敗した端末をもう一度試すまでの間。 */
        private const val CLAIM_DEVICE_TIMEOUT_MS = 6_000L
        private const val CLAIM_RETRY_AFTER_MS = 10 * 60_000L
        private const val CLAIM_TXN_ATTEMPTS = 2
    }
}

/**
 * 鍵 id には `/` が入るが、Firestore のドキュメント id では使えない。
 *
 * base64 に現れない文字と入れ替える。可逆で、別々の鍵 id が同じドキュメントに 衝突することもない。
 */
private fun String.sanitisedForFirestore(): String = replace('/', '~')

private fun String.restoredFromFirestore(): String = replace('~', '/')
