package blog.nextlab.echo.backup

import android.content.Context
import android.util.Base64
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import blog.nextlab.echo.RinowaApplication
import blog.nextlab.echo.core.model.UserId
import com.google.crypto.tink.Aead
import com.google.crypto.tink.KeyTemplates
import com.google.crypto.tink.aead.AeadConfig
import com.google.crypto.tink.integration.android.AndroidKeysetManager
import com.google.firebase.auth.FirebaseAuth
import java.util.concurrent.TimeUnit

class AutomaticBackup(private val context: Context) {
    companion object {
        private val gate = Any()
    }

    // rename-ok: Introduced after the product rename; no former preference file exists.
    private val prefs = context.getSharedPreferences("rinowa_backup_auto", Context.MODE_PRIVATE)

    private fun cipher(): Aead {
        AeadConfig.register()
        return AndroidKeysetManager.Builder()
            .withSharedPref(context, "keyset", "rinowa_backup_keys")
            .withKeyTemplate(KeyTemplates.get("AES256_GCM"))
            .withMasterKeyUri("android-keystore://rinowa_backup_master")
            .build()
            .keysetHandle
            .getPrimitive(Aead::class.java)
    }

    fun enabled(owner: UserId) = prefs.contains(owner.value)

    fun enable(owner: UserId, password: String): Unit =
        synchronized(gate) {
            check(!blog.nextlab.echo.data.AccountRetirement(context).retired(owner))
            require(BackupPassword.valid(password))
            val sealed =
                cipher()
                    .encrypt(
                        password.toByteArray(Charsets.UTF_8),
                        owner.value.toByteArray(Charsets.UTF_8),
                    )
            check(
                prefs
                    .edit()
                    .putString(owner.value, Base64.encodeToString(sealed, Base64.NO_WRAP))
                    .commit()
            )
            schedule(owner)
        }

    fun secret(owner: UserId): CharArray? {
        val sealed = prefs.getString(owner.value, null) ?: return null
        val plain =
            cipher()
                .decrypt(
                    Base64.decode(sealed, Base64.NO_WRAP),
                    owner.value.toByteArray(Charsets.UTF_8),
                )
        return try {
            val chars = Charsets.UTF_8.decode(java.nio.ByteBuffer.wrap(plain))
            CharArray(chars.remaining()).also {
                chars.get(it)
                if (chars.hasArray()) chars.array().fill('\u0000')
            }
        } finally {
            plain.fill(0)
        }
    }

    fun lastSaved(owner: UserId) = prefs.getLong("saved:${owner.value}", 0)

    fun markSaved(owner: UserId): Unit =
        synchronized(gate) {
            if (blog.nextlab.echo.data.AccountRetirement(context).retired(owner)) return
            prefs.edit().putLong("saved:${owner.value}", System.currentTimeMillis()).commit()
        }

    fun disable(owner: UserId): Unit =
        synchronized(gate) {
            check(prefs.edit().remove(owner.value).remove("saved:${owner.value}").commit())
            WorkManager.getInstance(context).cancelUniqueWork("rinowa-backup:${owner.value}")
        }

    /** 利用者が自動バックアップを止めたか。止めている間は、手動で保存しても自動に戻さない。 */
    fun stopped(owner: UserId) = prefs.getBoolean("${owner.value}:stopped", false)

    /** 利用者の操作で止める。パスワードの控えを消し、止めたことを覚える。 */
    fun stop(owner: UserId): Unit =
        synchronized(gate) {
            disable(owner)
            check(prefs.edit().putBoolean("${owner.value}:stopped", true).commit())
        }

    /** 再開を選んだ。次にバックアップを保存したときから、自動で保存する。 */
    fun resume(owner: UserId): Unit =
        synchronized(gate) { check(prefs.edit().remove("${owner.value}:stopped").commit()) }

    fun schedule(owner: UserId): Unit =
        synchronized(gate) {
            if (!enabled(owner) || blog.nextlab.echo.data.AccountRetirement(context).retired(owner))
                return
            val request =
                PeriodicWorkRequestBuilder<AutomaticBackupWorker>(15, TimeUnit.MINUTES)
                    .setConstraints(
                        Constraints.Builder()
                            .setRequiredNetworkType(NetworkType.CONNECTED)
                            .setRequiresBatteryNotLow(true)
                            .build()
                    )
                    .setInputData(workDataOf("owner" to owner.value))
                    .build()
            WorkManager.getInstance(context)
                .enqueueUniquePeriodicWork(
                    "rinowa-backup:${owner.value}",
                    ExistingPeriodicWorkPolicy.KEEP,
                    request,
                )
        }
}

class AutomaticBackupWorker(context: Context, params: WorkerParameters) :
    CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val owner = inputData.getString("owner")?.let(::UserId) ?: return Result.failure()
        val user = FirebaseAuth.getInstance().currentUser ?: return Result.success()
        if (
            user.uid != owner.value ||
                (!user.isEmailVerified && user.providerData.any { it.providerId == "password" })
        )
            return Result.success()
        val settings = AutomaticBackup(applicationContext)
        if (System.currentTimeMillis() - settings.lastSaved(owner) < TimeUnit.MINUTES.toMillis(15))
            return Result.success()
        val secret =
            runCatching { settings.secret(owner) }
                .onFailure { blog.nextlab.echo.crypto.CryptoProblems.record("backup/secret", it) }
                .getOrNull() ?: return Result.success()
        return try {
            val backup =
                (applicationContext as? RinowaApplication)?.services?.backup
                    ?: return if (runAttemptCount < 5) Result.retry() else Result.failure()
            backup
                .backUp(owner, secret, onlyChanged = true)
                .fold(
                    onSuccess = {
                        settings.markSaved(owner)
                        Result.success()
                    },
                    onFailure = {
                        blog.nextlab.echo.crypto.CryptoProblems.record("backup/automatic", it)
                        if (runAttemptCount < 5) Result.retry() else Result.failure()
                    },
                )
        } finally {
            secret.fill('\u0000')
        }
    }
}
