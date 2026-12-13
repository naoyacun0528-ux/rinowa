package blog.nextlab.echo.crypto

import android.content.Context
import android.os.Build
import blog.nextlab.echo.core.model.UserId
import blog.nextlab.echo.data.AccountRetirement
import blog.nextlab.echo.security.MediaAttestation
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.firestore.FirebaseFirestore
import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import org.json.JSONObject

/** この端末がメールのコードで確認済みか。 */
enum class DeviceTrust {
    Checking,
    Trusted,
    Needed,
    Failed,
}

/**
 * 確認済みと分かった端末を、この端末に覚えておく。次の起動からはサーバーに聞かない。
 *
 * 公開鍵まで含めて覚える。同じ端末IDでも鍵が変われば、確認し直す。
 */
internal class DeviceTrustStore(context: Context, private val owner: UserId) {
    private val retirement = AccountRetirement(context)
    // rename-ok: 0.23.3で新設した記録で、旧名の保存先はない。
    private val prefs = context.getSharedPreferences("rinowa_device_trust", Context.MODE_PRIVATE)

    private fun key(device: String, curve: String) = "${owner.value}:$device:$curve"

    fun trusted(device: String, curve: String) = prefs.getBoolean(key(device, curve), false)

    fun remember(device: String, curve: String) {
        retirement.writeIfActive(owner) {
            check(prefs.edit().putBoolean(key(device, curve), true).commit())
        }
    }

    /** 別の端末から取り消されたとき。次の起動からはサーバーに聞き直し、メールの確認に戻る。 */
    fun forget(device: String, curve: String) {
        check(prefs.edit().remove(key(device, curve)).commit())
    }
}

/** 確認済みの端末。公開鍵は含まない。[current] はこの端末自身。 */
data class TrustedDevice(
    val device: String,
    val label: String,
    val platform: String,
    val verifiedAt: String,
    val current: Boolean,
)

/**
 * 別の端末から取り消されるまで待つ。
 *
 * 記録（users/{uid}/trustedDevices/{端末ID}）はサーバーしか書けないので、失効の印が付いたことは信用してよい。
 */
internal object DeviceRevocation {
    suspend fun await(firestore: FirebaseFirestore, owner: UserId, device: String) {
        callbackFlow {
                val registration =
                    firestore
                        .collection("users")
                        .document(owner.value)
                        .collection("trustedDevices")
                        .document(device)
                        .addSnapshotListener { snapshot, error ->
                            // 読めなくなったら（ログアウトなど）見張りは終わる。取り消しとは扱わない。
                            if (error != null) CryptoProblems.record("device/revocation", error)
                            else trySend(snapshot?.getBoolean("revoked") == true)
                        }
                awaitClose { registration.remove() }
            }
            .first { it }
    }
}

enum class CodeFailure {
    Wrong,
    Expired,
    Locked,
    None,
}

sealed interface CodeCheck {
    data object Verified : CodeCheck

    data class Rejected(val reason: CodeFailure) : CodeCheck
}

/** サーバーが断った。retryAfter は待つ秒数で、無ければ 0。 */
class DeviceVerificationException(val status: Int, val retryAfter: Int = 0) :
    Exception("device-verification:$status")

/**
 * 新しい端末をメールのコードで確認する、サーバーとの通信。
 *
 * 送るのは端末IDと公開鍵、本人が打ったコードだけ。会話の中身も暗号鍵も載せない。
 * 通信そのものは [send] に切り出してあり、試験では本物のサーバーなしで動かせる。
 */
