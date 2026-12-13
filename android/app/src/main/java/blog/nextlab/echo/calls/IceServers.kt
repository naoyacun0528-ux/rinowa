package blog.nextlab.echo.calls

import com.google.firebase.auth.FirebaseAuth
import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import org.json.JSONObject
import org.webrtc.PeerConnection

/**
 * 2台の端末の間の経路を、どこに尋ねるか。
 *
 * 埋め込まず取りに行くのは、**TURN の資格情報が短命でなければならない**から。 APK に焼いた中継のパスワードは数分で抜き出せて、そのあと中継は他人の帯域になる。 標準のやり方は
 * `<期限>:<uid>` を利用者名にし、その HMAC をパスワードにするもので、 秘密鍵を持つサーバーが要る。それが `server/ice.php` で、窓口の形も トークン検証も
 * `push.php` と同じ。
 *
 * もう1つの理由も同じくらい重い。**TURN の提供元は変わる。** 埋め込んでいると 変更のたびにアプリのリリースが要り、半分の端末が古い一覧のまま動く時間ができる。 取りに行く形なら PHP
 * を1つ直すだけで、各端末は次の通話から拾う。
 *
 * 取得に失敗したら公開の STUN に落とす。同じ Wi-Fi にいる2台にはそれで足りるし、 通話が試されるのはたいていその状況。設定の窓口が一瞬届かなかったせいで通話が
 * 始まらないより、中継なしでも繋がるほうがよい。
 */
object IceServers {

    private const val ENDPOINT = "https://echo.nextlab.blog/ice.php"

    /** 同じ回線なら足りる。別のキャリア同士では絶対に足りない。 */
    private val stunOnly: List<PeerConnection.IceServer> =
        listOf(
            PeerConnection.IceServer.builder("stun:stun.l.google.com:19302").createIceServer(),
            PeerConnection.IceServer.builder("stun:stun1.l.google.com:19302").createIceServer(),
        )

    data class Lease(
        val servers: List<PeerConnection.IceServer>,
        val expiresAtMs: Long,
        val refreshAtMs: Long,
    ) {
        fun renewAfterMs(): Long =
            (refreshAtMs - android.os.SystemClock.elapsedRealtime()).coerceAtLeast(1_000)
    }

    private var cached: Lease? = null
    private val gate = kotlinx.coroutines.sync.Mutex()

    /** 取得に失敗すると入る。通話画面が、中継が無い理由を出せるように。 */
    var lastError: String? = null
        private set

    suspend fun current(): List<PeerConnection.IceServer> = lease().servers

    suspend fun lease(force: Boolean = false): Lease = gate.withLock {
        val now = android.os.SystemClock.elapsedRealtime()
        cached?.let { if (!force && now < it.refreshAtMs) return@withLock it }

        val fetched = runCatching {
            fetch()
        }
            .getOrElse {
                if (it is kotlinx.coroutines.CancellationException) throw it
                lastError = "中継サーバーの取得に失敗しました"
                null
            }

        if (fetched != null && fetched.servers.isNotEmpty()) {
            lastError = null
            cached = fetched
            fetched
        } else {
            // 更新が一時的に失敗しても、期限内の中継はそのまま使う。
            cached?.takeIf { it.expiresAtMs > now }?.copy(refreshAtMs = now + 15_000)
                ?: Lease(stunOnly, now + 30_000, now + 15_000)
        }
    }

    /** 一覧に STUN だけでなく本当に中継が入っていれば true。 */
    fun hasRelay(servers: List<PeerConnection.IceServer>): Boolean = servers.any { server ->
        server.urls.any { it.startsWith("turn:") || it.startsWith("turns:") }
    }

    private suspend fun fetch(): Lease =
        withContext(Dispatchers.IO) {
            val began = android.os.SystemClock.elapsedRealtime()
            val user = FirebaseAuth.getInstance().currentUser ?: error("not signed in")
            val token = user.getIdToken(false).await().token ?: error("no id token")

            val connection =
                (URL(ENDPOINT).openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    setRequestProperty("Authorization", "Bearer $token")
                    setRequestProperty("Content-Type", "application/json")
                    doOutput = true
                    connectTimeout = 8000
                    readTimeout = 8000
                }
            val payload =
                try {
                    connection.outputStream.use { it.write("{}".toByteArray()) }
                    val status = connection.responseCode
                    check(status in 200..299) { "ice.php returned $status" }
                    connection.inputStream.bufferedReader().use { it.readText() }
                } finally {
                    connection.disconnect()
                }
            val json = JSONObject(payload)
            val array = json.getJSONArray("iceServers")
            val servers = buildList {
                for (i in 0 until array.length()) {
                    val entry = array.getJSONObject(i)
                    val urls =
                        entry.getJSONArray("urls").let { list ->
                            List(list.length()) { index -> list.getString(index) }
                        }
                    val builder = PeerConnection.IceServer.builder(urls)
                    entry
                        .optString("username")
                        .takeIf { it.isNotEmpty() }
                        ?.let(builder::setUsername)
                    entry
                        .optString("credential")
                        .takeIf { it.isNotEmpty() }
                        ?.let(builder::setPassword)
                    add(builder.createIceServer())
                }
            }
            val seconds =
                if (json.has("expiresIn")) json.getLong("expiresIn")
                else json.optLong("expiresAt") - System.currentTimeMillis() / 1000
            check(seconds in 1..172800) { "invalid TURN expiry" }
            val duration = seconds * 1000
            Lease(servers, began + duration, began + duration - minOf(120_000, duration / 3))
        }
}
