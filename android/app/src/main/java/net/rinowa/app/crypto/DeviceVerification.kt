package net.rinowa.app.crypto

import android.content.Context
import android.os.Build
import net.rinowa.app.core.model.UserId
import net.rinowa.app.data.AccountRetirement
import net.rinowa.app.data.LocalDataCipher
import net.rinowa.app.data.reconnecting
import net.rinowa.app.security.MediaAttestation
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
    private val cipher = LocalDataCipher(context)
    // rename-ok: 0.23.3で新設した記録で、旧名の保存先はない。
    private val prefs = context.getSharedPreferences("rinowa_device_trust", Context.MODE_PRIVATE)

    private fun key(device: String, curve: String) = "${owner.value}:$device:$curve"

    // AccountCleanupPlan.ownsKey が "${owner.value}:" 接頭辞で自動消去できるよう同じ接頭辞を使う。
    private fun secretKey(device: String, curve: String) = "${owner.value}:secret:$device:$curve"

    private fun secretScope(device: String, curve: String) =
        "device-secret:${owner.value}:$device:$curve"

    fun trusted(device: String, curve: String) = prefs.getBoolean(key(device, curve), false)

    fun remember(device: String, curve: String, secret: String = "") {
        retirement.writeIfActive(owner) {
            val edit = prefs.edit().putBoolean(key(device, curve), true)
            if (SECRET_HEX.matches(secret)) {
                edit.putString(
                    secretKey(device, curve),
                    cipher.seal(secret, secretScope(device, curve)),
                )
            }
            check(edit.commit())
        }
    }

    /** 確認時にサーバーが自動発行した端末固有の合言葉。未保存または読めない場合は空文字。 */
    fun secret(device: String, curve: String): String {
        val raw = prefs.getString(secretKey(device, curve), null) ?: return ""
        if (!raw.startsWith(LocalDataCipher.PREFIX)) return ""
        return runCatching { cipher.open(raw, secretScope(device, curve)) }
            .onFailure { CryptoProblems.record("device/secret-open", it) }
            .getOrNull()
            ?.takeIf { SECRET_HEX.matches(it) }
            .orEmpty()
    }

    /** この端末の印の入った証明でログインしている。画面が、鍵を開く前に入れてよいかを見るための控え。 */
    fun rememberSession() {
        if (prefs.getBoolean(sessionKey(owner), false)) return
        retirement.writeIfActive(owner) { prefs.edit().putBoolean(sessionKey(owner), true).apply() }
    }

    /** 別の端末から取り消されたとき。次の起動からはサーバーに聞き直し、メールの確認に戻る。 */
    fun forget(device: String, curve: String) {
        check(prefs.edit().remove(key(device, curve)).remove(secretKey(device, curve)).commit())
    }

    companion object {
        private val SECRET_HEX = Regex("^[0-9a-f]{64}$")

        private fun sessionKey(owner: UserId) = "${owner.value}:session"

        /**
         * この端末に、[owner] の確認済みの記録が残っていて、いまのログインにも印が付いているか。
         * 鍵を開く前に、画面の出し分けに使う。印が無いうちに入れると、どの会話も読めない。
         */
        fun hasTrustRecord(context: Context, owner: UserId): Boolean {
            // rename-ok: 上の prefs と同じファイル。
            val all = context.getSharedPreferences("rinowa_device_trust", Context.MODE_PRIVATE).all
            return all[sessionKey(owner)] == true && all.any { (key, value) -> isTrustRecord(owner, key, value) }
        }

        /** ログアウトした。次のログインの証明には、まだ印が無い。 */
        fun forgetSessions(context: Context) {
            // rename-ok: 上の prefs と同じファイル。
            val prefs = context.getSharedPreferences("rinowa_device_trust", Context.MODE_PRIVATE)
            val marks = prefs.all.keys.filter { it.endsWith(":session") }
            if (marks.isEmpty()) return
            prefs.edit().apply { marks.forEach(::remove) }.apply()
        }

        fun isTrustRecord(owner: UserId, key: String, value: Any?): Boolean =
            value == true &&
                key.startsWith("${owner.value}:") &&
                key != sessionKey(owner) &&
                !key.startsWith("${owner.value}:secret:")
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
                        .addSnapshotListener(
                            com.google.firebase.firestore.MetadataChanges.INCLUDE
                        ) { snapshot, error ->
                            // 読めなくなっても、取り消しとは扱わない。間を空けて見張り直す。
                            if (error != null) {
                                CryptoProblems.record("device/revocation", error)
                                close(error)
                            }
                            // 端末に残った古い「取り消し済み」は、いまの状態とは限らない。コードで確認し直した
                            // 直後にそれが届き、また確認画面へ戻していた。判断するのはサーバーの答えだけ。
                            else if (snapshot?.metadata?.isFromCache == false)
                                trySend(snapshot.getBoolean("revoked") == true)
                        }
                awaitClose { registration.remove() }
            }
            .reconnecting()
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

internal data class StatusCheck(val verified: Boolean, val secret: String = "")

internal data class VerifyReply(val result: CodeCheck, val secret: String = "")

/** サーバーが断った。retryAfter は待つ秒数で、無ければ 0。 */
class DeviceVerificationException(val status: Int, val retryAfter: Int = 0) :
    Exception("device-verification:$status")

