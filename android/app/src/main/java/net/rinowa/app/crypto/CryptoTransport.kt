package net.rinowa.app.crypto

import net.rinowa.app.core.model.UserId
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.FirebaseFirestore
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.tasks.await
import org.json.JSONObject

/**
 * 相手がサーバーに置いた JSON。形は Rules でも縛りきれないので、壊れていれば「無い」とみなす。
 * 1台の壊れた鍵のために、グループの全員へ送れなくなってはいけない。
 */
// swallow-ok: 読めない鍵は、無い鍵と同じに扱う。
internal fun peerJson(text: String?): JSONObject? = runCatching { JSONObject(text.orEmpty()) }.getOrNull()

private val CLAIMABLE = Regex("signed_curve25519:[A-Za-z0-9+/=_-]+")

/** 鍵の名前として通る形か。違う形のものを1つでも混ぜると、エンジンは返事を丸ごと断る。 */
internal fun claimable(id: String): Boolean = CLAIMABLE.matches(id)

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

        val deviceKeys = parsed.optJSONObject("device_keys")
        val fallback = parsed.optJSONObject("fallback_keys")?.takeIf { it.length() > 0 }
        // 全部を1回で書く。以前は鍵1個ごとに返事を待っていて、最初の公開では50往復した。
        // 回線が悪いと20秒の上限に毎回かかり、いつまでも公開し終わらない端末になっていた。
        val batch = db.batch()
        if (deviceKeys != null || fallback != null) {
            val fields =
                mutableMapOf<String, Any>(
                    FIELD_DEVICE_ID to deviceId,
                    FIELD_UPDATED_AT to FieldValue.serverTimestamp(),
                )
            deviceKeys?.let { fields[FIELD_JSON] = it.toString() }
            fallback?.let { fields[FIELD_FALLBACK] = it.toString() }
            // fallback key だけを入れ替える回もある。merge にして、書かない項目を消さない。
            batch.set(
                cryptoDevices(me).document(deviceId),
                fields,
                com.google.firebase.firestore.SetOptions.merge(),
            )
        }

        parsed.optJSONObject("one_time_keys")?.let { keys ->
            for (keyId in keys.keys()) {
                // ドキュメント id を鍵 id にする。同じ鍵を2回公開しても1つのままで、
                // 失敗後の再送で同じ鍵が別名で2つ出回ることもない。
                batch.set(
                    oneTimeKeys(me, deviceId).document(keyId.sanitisedForFirestore()),
                    mapOf(FIELD_JSON to keys.get(keyId).toString()),
                )
            }
        }
        batch.commit().await()

        // ここの数を間違えると、エンジンが鍵を作りすぎたり足りなくなったりする。
        // 外からは見えないので、数え損ないは声に出す価値がある。
        val remaining = runCatching { countKeys(me, deviceId) }
            .onFailure {
                if (it is kotlinx.coroutines.CancellationException) throw it
                CryptoProblems.record("uploadKeys/count", it)
            }
            .getOrDefault(0)
        return JSONObject()
            .put("one_time_key_counts", JSONObject().put(SIGNED_CURVE, remaining))
            .toString()
    }

    /** サーバーにある、この端末の公開鍵の束と fallback key。無いものは null。端末内の控えでは答えない。 */
    suspend fun publishedKeys(me: UserId, deviceId: String): Pair<String?, String?> {
        val row =
            cryptoDevices(me).document(deviceId).get(com.google.firebase.firestore.Source.SERVER).await()
        return row.getString(FIELD_JSON) to row.getString(FIELD_FALLBACK)
    }

    /** null の項目には触れない。 */
    suspend fun publishDeviceKeys(me: UserId, deviceId: String, json: String?, fallback: String?) {
        cryptoDevices(me)
            .document(deviceId)
            .set(
                buildMap {
                    put(FIELD_DEVICE_ID, deviceId)
                    json?.let { put(FIELD_JSON, it) }
                    fallback?.let { put(FIELD_FALLBACK, it) }
                    put(FIELD_UPDATED_AT, FieldValue.serverTimestamp())
                },
                com.google.firebase.firestore.SetOptions.merge(),
            )
            .await()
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
    runCatching { countKeys(me, deviceId) }
        .onFailure {
            if (it is kotlinx.coroutines.CancellationException) throw it
            CryptoProblems.record("oneTimeKeyCount", it)
        }
        .getOrDefault(-1)

    /** 件数だけをサーバーに聞く。文書を読んで数えると、鍵の数だけ読み取りを使う。 */
    private suspend fun countKeys(me: UserId, deviceId: String): Int =
        oneTimeKeys(me, deviceId)
            .count()
            .get(com.google.firebase.firestore.AggregateSource.SERVER)
            .await()
            .count
            .toInt()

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

    /** [user] の端末がいま公開している身元の鍵（curve25519）。サーバーに聞く。 */
    suspend fun publishedCurves(user: UserId): Set<String> =
        cryptoDevices(user)
            .get(com.google.firebase.firestore.Source.SERVER)
            .await()
            .documents
            .mapNotNull { row ->
                peerJson(row.getString(FIELD_JSON))?.optJSONObject("keys")?.optString("curve25519:${row.id}")
            }
            .filterTo(mutableSetOf()) { it.isNotEmpty() }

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
                perDevice.put(document.id, peerJson(document.getString(FIELD_JSON)) ?: continue)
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
        net.rinowa.app.data.StartupClock.mark("CLAIM_REQUEST devices=" + request.values.sumOf { it.size })
        var taken = 0
        var failure: Throwable? = null

        for ((matrixUser, devices) in request) {
            val user = CryptoIds.userFromMatrix(matrixUser) ?: continue
            val perDevice = JSONObject()

            // 端末ごとに並べて取り、1台が詰まっても他の端末の分は進める。
            //
            // 以前は1台ずつ順に取っていて、どこかで止まると全体が20秒の上限で打ち切られ、取れた分も捨てられた。
            // 放置された端末が1台あるだけで、毎回の送信が失敗した（実機で、無料枠の上限に当たった日に起きた）。
            val answers =
                kotlinx.coroutines.coroutineScope {
                    devices.keys
                        .map { deviceId -> async { deviceId to claimOne(user, deviceId) } }
                        .awaitAll()
                }
            val reached = answers.any { it.second.getOrNull() != null }
            for ((deviceId, answer) in answers) {
                val key = answer.getOrNull()
                if (key != null) {
                    taken++
                    noSession.remove(slot(user, deviceId))
                    perDevice.put(deviceId, JSONObject().put(key.first, key.second))
                    continue
                }
                noSession.add(slot(user, deviceId))
                answer.exceptionOrNull()?.let {
                    failure = it
                    // 同じ人のほかの端末には届いているときだけ、しばらく飛ばす。1台も届いていないのに
                    // 飛ばすと、一瞬の途切れのあと10分間、その人に何も送れなくなる。
                    if (reached) claimRetryAt[slot(user, deviceId)] = System.currentTimeMillis() + CLAIM_RETRY_AFTER_MS
                }
            }
            if (perDevice.length() > 0) claimed.put(matrixUser, perDevice)
        }
        // 1つも取れず、理由が通信の失敗なら、エンジンに「無かった」と答えない。答えると、エンジンは
        // しばらくその端末を諦め、その間のメッセージは誰にも読めないものになる。
        failure?.let { if (taken == 0) throw it }

        return JSONObject().put("one_time_keys", claimed).put("failures", JSONObject()).toString()
    }

    private fun slot(user: UserId, deviceId: String) = user.value + ":" + deviceId

    /** 失敗した端末を、この時刻まで取りに行かない。毎回の送信が、同じ失敗を待たないための記録。 */
    private val claimRetryAt = java.util.concurrent.ConcurrentHashMap<String, Long>()

    /** 鍵が取れず、封筒を渡せない端末。[canReach] を参照。 */
    private val noSession: MutableSet<String> = java.util.concurrent.ConcurrentHashMap.newKeySet()

    /**
     * この端末に部屋の鍵を渡せるか。
     *
     * 渡せる端末が1台も無いまま封をすると、送れたように見えて、誰にも永久に読めないメッセージになる。
     */
    fun canReach(user: UserId, deviceId: String): Boolean = slot(user, deviceId) !in noSession

    /** 1台分を、上限の時間つきで取る。在庫も fallback key も無ければ null、取れなければ失敗。 */
    private suspend fun claimOne(user: UserId, deviceId: String): Result<Pair<String, JSONObject>?> {
        if (System.currentTimeMillis() < (claimRetryAt[slot(user, deviceId)] ?: 0L)) return Result.success(null)
        return runCatching {
            net.rinowa.app.data.StartupClock.span("CLAIM_ONE") {
                kotlinx.coroutines.withTimeout(CLAIM_DEVICE_TIMEOUT_MS) { takeOneKey(user, deviceId) }
            }
        }
            .onFailure {
                if (it is kotlinx.coroutines.CancellationException && it !is kotlinx.coroutines.TimeoutCancellationException) throw it
                net.rinowa.app.data.StartupClock.mark(
                    "CLAIM_FAIL ${it::class.java.simpleName} code=${(it as? com.google.firebase.firestore.FirebaseFirestoreException)?.code}"
                )
                CryptoProblems.record("claimKeys", it)
            }
    }

    /**
     * 鍵 id と束を返す。**その端末の**在庫が尽きていれば null。
     *
     * 端末を指定するのが要。利用者ごとの1つの束から取っていたときは、2台持ちの 相手に対して別の端末の鍵を渡していた。セッションは張れず、症状は 「ときどき届かない」だった。
     */
    private suspend fun takeOneKey(user: UserId, deviceId: String): Pair<String, JSONObject>? {
        val candidates = oneTimeKeys(user, deviceId).limit(CLAIM_CANDIDATES).get().await()
        for (candidate in candidates.documents) {
            val reference = candidate.reference
            val id = candidate.id.restoredFromFirestore()
            if (!claimable(id)) continue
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
            // 壊れた鍵は、もう消してある。次の候補へ。
            peerJson(result)?.let { return id to it }
        }
        return fallbackKey(user, deviceId)
    }

    /**
     * ワンタイム鍵が尽きたときに使う、何度でも使える鍵。消さずに読むだけ。
     *
     * ワンタイム鍵は他人が消せる（取る側が消す作りのため）。これが無いと、全部消された端末には
     * 誰も新しくセッションを張れない。こちらは端末の文書にあり、書き換えも削除も本人しかできない。
     */
    private suspend fun fallbackKey(user: UserId, deviceId: String): Pair<String, JSONObject>? {
        val keys =
            peerJson(cryptoDevices(user).document(deviceId).get().await().getString(FIELD_FALLBACK))
                ?: return null
        val id = keys.keys().asSequence().firstOrNull(::claimable) ?: return null
        return keys.optJSONObject(id)?.let { id to it }
    }

    // ---------------------------------------------------------------- to-device

    /**
     * エンジンが封をした封筒を、相手の受信箱に置く。
     *
     * 全部を1回の書き込みにまとめるので、一部の端末にだけ届くことは無い。
     *
     * **失敗は必ず投げる。** 以前は記録だけして先へ進み、エンジンには「渡した」と答えていた。エンジンは
     * 同じ鍵を二度は渡さないので、投函の一瞬に回線が切れただけで、相手はそのメッセージを永久に開けなかった。
     */
    suspend fun sendToDevice(me: UserId, eventType: String, body: String): Int {
        val parsed = JSONObject(body)
        // 形が2通りある。Matrix の /sendToDevice は {"messages": {user: {device: content}}} だが、
        // FFI は内側の map だけを渡してくる。読み違えると、宛先0件・エラー無しになる。
        val messages = parsed.optJSONObject("messages") ?: parsed
        val letters = mutableListOf<Pair<UserId, Map<String, Any>>>()
        for (matrixUser in messages.keys()) {
            val user = CryptoIds.userFromMatrix(matrixUser) ?: continue
            val perDevice = messages.optJSONObject(matrixUser) ?: continue
            for (deviceId in perDevice.keys())
                letters +=
                    user to
                        mapOf(
                            FIELD_SENDER_ID to me.value,
                            FIELD_RECIPIENT to deviceId,
                            FIELD_EVENT_TYPE to eventType,
                            FIELD_BODY to perDevice.get(deviceId).toString(),
                            FIELD_CREATED_AT to FieldValue.serverTimestamp(),
                        )
        }
        for (group in letters.chunked(400))
            db.batch()
                .apply { group.forEach { (user, fields) -> set(toDevice(user).document(), fields) } }
                .commit()
                .await()
        return letters.size
    }

    /**
     * この端末の受信箱を集める。消すのは、エンジンが取り込んだあと（[clearToDevice]）。
     *
     * 届いた順に並べる。文書の id は乱数なので、そのまま渡すと順不同になり、エンジンは飛ばした鍵を
     * 40通ぶんしか覚えられない。数日開かなかった端末は、たまった鍵の一部を永久に失っていた。
     * 件数で切るのも同じ理由でいけない。読めない封筒で埋められると、新しい鍵に届かなくなる。
     */
    suspend fun drainToDevice(
        me: UserId,
        ownCurve25519: String? = null,
        ownDeviceId: String? = null,
        /** この鍵の端末を、送り主が公開しているか。確かめられなければ null。[CryptoEngine] を参照。 */
        published: suspend (UserId, String) -> Boolean?,
    ): String {
        if (ownDeviceId == null || ownCurve25519 == null) return EMPTY_EVENTS
        val letters =
            runCatching { mailbox(me, ownDeviceId) }
                .onFailure {
                    if (it is kotlinx.coroutines.CancellationException) throw it
                    CryptoProblems.record("drainToDevice", it)
                }
                .getOrNull() ?: return EMPTY_EVENTS
        net.rinowa.app.data.StartupClock.mark("MAILBOX own=${letters.size}")

        val events = org.json.JSONArray()
        // 読んだものだけ消すために覚えておく。問い合わせ直して消すと、その間に届いて
        // まだ取り込んでいないイベントまで消えることがある。
        drained.clear()
        val present = mutableListOf<String>()
        val unreadable = mutableListOf<com.google.firebase.firestore.DocumentReference>()
        val senders = mutableMapOf<Pair<String, String>, Boolean?>()
        for (document in letters) {
            val sender = document.getString(FIELD_SENDER_ID)
            val type = document.getString(FIELD_EVENT_TYPE)
            // swallow-ok: 読めない封筒は、すぐ下で片付ける。
            val content = runCatching { JSONObject(document.getString(FIELD_BODY).orEmpty()) }.getOrNull()
            // この端末宛てなのに、この端末の鍵では開けないと分かっている封筒。残すと受信箱が詰まる。
            if (
                sender == null ||
                    type != "m.room.encrypted" ||
                    content?.optJSONObject("ciphertext")?.has(ownCurve25519) != true
            ) {
                unreadable += document.reference
                continue
            }
            val from = sender to content.optString("sender_key")
            if (from !in senders) senders[from] = published(UserId(sender), from.second)
            // null は、通信が切れて確かめられなかったとき。捨てずに残し、次の回に見直す。
            val genuine = senders[from] ?: continue
            if (!genuine) {
                unreadable += document.reference
                continue
            }
            // 封筒を送ってきた相手とは、もうやり取りできる。
            noSession.removeAll { it.startsWith("$sender:") }
            drained += document.reference
            present += document.id
            events.put(
                JSONObject()
                    .put("sender", CryptoIds.matrixUser(UserId(sender)))
                    .put("type", type)
                    .put("content", content)
            )
        }
        delete(unreadable)
        // エンジンが取り込んだあと、どれを消してよいか。
        //
        // 初めて見たイベントは、その後どうなろうと残す。取り込みと削除の間に
        // プロセスが死ぬと部屋の鍵ごと消え、開くはずだったメッセージが永久に読めなくなった。
        deletable = ledger?.sift(present)?.deletable ?: emptySet()
        return JSONObject().put("events", events).toString()
    }

    /** 受信箱のうち、この端末宛てを全部、届いた順に。 */
    private suspend fun mailbox(
        me: UserId,
        deviceId: String,
    ): List<com.google.firebase.firestore.DocumentSnapshot> {
        val mine =
            toDevice(me)
                .whereEqualTo(FIELD_RECIPIENT, deviceId)
                .orderBy(com.google.firebase.firestore.FieldPath.documentId())
                .limit(MAILBOX_PAGE)
        val rows = mutableListOf<com.google.firebase.firestore.DocumentSnapshot>()
        do {
            // 明示的にサーバーから。このコレクションを一度も見ていないローカル
            // キャッシュは「空」と答え、それは「鍵が送られていない」と同じに見える。
            val page =
                (rows.lastOrNull()?.let(mine::startAfter) ?: mine)
                    .get(com.google.firebase.firestore.Source.SERVER)
                    .await()
                    .documents
            rows += page
        } while (page.size.toLong() == MAILBOX_PAGE && rows.size < MAILBOX_LIMIT)
        return inArrivalOrder(rows) { it.getTimestamp(FIELD_CREATED_AT)?.let { at -> at.seconds to at.nanoseconds } }
    }

    private suspend fun delete(letters: List<com.google.firebase.firestore.DocumentReference>) {
        for (group in letters.chunked(400)) {
            // swallow-ok: 削除が失敗しても残るだけで、次の回にまた消す。失うよりはるかによい。
            runCatching { db.batch().apply { group.forEach { delete(it) } }.commit().await() }
                .onFailure { if (it is kotlinx.coroutines.CancellationException) throw it }
        }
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
        delete(taken)
    }

    /** [users] が公開している端末の一覧を見張る。変わるたびに、利用者と端末 id の組を渡す。 */
    fun watchDevices(
        user: UserId,
        changed: (Set<String>, fromCache: Boolean) -> Unit,
        failed: () -> Unit,
    ): AutoCloseable {
        val registration =
            cryptoDevices(user).addSnapshotListener(com.google.firebase.firestore.MetadataChanges.INCLUDE) {
                snapshot,
                error ->
                if (error != null) {
                    CryptoProblems.record("devices/listener", error)
                    failed()
                } else if (snapshot != null)
                    changed(
                        snapshot.documents.filter { it.getString(FIELD_JSON) != null }.map { it.id }.toSet(),
                        snapshot.metadata.isFromCache,
                    )
            }
        return AutoCloseable { registration.remove() }
    }

    companion object {
        const val USERS = "users"
        const val CRYPTO_DEVICES = "cryptoDevices"

        private const val MAILBOX_PAGE = 500L

        /** 期待値ではなく上限。ここまでたまるのは何かがおかしいとき。 */
        private const val MAILBOX_LIMIT = 20_000

        /** 相手の鍵の一覧を待つ上限。これを過ぎたら、手元の控えで送る。 */
        private const val KEY_LIST_WAIT_MS = 3_000L
        const val ONE_TIME_KEYS = "oneTimeKeys"
        const val TO_DEVICE = "toDevice"

        const val FIELD_DEVICE_ID = "deviceId"
        const val FIELD_JSON = "json"
        const val FIELD_FALLBACK = "fallback"
        const val FIELD_UPDATED_AT = "updatedAt"
        const val FIELD_SENDER_ID = "senderId"
        const val FIELD_RECIPIENT = "recipientDeviceId"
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

/** サーバーが受け取った時刻の順。同じ時刻のものは、もとの並びのまま。時刻の無いものは最後。 */
internal fun <T> inArrivalOrder(rows: List<T>, at: (T) -> Pair<Long, Int>?): List<T> =
    rows.sortedWith(
        compareBy({ at(it)?.first ?: Long.MAX_VALUE }, { at(it)?.second ?: 0 })
    )

/**
 * 鍵 id には `/` が入るが、Firestore のドキュメント id では使えない。
 *
 * base64 に現れない文字と入れ替える。可逆で、別々の鍵 id が同じドキュメントに 衝突することもない。
 */
private fun String.sanitisedForFirestore(): String = replace('/', '~')

private fun String.restoredFromFirestore(): String = replace('~', '/')
