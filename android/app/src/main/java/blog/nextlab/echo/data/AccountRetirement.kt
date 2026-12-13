package blog.nextlab.echo.data

import android.content.Context
import blog.nextlab.echo.core.model.UserId
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** 永続的な書き込み障壁。退会前の処理が遅れて完了しても履歴を再作成させない。 */
class AccountRetirement(context: Context) {
    companion object {
        private val gate = Any()
        private val keys = BoundedMemoryCache<UserId, String>(32)
        private val fence = RetirementFence()
        private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    }

    // rename-ok: Introduced after the product rename; no former preference file exists.
    private val prefs =
        context.getSharedPreferences("rinowa_retired_accounts", Context.MODE_PRIVATE)
    private val cipher = LocalDataCipher(context)

    init {
        scope.launch {
            runCatching { initialize() }
                .onFailure {
                    blog.nextlab.echo.crypto.CryptoProblems.record("retirement/initialize", it)
                }
        }
    }

    private fun initialize() =
        synchronized(gate) {
            fence.initialize { prefs.all.filterValues { it == true }.keys }
        }

    suspend fun awaitReady() = withContext(Dispatchers.IO) { initialize() }

    private fun key(owner: UserId): String =
        keys[owner]
            ?: java.security.MessageDigest.getInstance("SHA-256")
                .digest(owner.value.toByteArray(Charsets.UTF_8))
                .joinToString("") { "%02x".format(it) }
                .also { keys[owner] = it }

    fun writeIfActive(owner: UserId, action: () -> Unit) {
        // IOの初回読み取りがgateを持っていても、描画側を待たせない。
        if (!fence.ready && android.os.Looper.myLooper() == android.os.Looper.getMainLooper())
            return
        synchronized(gate) { if (!retired(owner)) action() }
    }

    fun retired(owner: UserId): Boolean {
        if (!fence.ready && android.os.Looper.myLooper() != android.os.Looper.getMainLooper())
            initialize()
        return fence.blocked(key(owner))
    }

    fun retire(owner: UserId) =
        synchronized(gate) {
            initialize()
            val hash = key(owner)
            check(
                prefs
                    .edit()
                    .putBoolean(hash, true)
                    .putString("cleanup:$hash", cipher.seal(owner.value, "retirement:$hash"))
                    .remove("pending:${owner.value}")
                    .commit()
            )
            fence.mark(hash)
        }

    fun pending(): List<UserId> =
        synchronized(gate) {
            val current =
                prefs.all.keys
                    .filter { it.startsWith("cleanup:") }
                    .map { name ->
                        UserId(
                            cipher.open(
                                prefs.getString(name, null)!!,
                                "retirement:${name.removePrefix("cleanup:")}",
                            )
                        )
                    }
            // 旧形式の未完了印も取りこぼさず、次の書き込みで暗号化形式へ移す。
            val legacy =
                prefs.all.keys
                    .filter { it.startsWith("pending:") }
                    .map { UserId(it.removePrefix("pending:")) }
            legacy.forEach(::retire)
            (current + legacy).distinct()
        }

    fun completed(owner: UserId) =
        synchronized(gate) {
            check(
                prefs
                    .edit()
                    .remove("pending:${owner.value}")
                    .remove("cleanup:${key(owner)}")
                    .commit()
            )
        }

    fun cancel(owner: UserId) =
        synchronized(gate) {
            initialize()
            check(
                prefs
                    .edit()
                    .remove(key(owner))
                    .remove("pending:${owner.value}")
                    .remove("cleanup:${key(owner)}")
                    .commit()
            )
            fence.cancel(key(owner))
        }
}
