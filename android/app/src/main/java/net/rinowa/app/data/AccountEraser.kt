package net.rinowa.app.data

import android.content.Context
import net.rinowa.app.backup.RestoredMessages
import net.rinowa.app.core.model.UserId
import net.rinowa.app.crypto.CryptoProblems
import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** 退会後のローカル消去。永続印を残し、失敗時は次の起動で同じ処理を再実行する。 */
internal class AccountEraser(
    private val context: Context,
    private val retirement: AccountRetirement,
    private val threadCache: ThreadCache,
    private val restoredHistory: RestoredMessages,
    private val services: () -> RinowaServices?,
    private val closeEngine: suspend (UserId) -> Unit,
) {
    suspend fun erase(owner: UserId) =
        withContext(Dispatchers.IO) {
            eraseAccountSequence(
                mark = { retirement.retire(owner) },
                quiesce = { closeEngine(owner) },
                steps =
                    listOf(
                        ErasureStep(ErasurePart.MEMORY) {
                            services()?.messages?.forget(owner)
                            services()?.users?.forget(owner)
                        },
                        ErasureStep(ErasurePart.THREADS) {
                            threadCache.erase(owner)
                            MessageSearchIndex.erase(context, owner)
                            OutboxFile(context).erase(owner)
                        },
                        ErasureStep(ErasurePart.RESTORED) { restoredHistory.erase(owner) },
                        ErasureStep(ErasurePart.SNAPSHOT) {
                            net.rinowa.app.backup.BackupSnapshot(context).erase(owner)
                        },
                        ErasureStep(ErasurePart.NOTIFICATIONS) {
                            net.rinowa.app.notifications.MessageNotificationWorker.eraseAccount(
                                context,
                                owner.value,
                            )
                        },
                        ErasureStep(ErasurePart.BACKUP) {
                            net.rinowa.app.backup.AutomaticBackup(context).disable(owner)
                        },
                        ErasureStep(ErasurePart.CRYPTO) {
                            val store =
                                AccountCleanupPlan.cryptoDirectory(context.filesDir, owner.value)
                            check(!store.exists() || store.deleteRecursively()) {
                                "crypto_cleanup_failed"
                            }
                        },
                        ErasureStep(ErasurePart.SCOPED_PREFERENCES) {
                            eraseScopedPreferences(owner)
                        },
                        ErasureStep(ErasurePart.LEGACY) { eraseLegacy(owner) },
                        ErasureStep(ErasurePart.LEGACY_DEVICES) { eraseLegacyDevices() },
                        ErasureStep(ErasurePart.DIAGNOSTICS) { CryptoProblems.clear() },
                    ),
                complete = { retirement.completed(owner) },
            )
        }

    private fun eraseScopedPreferences(owner: UserId) {
        for (name in AccountCleanupPlan.scopedPreferences) {
            // rename-ok: 新旧両方の設定名を列挙して消去する。
            val prefs = context.getSharedPreferences(name, Context.MODE_PRIVATE)
            val edit = prefs.edit()
            prefs.all.keys
                .filter { AccountCleanupPlan.ownsKey(owner.value, it) }
                .forEach { edit.remove(it) }
            check(edit.commit()) { "preferences_cleanup_failed" }
        }
    }

    private fun eraseLegacy(owner: UserId) {
        // 取り直せる控えなので、ほかの人が使い始めていても消してよい。残すと、前の人の写真が平文で残る。
        services()?.media?.eraseLocalCache()
        services()?.photos?.forgetCache()
        // Firestore の控えは、使っている最中には消せない。印を外しておけば、次の起動の最初に空になる。
        // rename-ok: 0.23.15で新しく作った記録で、旧名が存在しない。
        context.getSharedPreferences("rinowa.firestore", Context.MODE_PRIVATE).edit().remove("cacheEpoch").commit()
        // UIDを持たない旧形式は、別の利用者が使っている間は消去しない。
        if (FirebaseAuth.getInstance().currentUser?.uid.let { it != null && it != owner.value })
            return
        services()?.messageCache?.erase()
        AccountCleanupPlan.erasePlaintextCaches(context.filesDir, context.cacheDir)
        for (name in AccountCleanupPlan.legacyPreferences) {
            // rename-ok: 新旧のアカウント非依存の設定名を両方消去する。
            check(
                context.getSharedPreferences(name, Context.MODE_PRIVATE).edit().clear().commit()
            ) {
                "legacy_preferences_cleanup_failed"
            }
        }
    }

    private fun eraseLegacyDevices() {
        for (name in listOf("rinowa_known_devices")) {
            // rename-ok: 旧形式の指紋だけを除去し、UID付きの新形式を消去しない。
            val prefs = context.getSharedPreferences(name, Context.MODE_PRIVATE)
            val edit = prefs.edit()
            prefs.all.keys.filter { ':' !in it }.forEach { edit.remove(it) }
            check(edit.commit()) { "legacy_devices_cleanup_failed" }
        }
    }
}