internal class DeviceVerificationClient(
    /** 一覧で見分けるための名前（機種名）。端末が名乗るだけで、確認には使わない。 */
    private val label: String = "",
    private val send: suspend (JSONObject) -> Reply,
) {
    class Reply(val status: Int, val retryAfter: Int, val body: JSONObject?)

    /** この端末が確認済みか。名前も一緒に伝え、一覧に出せるようにする。 */
    suspend fun status(device: String, curve: String, ed25519: String = ""): Boolean =
        call("status", device, curve, ed25519 = ed25519, named = true).optBoolean("verified")

    /** 確認済みの端末の一覧。確認済みの端末からしか見られない。 */
    suspend fun list(device: String, curve: String): List<TrustedDevice> {
        val rows = call("list", device, curve).optJSONArray("devices") ?: return emptyList()
        return (0 until rows.length()).mapNotNull { index ->
            val row = rows.optJSONObject(index) ?: return@mapNotNull null
            TrustedDevice(
                device = row.optString("device"),
                label = row.optString("label"),
                platform = row.optString("platform"),
                verifiedAt = row.optString("verifiedAt"),
                current = row.optBoolean("current"),
            )
        }
    }

    /** 別の端末を取り消す。その端末の暗号鍵が消え、新しいメッセージの鍵が渡らなくなる。 */
    suspend fun revoke(device: String, curve: String, target: String): Boolean =
        call("revoke", device, curve, target = target).optBoolean("revoked")

    /** 登録メールへコードを送らせる。返すのは次に送れるまでの秒数。 */
    suspend fun request(device: String, curve: String): Int =
        call("request", device, curve).optInt("retryAfter", 60)

    suspend fun verify(device: String, curve: String, code: String, ed25519: String = ""): CodeCheck {
        val reply = call("verify", device, curve, code, ed25519 = ed25519, named = true)
        if (reply.optBoolean("verified")) return CodeCheck.Verified
        return CodeCheck.Rejected(
            when (reply.optString("reason")) {
                "expired" -> CodeFailure.Expired
                "locked" -> CodeFailure.Locked
                "none" -> CodeFailure.None
                else -> CodeFailure.Wrong
            }
        )
    }

    private suspend fun call(
        kind: String,
        device: String? = null,
        curve: String? = null,
        code: String? = null,
        ed25519: String = "",
        named: Boolean = false,
        target: String? = null,
    ): JSONObject {
        val body = JSONObject().put("kind", kind)
        device?.let { body.put("device", it) }
        curve?.let { body.put("curve25519", it) }
        if (ed25519.isNotEmpty()) body.put("ed25519", ed25519)
        code?.let { body.put("code", it) }
        target?.let { body.put("target", it) }
        if (named) {
            if (label.isNotEmpty()) body.put("label", label)
            body.put("platform", "android")
        }
        val reply = send(body)
        if (reply.status !in 200..299 || reply.body == null) {
            throw DeviceVerificationException(reply.status, reply.retryAfter)
        }
        return reply.body
    }

    companion object {
        private const val ENDPOINT = "https://echo.nextlab.blog/device-verify.php"
        private const val CONNECT_MS = 10_000
        private const val READ_MS = 15_000

        fun over(auth: FirebaseAuth) =
            DeviceVerificationClient(label = deviceLabel(Build.MANUFACTURER, Build.MODEL)) { body ->
                post(auth, body)
            }

        /** 「Google Pixel 8」のような名前。機種名がメーカー名で始まるなら重ねない。 */
        fun deviceLabel(manufacturer: String?, model: String?): String {
            val maker = manufacturer.orEmpty().trim().replaceFirstChar { it.uppercase() }
            val name = model.orEmpty().trim()
            return when {
                name.isEmpty() -> maker
                maker.isEmpty() || name.startsWith(maker, ignoreCase = true) -> name
                else -> "$maker $name"
            }.take(40)
        }

        private suspend fun post(auth: FirebaseAuth, body: JSONObject): Reply =
            withContext(Dispatchers.IO) {
                val token =
                    auth.currentUser?.getIdToken(false)?.await()?.token
                        ?: throw DeviceVerificationException(401)
                val connection =
                    (URL(ENDPOINT).openConnection() as HttpURLConnection).apply {
                        requestMethod = "POST"
                        doOutput = true
                        connectTimeout = CONNECT_MS
                        readTimeout = READ_MS
                        setRequestProperty("Content-Type", "application/json; charset=utf-8")
                        setRequestProperty("X-Requested-With", "XmlHttpRequest")
                        setRequestProperty("Authorization", "Bearer $token")
                        MediaAttestation.cachedToken()?.let {
                            setRequestProperty("X-Firebase-AppCheck", it)
                        }
                    }
                try {
                    connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
                    val status = connection.responseCode
                    val stream = if (status in 200..299) connection.inputStream else connection.errorStream
                    val text = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
                    Reply(
                        status = status,
                        retryAfter = connection.getHeaderField("Retry-After")?.toIntOrNull() ?: 0,
                        body =
                            runCatching { JSONObject(text) }
                                // swallow-ok: JSON でない返事は status で判断する。本文は読めなくてよい。
                                .getOrNull(),
                    )
                } finally {
                    connection.disconnect()
                }
            }
    }
}