/**
 * 新しい端末をメールのコードで確認する、サーバーとの通信。
 *
 * 送るのは端末IDと公開鍵、本人が打ったコード（および確認済み端末の自動発行合言葉）だけ。
 * 会話の中身も暗号鍵も載せない。通信そのものは [send] に切り出してあり、試験では本物のサーバーなしで動かせる。
 */
internal class DeviceVerificationClient(
    /** 一覧で見分けるための名前（機種名）。端末が名乗るだけで、確認には使わない。 */
    private val label: String = "",
    /** 2つ目は、いまのログインの代わりに使う証明（退会の本人確認）。普段は null。 */
    private val send: suspend (JSONObject, String?) -> Reply,
) {
    class Reply(val status: Int, val retryAfter: Int, val body: JSONObject?)

    /** この端末が確認済みか。最初の端末なら自動発行された合言葉も返す。 */
    suspend fun statusWithSecret(device: String, curve: String, ed25519: String = ""): StatusCheck {
        val reply = call("status", device, curve, ed25519 = ed25519, named = true)
        return StatusCheck(
            verified = reply.optBoolean("verified"),
            secret = reply.optString("secret", ""),
        )
    }

    /** この端末が確認済みか。名前も一緒に伝え、一覧に出せるようにする。 */
    suspend fun status(device: String, curve: String, ed25519: String = ""): Boolean =
        statusWithSecret(device, curve, ed25519).verified

    /** 確認済みの端末の一覧。合言葉を持つ確認済みの端末からしか見られない。 */
    suspend fun list(device: String, curve: String, secret: String = ""): List<TrustedDevice> {
        val rows = call("list", device, curve, secret = secret).optJSONArray("devices") ?: return emptyList()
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
    suspend fun revoke(device: String, curve: String, target: String, secret: String = ""): Boolean =
        call("revoke", device, curve, target = target, secret = secret).optBoolean("revoked")

    /** 通知登録（FCM トークン）をサーバー経由で削除する。 */
    suspend fun unregisterPush(
        device: String,
        curve: String,
        pushDevice: String,
        secret: String = "",
    ): Boolean =
        call("unregister-push", device, curve, pushDevice = pushDevice, secret = secret)
            .optBoolean("removed")

    /** この端末の印が入ったログインの証明。合言葉を持つ確認済みの端末にだけ渡される。 */
    suspend fun session(device: String, curve: String, secret: String): String =
        call("session", device, curve, secret = secret).getString("token")

    /**
     * 退会の最後。端末の鍵・確認済みの記録・通知登録と、アカウント本体をサーバーが消す。
     * 合言葉と、たった今の本人確認（[reauthenticated]）の両方がそろわないと消せない。
     */
    suspend fun deleteAccount(device: String, curve: String, secret: String, reauthenticated: String) {
        call("delete-account", device, curve, secret = secret, proof = reauthenticated)
    }

    /** 登録メールへコードを送らせる。返すのは次に送れるまでの秒数。 */
    suspend fun request(device: String, curve: String): Int =
        call("request", device, curve).optInt("retryAfter", 60)

    suspend fun verifyWithSecret(
        device: String,
        curve: String,
        code: String,
        ed25519: String = "",
    ): VerifyReply {
        val reply = call("verify", device, curve, code, ed25519 = ed25519, named = true)
        if (reply.optBoolean("verified")) {
            return VerifyReply(CodeCheck.Verified, reply.optString("secret", ""))
        }
        return VerifyReply(
            CodeCheck.Rejected(
                when (reply.optString("reason")) {
                    "expired" -> CodeFailure.Expired
                    "locked" -> CodeFailure.Locked
                    "none" -> CodeFailure.None
                    else -> CodeFailure.Wrong
                }
            )
        )
    }

    suspend fun verify(device: String, curve: String, code: String, ed25519: String = ""): CodeCheck =
        verifyWithSecret(device, curve, code, ed25519).result

    private suspend fun call(
        kind: String,
        device: String? = null,
        curve: String? = null,
        code: String? = null,
        ed25519: String = "",
        secret: String = "",
        pushDevice: String? = null,
        named: Boolean = false,
        target: String? = null,
        proof: String? = null,
    ): JSONObject {
        val body = JSONObject().put("kind", kind)
        device?.let { body.put("device", it) }
        curve?.let { body.put("curve25519", it) }
        if (ed25519.isNotEmpty()) body.put("ed25519", ed25519)
        if (secret.isNotEmpty()) body.put("secret", secret)
        pushDevice?.let { body.put("pushDevice", it) }
        code?.let { body.put("code", it) }
        target?.let { body.put("target", it) }
        if (named) {
            if (label.isNotEmpty()) body.put("label", label)
            body.put("platform", "android")
        }
        val reply = send(body, proof)
        if (reply.status !in 200..299 || reply.body == null) {
            throw DeviceVerificationException(reply.status, reply.retryAfter)
        }
        return reply.body
    }

    companion object {
        private const val ENDPOINT = "https://rinowa.net/api/device-verify.php"
        private const val CONNECT_MS = 10_000
        private const val READ_MS = 15_000

        fun over(auth: FirebaseAuth) =
            DeviceVerificationClient(label = deviceLabel(Build.MANUFACTURER, Build.MODEL)) { body, proof ->
                post(auth, body, proof)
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

        private suspend fun post(auth: FirebaseAuth, body: JSONObject, proof: String?): Reply =
            withContext(Dispatchers.IO) {
                val token =
                    proof ?: auth.currentUser?.getIdToken(false)?.await()?.token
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
